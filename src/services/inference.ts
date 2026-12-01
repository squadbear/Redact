// Main-thread client of the inference worker (src/workers/inference.worker.ts).
//
//  - getInference(): the worker's InferenceApi over Comlink. The worker is created lazily (first call) and recreated
//    if it fails to start. init / detect / unload calls made through it keep the model state below in sync.
//  - ensureModel(opts): single-flight model load; progress and errors go to the model store (useModelState()).
//  - Idle auto-unload: after LIMITS.modelIdleUnloadMs without detection the ONNX session is released (1.5-3 GB);
//    the next ensureModel() reloads it (Cache Storage / HTTP cache make that a few seconds).
//  - getThroughput() / estimateSeconds(): measured speed (falls back to LIMITS estimates) for ETAs.

import * as Comlink from "comlink";
import { create } from "zustand";
import { LIMITS } from "../config/limits";
import { MODEL_FILES_LOCK } from "../workers/inference-plan";
import type {
  Backend,
  DetectStats,
  InferenceApi,
  InferenceInfo,
  InferenceInitOptions,
  InferenceLoadProgress,
  ModelState,
} from "./contracts";
import { isIncognito, LOCAL_LAUNCHER } from "./workspace";

/** Average characters per page of Polish legal text (limits.ts evidence: ~2,700 chars/page). */
export const CHARS_PER_PAGE = 2700;

// ---------------------------------------------------------------------------------------------------------------
// Model state store
// ---------------------------------------------------------------------------------------------------------------

const modelStore = create<ModelState>()(() => ({ status: "idle" }));

/** Reactive model state (status, load progress, backend info, error). */
export const useModelState = (): ModelState => modelStore((s) => s);
/** Non-reactive snapshot (for services code). */
export const getModelState = (): ModelState => modelStore.getState();
const setModel = (s: ModelState): void => modelStore.setState(s, true);

// ---------------------------------------------------------------------------------------------------------------
// Worker lifecycle
// ---------------------------------------------------------------------------------------------------------------

/** Worker name in an incognito session (src/workers/inference.worker.ts disables its result cache). */
export const INCOGNITO_WORKER_NAME = "inference-incognito";

let worker: Worker | null = null;
let remote: Comlink.Remote<InferenceApi> | null = null;
/** Rejects pending calls when the worker dies (a dead worker never answers Comlink calls). */
let crashed: { promise: Promise<never>; reject: (e: Error) => void } | null = null;

function newCrashSignal(): NonNullable<typeof crashed> {
  let reject!: (e: Error) => void;
  const promise = new Promise<never>((_, rej) => {
    reject = rej;
  });
  promise.catch(() => undefined);
  return { promise, reject };
}

function rawRemote(): Comlink.Remote<InferenceApi> {
  if (remote) return remote;
  // The worker name tells it about an incognito session: it then never opens the detection cache (added for incognito).
  const w = new Worker(new URL("../workers/inference.worker.ts", import.meta.url), {
    type: "module",
    name: LOCAL_LAUNCHER ? "inference-local-review" : isIncognito() ? INCOGNITO_WORKER_NAME : "inference",
  });
  const signal = newCrashSignal();
  const onDead = (message: string): void => {
    if (worker !== w) return;
    signal.reject(new Error(message));
    w.terminate();
    worker = null;
    remote = null;
    crashed = null;
    loading = null;
    active = 0;
    clearIdleTimer();
    setModel({ status: "error", error: message });
  };
  w.addEventListener("error", (e) => {
    e.preventDefault();
    onDead(`The inference worker stopped: ${e.message || "failed to start"}`);
  });
  w.addEventListener("messageerror", () => onDead("The inference worker sent an unreadable message"));
  worker = w;
  crashed = signal;
  remote = Comlink.wrap<InferenceApi>(w);
  return remote;
}

/** Races a worker call against the worker dying. */
function guarded<T>(p: Promise<T>): Promise<T> {
  const c = crashed;
  return c ? Promise.race([p, c.promise]) : p;
}

/** Terminates the worker (frees everything it holds). The next call creates a fresh one. */
export function terminateInference(): void {
  if (!worker) return;
  worker.terminate();
  crashed?.reject(new Error("The inference worker was terminated"));
  worker = null;
  remote = null;
  crashed = null;
  loading = null;
  active = 0;
  clearIdleTimer();
  setModel({ status: "unloaded" });
}

// ---------------------------------------------------------------------------------------------------------------
// Model loading (single flight)
// ---------------------------------------------------------------------------------------------------------------

let loading: Promise<InferenceInfo> | null = null;
let loadingKey = "";

