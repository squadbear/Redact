// Browser storage: quota / persistence, what the origin's storage is made of (storageBreakdown), the detection cache
// and the cached model files.
//
// storageBreakdown() reports only what is known (added for storage breakdown):
//   model files            Cache Storage entries of the model cache, sized from the cached responses (exact)
//   documents and results  the browser's own IndexedDB figure (estimate().usageDetails, Chrome); elsewhere usage minus
//                          the model files. Collections and the detection cache share it: no per-collection sizes.
//   detection cache        its row count (main-thread connection, no model, no worker)
//   released               Chrome's Cache Storage figure when no cache exists at all: removed model files an open tab
//                          still holds, which the browser frees later (shown as one sentence, not as a part)

import {
  MODEL_CACHE_NAME,
  MODEL_FILES_LOCK,
  type ModelFileKind,
  modelFileKind,
  satisfies,
} from "../workers/inference-plan";
import { type CachedFile, listModelCacheFiles } from "../workers/model-cache";
import type { ModelFileGroup, ModelVariant, StorageBreakdown } from "./contracts";
import { clearDetectionCache, detectionCacheStats } from "./detection-cache";
import { getModelDefaults, getModelState, lastLoadedModel, terminateInference, unloadModel } from "./inference";
import { queueSnapshot } from "./pipeline";
import { notifyStorageChanged, onStorageChanged } from "./storage-events";
import { isIncognito } from "./workspace";

interface RawEstimate {
  usage: number;
  quota: number;
  persisted: boolean;
  usageDetails?: Record<string, number>;
}

async function estimate(): Promise<RawEstimate> {
  const sm = typeof navigator === "undefined" ? undefined : navigator.storage;
  let usage = 0,
    quota = 0,
    persisted = false;
  let usageDetails: Record<string, number> | undefined;
  try {
    const e = (await sm?.estimate()) as (StorageEstimate & { usageDetails?: Record<string, number> }) | undefined;
    usage = e?.usage ?? 0;
    quota = e?.quota ?? 0;
    if (e?.usageDetails && typeof e.usageDetails === "object") usageDetails = { ...e.usageDetails };
  } catch {
    /* unsupported / private window */
  }
  try {
    persisted = (await sm?.persisted?.()) ?? false;
  } catch {
    /* unsupported */
  }
  return { usage, quota, persisted, usageDetails };
}

export async function storageEstimate(): Promise<{ usage: number; quota: number; persisted: boolean }> {
  const { usage, quota, persisted } = await estimate();
  return { usage, quota, persisted };
}

/**
 * Asks the browser not to evict our data under storage pressure. Returns whether storage is now persistent. Never
 * asked from an incognito session (nothing of it is stored).
 */
export async function requestPersistence(): Promise<boolean> {
  if (isIncognito()) return false;
  const sm = typeof navigator === "undefined" ? undefined : navigator.storage;
  try {
    if (await sm?.persisted?.()) return true;
    return (await sm?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

/** Clears the detection cache from this thread (no inference worker needed). Never from an incognito session. */
export async function clearInferenceCache(): Promise<void> {
  if (isIncognito()) return;
  await clearDetectionCache();
  notifyStorageChanged();
}

// ------------------------------------------------------------------------------------------------ model files

const KIND_ORDER: ModelFileKind[] = ["fp16", "q8", "q4f16", "fp32", "tokenizer", "other"];

/** Cache Storage caches holding model files that exist now (never creates one: caches.open only on listed names). */
async function modelCacheNames(): Promise<string[]> {
  if (typeof caches === "undefined") return [];
  try {
    return (await caches.keys()).filter((n) => n === MODEL_CACHE_NAME);
  } catch {
    return [];
  }
}

/**
 * Lists the cached model files in a short-lived worker, terminated as soon as it answers: a Cache object held by this
 * page would keep Chrome counting a deleted model cache until garbage collection (model-cache.ts). Falls back to this
 * thread where workers are unavailable (tests) or the worker fails.
 */
function cachedModelFiles(): Promise<CachedFile[]> {
  if (typeof Worker === "undefined" || typeof window === "undefined") return listModelCacheFiles();
  return new Promise<CachedFile[]>((resolve) => {
    let w: Worker;
    try {
      w = new Worker(new URL("../workers/storage-probe.worker.ts", import.meta.url), {
        type: "module",
        name: "storage-probe",
      });
    } catch {
      resolve(listModelCacheFiles());
      return;
    }
    const done = (files: CachedFile[] | null) => {
      clearTimeout(timer);
      w.terminate();
      resolve(files ?? listModelCacheFiles());
    };
    const timer = setTimeout(() => done(null), 5_000);
    w.onmessage = (e: MessageEvent<{ ok: boolean; files?: CachedFile[] }>) =>
      done(e.data.ok && e.data.files ? e.data.files : null);
    w.onerror = (e) => {
      e.preventDefault();
      done(null);
    };
    w.postMessage("list");
  });
}

let gpuProbe: Promise<"f16" | "gpu" | "none"> | undefined;
/** WebGPU availability on this device (memoized): decides what "auto" would load. */
function probeGpu(): Promise<"f16" | "gpu" | "none"> {
  gpuProbe ??= (async () => {
    type Adapter = { features: { has(f: string): boolean } } | null;
    const gpu =
      typeof navigator === "undefined"
        ? undefined
        : (navigator as Navigator & { gpu?: { requestAdapter(o?: object): Promise<Adapter> } }).gpu;
    if (!gpu) return "none";
    try {
      const a = await Promise.race([
        gpu.requestAdapter({ powerPreference: "high-performance" }),
        new Promise<null>((r) => setTimeout(() => r(null), 1500)),
      ]);
      return !a ? "none" : a.features.has("shader-f16") ? "f16" : "gpu";
    } catch {
      return "none";
    }
  })();
  return gpuProbe;
}

/** The variant in use: the loaded model's, else the last one loaded (if the settings still allow it), else predicted. */
export async function currentModelVariant(): Promise<ModelVariant> {
  const info = getModelState().info;
  if (info) return info.variant;
  const d = getModelDefaults();
  const last = lastLoadedModel();
  if (last && satisfies(last, d)) return last.variant;
  if (d.variant && d.variant !== "auto") return d.variant;
  if (d.backend === "wasm") return "q8";
  const gpu = await probeGpu();
  return gpu === "f16" ? "fp16" : gpu === "gpu" ? "fp32" : "q8";
}

export async function modelFilesBreakdown(): Promise<StorageBreakdown["model"]> {
  const groups = new Map<ModelFileKind, ModelFileGroup>();
  let bytes = 0;
  for (const f of await cachedModelFiles()) {
    const kind = modelFileKind(f.url);
    const g = groups.get(kind) ?? { kind, bytes: 0, files: [], current: false };
    g.bytes += f.bytes;
    let name = f.url;
    try {
      name = decodeURIComponent(new URL(f.url).pathname.split("/").pop() ?? f.url);
    } catch {
      /* keep the URL */
    }
    g.files.push({ name, bytes: f.bytes });
    groups.set(kind, g);
    bytes += f.bytes;
  }
  if (groups.size) {
    const cur = await currentModelVariant().catch(() => undefined);
    const g = cur && groups.get(cur);
    if (g) g.current = true;
  }
  const list = KIND_ORDER.flatMap((k) => (groups.get(k) ? [groups.get(k)!] : []));
  for (const g of list) g.files.sort((a, b) => b.bytes - a.bytes);
  return { bytes, groups: list };
}

/**
 * Unloads the model, stops the inference worker and deletes the cached model files. Refused while the model is
 * loading (in this tab, or in another one: MODEL_FILES_LOCK) or a document is processing, and in an incognito session
 * (the cache is the main app's).
 */
export async function removeModelFiles(): Promise<void> {
  if (isIncognito()) throw new Error("An incognito session can't remove the model files.");
  if (getModelState().status === "loading") throw new Error("Wait until the model has loaded.");
  const q = queueSnapshot();
  if (q.active || q.queued.length) throw new Error("Wait until processing finishes.");
  const remove = async () => {
    await unloadModel();
    // A fresh worker on the next run: nothing in it can refer to the deleted cache.
    terminateInference();
    try {
      for (const name of await modelCacheNames()) await caches.delete(name);
    } finally {
      notifyStorageChanged();
    }
  };
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks?.request) return remove();
  await locks.request(MODEL_FILES_LOCK, { mode: "exclusive", ifAvailable: true }, async (lock) => {
    if (!lock) throw new Error("The model is loading in another tab. Try again when it has loaded.");
    await remove();
  });
}

// ------------------------------------------------------------------------------------------------ breakdown

/**
 * Documents and results: the browser's IndexedDB figure when it reports one (Chrome lists only types that hold
 * data, so a missing key is 0), else usage minus the model files. Pure (tests).
 */
export function documentsBytes(
  usage: number,
  usageDetails: Record<string, number> | undefined,
  modelBytes: number,
): StorageBreakdown["documents"] {
  if (usageDetails) {
    const idb = usageDetails.indexedDB;
    return { bytes: typeof idb === "number" && idb > 0 ? idb : 0, reported: true };
  }
  return { bytes: Math.max(0, usage - modelBytes), reported: false };
}

/** Below this, Chrome's Cache Storage figure is bookkeeping, not removed files. */
const RELEASED_MIN = 1024 * 1024;

/**
 * Bytes Chrome still counts for Cache Storage when no cache exists (`cacheCount` 0): removed model files that a page
 * still holds a Cache object of (e.g. another tab with the model loaded). Undefined otherwise. Pure (tests).
 */
export function releasedBytes(
  usageDetails: Record<string, number> | undefined,
  cacheCount: number,
): number | undefined {
  const counted = usageDetails?.caches;
  return cacheCount === 0 && typeof counted === "number" && counted >= RELEASED_MIN ? counted : undefined;
}

/** Number of Cache Storage caches of this origin (names only: no Cache object is opened). */
async function cacheCount(): Promise<number> {
  if (typeof caches === "undefined") return 0;
  try {
    return (await caches.keys()).length;
  } catch {
    return 0;
  }
}

export async function storageBreakdown(): Promise<StorageBreakdown> {
  const [est, model, detectionCache, count] = await Promise.all([
    estimate(),
    modelFilesBreakdown(),
    detectionCacheStats(),
    cacheCount(),
  ]);
  const released = releasedBytes(est.usageDetails, count);
  return {
    usage: est.usage,
    quota: est.quota,
    persisted: est.persisted,
    model: released ? { ...model, released } : model,
    documents: documentsBytes(est.usage, est.usageDetails, model.bytes),
    detectionCache,
  };
}

// ------------------------------------------------------------------------------------------------ shared store
// One measurement shared by every component that shows it (top-bar tooltip, Settings → Storage). It runs while at
// least one is subscribed: on subscribe, every POLL_MS, and (debounced) after storage changes.

export interface BreakdownSnapshot {
  value?: StorageBreakdown;
  error?: unknown;
  loading: boolean;
}

const POLL_MS = 30_000;
const DEBOUNCE_MS = 300;
let snapshot: BreakdownSnapshot = { loading: false };
const listeners = new Set<() => void>();
let pollTimer: ReturnType<typeof setInterval> | undefined;
let debounceTimer: ReturnType<typeof setTimeout> | undefined;
let unsubscribeChanges: (() => void) | undefined;
let inflight = false;
let rerun = false;

function emit(next: BreakdownSnapshot): void {
  snapshot = next;
  for (const l of [...listeners]) l();
}

async function measure(): Promise<void> {
  if (inflight) {
    rerun = true;
    return;
  }
  inflight = true;
  emit({ ...snapshot, loading: true });
  try {
    emit({ value: await storageBreakdown(), loading: false });
  } catch (error) {
    emit({ ...snapshot, error, loading: false });
  } finally {
    inflight = false;
    if (rerun) {
      rerun = false;
      void measure();
    }
  }
}

/** Re-measure soon (debounced). */
export function refreshStorageBreakdown(): void {
  if (!listeners.size) return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = undefined;
    void measure();
  }, DEBOUNCE_MS);
}

export function subscribeStorageBreakdown(cb: () => void): () => void {
  listeners.add(cb);
  if (listeners.size === 1) {
    unsubscribeChanges = onStorageChanged(refreshStorageBreakdown);
    pollTimer = setInterval(() => void measure(), POLL_MS);
    void measure();
  }
  return () => {
    listeners.delete(cb);
    if (listeners.size) return;
    unsubscribeChanges?.();
    if (pollTimer) clearInterval(pollTimer);
    if (debounceTimer) clearTimeout(debounceTimer);
    pollTimer = debounceTimer = unsubscribeChanges = undefined;
  };
}

export function getStorageBreakdownSnapshot(): BreakdownSnapshot {
  return snapshot;
}