/** Field-wise merge where `undefined` in `over` keeps the base value. */
function mergeInitOptions(base: InferenceInitOptions, over: InferenceInitOptions): InferenceInitOptions {
  const out: InferenceInitOptions = { ...base };
  for (const [k, v] of Object.entries(over) as Array<[keyof InferenceInitOptions, unknown]>) {
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

const keyOf = (o: InferenceInitOptions): string =>
  JSON.stringify([o.backend ?? "auto", o.variant ?? "auto", o.batchSize ?? 0, o.threads ?? 0]);

function satisfies(info: InferenceInfo, o: InferenceInitOptions): boolean {
  if (o.backend && o.backend !== "auto" && o.backend !== info.backend) return false;
  if (o.variant && o.variant !== "auto" && o.variant !== info.variant) return false;
  if (o.batchSize && o.batchSize !== info.batchSize) return false;
  return true;
}

/** User preferences applied to every load, including the ones the pipeline triggers on its own (added by integrator). */
let defaults: InferenceInitOptions = {};

/**
 * Sets the options used when ensureModel() is called without them (e.g. by the processing queue). Explicit options
 * passed to ensureModel() win field by field. Takes effect on the next load; a loaded model that does not match
 * the new backend / variant / batch size is reloaded the next time detection needs it.
 */
export function setModelDefaults(opts: InferenceInitOptions): void {
  defaults = { ...opts };
  if (opts.idleUnloadMs !== undefined) setIdleUnload(opts.idleUnloadMs);
}

/** The options loads use when none are given (the user's Performance preferences). // added for storage breakdown */
export function getModelDefaults(): InferenceInitOptions {
  return { ...defaults };
}

/** Info of the last model that loaded in this page (kept after an unload). // added for storage breakdown */
let lastLoaded: InferenceInfo | undefined;
export function lastLoadedModel(): InferenceInfo | undefined {
  return lastLoaded;
}

/**
 * Loads the model if needed and resolves with its info. Concurrent calls share one load; a call with different
 * options waits for the running load and then reloads.
 */
export async function ensureModel(
  explicit: InferenceInitOptions = {},
  onProgress?: (p: InferenceLoadProgress) => void,
): Promise<InferenceInfo> {
  const opts = mergeInitOptions(defaults, explicit);
  if (opts.idleUnloadMs !== undefined) setIdleUnload(opts.idleUnloadMs);
  const st = modelStore.getState();
  if (!loading && st.status === "ready" && st.info && satisfies(st.info, opts)) {
    armIdleTimer();
    return st.info;
  }
  const key = keyOf(opts);
  if (loading && key === loadingKey) return loading;
  if (loading) {
    await loading.catch(() => undefined);
    return ensureModel(opts, onProgress);
  }
  const { idleUnloadMs: _idle, ...initOpts } = opts;
  const r = rawRemote();
  setModel({ status: "loading", progress: { phase: "download", loaded: 0, total: 0 } });
  const progress = Comlink.proxy((p: InferenceLoadProgress) => {
    if (modelStore.getState().status === "loading") setModel({ status: "loading", progress: p });
    onProgress?.(p);
  });
  // Shared lock on the model files while loading: another tab can't remove them under the download.
  const p = withModelFilesLock(() => guarded(r.init(initOpts, progress)))
    .then((info) => {
      lastLoaded = info;
      setModel({ status: "ready", info });
      armIdleTimer();
      return info;
    })
    .catch((e: unknown) => {
      setModel({ status: "error", error: readable(e) });
      throw e;
    })
    .finally(() => {
      if (loading === p) loading = null;
    });
  loading = p;
  loadingKey = key;
  return p;
}

/** Runs `fn` holding the model-files Web Lock in shared mode (where Web Locks exist). // added for storage breakdown */
function withModelFilesLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks?.request) return fn();
  return locks.request(MODEL_FILES_LOCK, { mode: "shared" }, fn) as Promise<T>;
}

/** Releases the ONNX session (and GPU buffers). Cancels running detections. */
export async function unloadModel(): Promise<void> {
  clearIdleTimer();
  if (!remote) {
    setModel({ status: "unloaded" });
    return;
  }
  await guarded(remote.unload());
  setModel({ status: "unloaded" });
}

// ---------------------------------------------------------------------------------------------------------------
// Idle auto-unload
// ---------------------------------------------------------------------------------------------------------------

let idleMs: number = LIMITS.modelIdleUnloadMs;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
/** Detect calls in flight. */
let active = 0;

/** Unload the model after `ms` without detection (0 = never). */
export function setIdleUnload(ms: number): void {
  idleMs = Math.max(0, ms);
  armIdleTimer();
}

function clearIdleTimer(): void {
  if (idleTimer !== null) clearTimeout(idleTimer);
  idleTimer = null;
}

function armIdleTimer(): void {
  clearIdleTimer();
  if (idleMs <= 0 || active > 0 || modelStore.getState().status !== "ready") return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (active > 0 || loading) return;
    void unloadModel().catch(() => undefined);
  }, idleMs);
}

// ---------------------------------------------------------------------------------------------------------------
// Throughput (for ETAs)
// ---------------------------------------------------------------------------------------------------------------

export interface Throughput {
  charsPerSecond: number;
  pagesPerSecond: number;
  positionsPerSecond: number;
  /** false = LIMITS estimate for the current backend, nothing measured yet. */
  measured: boolean;
}

let measured: { cps: number; pps: number } | null = null;

function recordStats(s: DetectStats): void {
  const chars = s.chars ?? 0;
  const ms = s.modelMs ?? 0;
  if (chars < 2000 || ms <= 0) return; // tiny or fully cached jobs say nothing about speed
  const cps = chars / (ms / 1000);
  const pps = s.positionsPerSecond;
  measured = measured ? { cps: 0.7 * measured.cps + 0.3 * cps, pps: 0.7 * measured.pps + 0.3 * pps } : { cps, pps };
}

function defaultPagesPerSecond(backend: Backend | undefined): number {
  return backend === "wasm" ? LIMITS.pagesPerSecondWasm : LIMITS.pagesPerSecondWebGpu;
}

/** Measured detection speed (exponentially smoothed over jobs), or the LIMITS estimate for the loaded backend. */
export function getThroughput(): Throughput {
  if (measured) {
    return {
      charsPerSecond: measured.cps,
      pagesPerSecond: measured.cps / CHARS_PER_PAGE,
      positionsPerSecond: measured.pps,
      measured: true,
    };
  }
  const pages = defaultPagesPerSecond(modelStore.getState().info?.backend);
  return {
    charsPerSecond: pages * CHARS_PER_PAGE,
    pagesPerSecond: pages,
    positionsPerSecond: pages * 1300,
    measured: false,
  };
}

/** Estimated detection time for `chars` uncached characters. */
export function estimateSeconds(chars: number): number {
  return chars / Math.max(1, getThroughput().charsPerSecond);
}

// ---------------------------------------------------------------------------------------------------------------
// Public client
// ---------------------------------------------------------------------------------------------------------------

const tracked: Partial<InferenceApi> = {
  init: (opts, onProgress) => ensureModel(opts, onProgress),
  unload: () => unloadModel(),
  detect: async (jobId, segments, opts, onSegment) => {
    active++;
    clearIdleTimer();
    try {
      let stats: DetectStats;
      try {
        stats = await guarded(rawRemote().detect(jobId, segments, opts, onSegment));
      } catch (e) {
        // Unloaded in the meantime (idle timeout, crash recovery): load and retry once. Nothing was delivered yet.
        if (!(e instanceof Error && e.name === "ModelNotLoaded")) throw e;
        setModel({ status: "unloaded" });
        await ensureModel();
        stats = await guarded(rawRemote().detect(jobId, segments, opts, onSegment));
      }
      recordStats(stats);
      return stats;
    } catch (e) {
      // The worker drops a broken session itself ("ModelError"); mirror that so the next ensureModel() reloads.
      if (e instanceof Error && (e.name === "ModelError" || e.name === "ModelNotLoaded"))
        setModel({ status: "error", error: e.message });
      throw e;
    } finally {
      active--;
      armIdleTimer();
    }
  },
};

let facade: Comlink.Remote<InferenceApi> | null = null;

/**
 * The inference worker's API. init / unload / detect go through ensureModel / unloadModel / activity tracking;
 * everything else is forwarded to the worker unchanged.
 */
export function getInference(): Comlink.Remote<InferenceApi> {
  if (!facade) {
    facade = new Proxy({} as Comlink.Remote<InferenceApi>, {
      get(_t, prop) {
        if (prop === "then") return undefined; // not a thenable
        if (typeof prop === "string" && prop in tracked) return tracked[prop as keyof InferenceApi];
        const r = rawRemote();
        const v: unknown = Reflect.get(r, prop);
        return typeof v === "function"
          ? (...args: unknown[]) => guarded(Promise.resolve((v as (...a: unknown[]) => unknown)(...args)))
          : v;
      },
    });
  }
  return facade;
}

/** Human-readable message for an error coming back from the worker. */
export function readable(e: unknown): string {
  if (e instanceof Error) return e.message;
  return typeof e === "string" ? e : "Unknown error";
}
