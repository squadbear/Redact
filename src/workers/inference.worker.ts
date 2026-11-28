// Inference worker: bardsai/eu-pii-anonimization-multilang-v3 via transformers.js 4.3.2 (onnxruntime-web), local
// model files only. Implements InferenceApi (src/services/contracts.ts), exposed with Comlink.
//
// Backend selection (research: ARCHITECTURE.md "Inference backend"):
//   WebGPU + shader-f16  -> fp16  (model_ext_fp16.onnx + _data, else model_fp16.onnx), batch 8
//   WebGPU without f16   -> fp32  (model.onnx)
//   no WebGPU / failure  -> WASM q8 (model_ext_quantized.onnx + _data, else model_quantized.onnx), batch 1
//   variant "q4f16"      -> WebGPU model_q4f16.onnx (low memory; changes some spans)
// External-data files cut the load peak (fp16 renderer 4.2 -> 3.1 GB; q8 2.55 -> 1.7 GB).
// WASM must run batch 1: q8 uses dynamic activation quantization, so padded batches change spans (F1 0.89).
//
// detect(): cache lookup (model spans, IndexedDB) -> cross-segment batched decoding (core/detect/scheduler.ts) ->
// detectPipeline (rules, merge, DATE_OF_BIRTH, keyword suggestions) per segment -> onSegment, streamed.

import { AutoModelForTokenClassification, AutoTokenizer, env, Tensor } from "@huggingface/transformers";
import * as Comlink from "comlink";
import {
  type LabelScheme,
  labelScheme,
  MODEL_SPECIAL_TOKENS,
  type PackedBatch,
  type SpecialTokens,
} from "../core/detect/decoder";
import { detectPipeline, MODEL_OUTPUT_VERSION } from "../core/detect/pipeline";
import { decodeSegments, type ScheduledSegment, type TokenizedText } from "../core/detect/scheduler";
import { PII_LABELS, type PiiLabel, type Span } from "../core/types";
import type {
  DetectOptions,
  DetectSegment,
  DetectStats,
  InferenceApi,
  InferenceInfo,
  InferenceInitOptions,
  InferenceLoadProgress,
  ModelVariant,
  SegmentResult,
} from "../services/contracts";
import { InferenceCache } from "./inference-cache";
import {
  type Candidate,
  type Dtype,
  dtypeOf,
  type GpuProbe,
  LAYOUTS,
  MODEL_CACHE_NAME,
  planCandidates,
  type ResolvedFiles,
  SUFFIX,
  satisfies,
} from "./inference-plan";

const MODEL_ID = "bardsai/eu-pii-anonimization-multilang-v3";
const MODEL_ROOT = "/models/";
const MODEL_BASE = `${MODEL_ROOT}${MODEL_ID}/`;

// ---------------------------------------------------------------------------------------------------------------
// transformers.js environment
// ---------------------------------------------------------------------------------------------------------------

env.localModelPath = MODEL_ROOT;
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.useBrowserCache = typeof caches !== "undefined";
// Explicit (it is transformers.js' default): the storage breakdown and "Remove model files" use the same name.
env.cacheKey = MODEL_CACHE_NAME;
env.logLevel = 40; // LogLevel.ERROR
if (env.backends.onnx.wasm) env.backends.onnx.wasm.wasmPaths = "/ort/";

/** Byte counter for model downloads (env.fetch wrapper; a progress_callback makes transformers.js re-GET files). */
let onDownloadBytes: ((url: string, n: number) => void) | null = null;
const baseFetch = env.fetch;
env.fetch = async (input: string | URL, init?: RequestInit) => {
  const res: Response = await baseFetch(input, init);
  const url = String(input);
  if (!onDownloadBytes || !res.body || init?.method === "HEAD" || !/\.onnx(_data)?$/.test(url)) return res;
  const sink = onDownloadBytes;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctl) {
      sink(url, chunk.byteLength);
      ctl.enqueue(chunk);
    },
  });
  return new Response(res.body.pipeThrough(counter), {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
};

// ---------------------------------------------------------------------------------------------------------------
// Minimal typings for the parts of transformers.js / WebGPU we use
// ---------------------------------------------------------------------------------------------------------------

interface OrtTensorLike {
  location?: string;
  getData?(release?: boolean): Promise<ArrayLike<number>>;
  dispose?(): void;
}
interface TensorLike {
  data: ArrayLike<number>;
  location?: string;
  ort_tensor?: OrtTensorLike;
  dispose?(): void;
}
interface TokenClassifier {
  (inputs: { input_ids: Tensor; attention_mask: Tensor }): Promise<{ logits: TensorLike }>;
  config: { id2label: Record<string, string> };
  dispose(): Promise<unknown>;
}
interface Tokenizer {
  encode(text: string, opts: { add_special_tokens: boolean }): number[];
  get_vocab(): Map<string, number> | Record<string, number>;
}
interface GpuAdapterLike {
  features: { has(f: string): boolean };
  info?: { vendor?: string; architecture?: string };
}
interface GpuLike {
  requestAdapter(opts?: { powerPreference?: string }): Promise<GpuAdapterLike | null>;
}

// ---------------------------------------------------------------------------------------------------------------
// Model variants and files
// ---------------------------------------------------------------------------------------------------------------

async function probeGpu(): Promise<GpuProbe> {
  const gpu = (navigator as Navigator & { gpu?: GpuLike }).gpu;
  if (!gpu) return { available: false, f16: false, reason: "WebGPU is not available in this browser" };
  try {
    const a = await gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!a) return { available: false, f16: false, reason: "WebGPU adapter unavailable" };
    return {
      available: true,
      f16: a.features.has("shader-f16"),
      vendor: a.info?.vendor,
      architecture: a.info?.architecture,
    };
  } catch (e) {
    return { available: false, f16: false, reason: `WebGPU adapter request failed: ${errMsg(e)}` };
  }
}

/** HEAD-checks the files of each layout of `variant`; returns the first complete layout. */
async function resolveFiles(variant: ModelVariant, dtype: Dtype): Promise<ResolvedFiles | null> {
  for (const layout of LAYOUTS[variant]) {
    const onnx = `onnx/${layout.fileName}${SUFFIX[dtype]}.onnx`;
    const paths = layout.external ? [onnx, `${onnx}_data`] : [onnx];
    const files: ResolvedFiles["files"] = [];
    for (const path of paths) {
      const bytes = await headSize(MODEL_BASE + path);
      if (bytes === null) break;
      files.push({ path, bytes });
    }
    if (files.length === paths.length) return { ...layout, files };
  }
  return null;
}

/** Content-Length of a URL, -1 if unknown (network error: let the loader try, it may be in Cache Storage), null if 404. */
async function headSize(url: string): Promise<number | null> {
  try {
    const r = await baseFetch(url, { method: "HEAD" });
    if (!r.ok) return null;
    return Number(r.headers.get("content-length") ?? -1);
  } catch {
    return -1;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------------------------

interface Loaded {
  model: TokenClassifier;
  tokenizer: Tokenizer;
  id2tok: string[];
  scheme: LabelScheme;
  special: SpecialTokens;
  info: InferenceInfo;
}

let loaded: Loaded | null = null;
/** WebGPU: round batch shapes up to a multiple of this many positions (fewer distinct shapes to compile). */
let padMultiple = 0;
// An incognito session's worker is named "inference-incognito" (src/services/inference.ts): no detection cache at
// all, so nothing of its documents reaches IndexedDB. The pipeline also passes useCache: false there.
const INCOGNITO = typeof self !== "undefined" && (self as { name?: string }).name === "inference-incognito";
const cache = new InferenceCache(undefined, undefined, INCOGNITO);
const jobs = new Map<string, { cancelled: boolean }>();

/** All model work runs one at a time (one ORT session; init/unload must not race detect). */
let chain: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

const now = (): number => performance.now();
const yieldToEventLoop = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
function namedError(name: string, message: string): Error {
  const e = new Error(message);
  e.name = name;
  return e;
}

// ---------------------------------------------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------------------------------------------

function throttled(
  cb: ((p: InferenceLoadProgress) => void) | undefined,
): (p: InferenceLoadProgress, force?: boolean) => void {
  let last = 0;
  return (p, force = false) => {
    if (!cb) return;
    const t = now();
    if (!force && t - last < 100) return;
    last = t;
    Promise.resolve(cb(p)).catch(() => undefined);
  };
}

async function loadTokenizer(): Promise<{ tokenizer: Tokenizer; id2tok: string[]; special: SpecialTokens }> {
  const tokenizer = (await AutoTokenizer.from_pretrained(MODEL_ID)) as unknown as Tokenizer;
  const vocab = tokenizer.get_vocab();
  const entries: Iterable<[string, number]> = vocab instanceof Map ? vocab : Object.entries(vocab);
  const id2tok: string[] = [];
  const byToken = new Map<string, number>();
  for (const [t, i] of entries) {
    id2tok[i] = t;
    byToken.set(t, i);
  }
  const special: SpecialTokens = {
    bos: byToken.get("<bos>") ?? MODEL_SPECIAL_TOKENS.bos,
    eos: byToken.get("<eos>") ?? MODEL_SPECIAL_TOKENS.eos,
    pad: byToken.get("<pad>") ?? MODEL_SPECIAL_TOKENS.pad,
  };
  return { tokenizer, id2tok, special };
}

async function loadModel(c: Candidate, files: ResolvedFiles): Promise<TokenClassifier> {
  const model = await AutoModelForTokenClassification.from_pretrained(MODEL_ID, {
    device: c.backend,
    dtype: dtypeOf(c.variant),
    model_file_name: files.fileName,
    use_external_data_format: files.external,
  });
  return model as unknown as TokenClassifier;
}

async function runModel(model: TokenClassifier, p: PackedBatch): Promise<Float32Array> {
  const shape = [p.batch, p.seqLen];
  const inputIds = new Tensor("int64", p.inputIds, shape);
  const mask = new Tensor("int64", p.attentionMask, shape);
  let logits: TensorLike | undefined;
  try {
    ({ logits } = await model({ input_ids: inputIds, attention_mask: mask }));
    const onGpu = logits.location === "gpu-buffer" || logits.ort_tensor?.location === "gpu-buffer";
    const data = onGpu && logits.ort_tensor?.getData ? await logits.ort_tensor.getData(true) : logits.data;
    if (data instanceof Float32Array) return data;
    if (data instanceof Uint16Array) throw new Error("model returned raw float16 logits; expected float32 outputs");
    return Float32Array.from(data);
  } finally {
    logits?.dispose?.();
    inputIds.dispose();
    mask.dispose();
  }
}

async function warmup(l: Loaded, batchSize: number): Promise<void> {
  const seqLen = l.info.backend === "webgpu" ? 512 : 32;
  const ids = new BigInt64Array(batchSize * seqLen).fill(5n);
  const mask = new BigInt64Array(batchSize * seqLen).fill(1n);
  for (let b = 0; b < batchSize; b++) {
    ids[b * seqLen] = BigInt(l.special.bos);
    ids[(b + 1) * seqLen - 1] = BigInt(l.special.eos);
  }
  await runModel(l.model, { inputIds: ids, attentionMask: mask, batch: batchSize, seqLen });
}

async function doInit(
  opts: InferenceInitOptions,
  onProgress?: (p: InferenceLoadProgress) => void,
): Promise<InferenceInfo> {
  const t0 = now();
  const report = throttled(onProgress);
  const hc = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 4 : 4;
  const threads = Math.max(1, Math.min(opts.threads ?? Math.min(8, hc), hc));
  // Thread count is fixed once ORT's WASM module is initialized (first session in this worker).
  if (env.backends.onnx.wasm) env.backends.onnx.wasm.numThreads = threads;

  const gpu = await probeGpu();
  const { list, note } = planCandidates(opts, gpu);
  let fallbackReason = note;

  report({ phase: "download", loaded: 0, total: 0, file: "tokenizer.json" }, true);
  const tok = await loadTokenizer();

  let l: Loaded | null = null;
  let skipGpu = false;
  for (const c of list) {
    if (c.backend === "webgpu" && skipGpu) continue;
    const files = await resolveFiles(c.variant, dtypeOf(c.variant));
    if (!files) {
      const why = `${c.backend} ${c.variant} model files are not deployed`;
      fallbackReason = fallbackReason ? `${fallbackReason}; ${why}` : why;
      continue;
    }
    const total = files.files.reduce((a, f) => a + Math.max(0, f.bytes), 0);
    let got = 0;
    let initReported = false;
    onDownloadBytes = (url, n) => {
      got += n;
      if (total > 0 && got >= total) {
        // all bytes are in: ONNX Runtime now builds the session (several seconds on WebGPU)
        if (!initReported) report({ phase: "init", loaded: 0, total: 1 }, true);
        initReported = true;
        return;
      }
      report({ phase: "download", loaded: got, total: total || got, file: url.split("/").pop() });
    };
    report({ phase: "download", loaded: 0, total, file: files.files[0].path }, true);
    let model: TokenClassifier | null = null;
    try {
      model = await loadModel(c, files);
      onDownloadBytes = null;
      report({ phase: "init", loaded: 1, total: 1 }, true);
      const scheme = labelScheme(model.config.id2label);
      const labels = scheme.types.filter((t): t is PiiLabel => (PII_LABELS as readonly string[]).includes(t));
      const batchSize = Math.max(1, Math.floor(opts.batchSize ?? (c.backend === "webgpu" ? 8 : 1)));
      const info: InferenceInfo = {
        backend: c.backend,
        variant: c.variant,
        threads: self.crossOriginIsolated ? threads : 1,
        batchSize,
        labels,
        loadMs: 0,
      };
      if (gpu.available) info.gpu = { vendor: gpu.vendor, architecture: gpu.architecture, f16: gpu.f16 };
      const cand: Loaded = { model, ...tok, scheme, info };
      report({ phase: "warmup", loaded: 0, total: 1 }, true);
      await warmup(cand, batchSize); // a model can load and still fail its first run (unsupported op, GPU OOM)
      report({ phase: "warmup", loaded: 1, total: 1 }, true);
      if (fallbackReason && (c.backend === "wasm" || c !== list[0])) info.fallbackReason = fallbackReason;
      l = cand;
      break;
    } catch (e) {
      if (model) await model.dispose().catch(() => undefined);
      const why = `${c.backend} ${c.variant} failed: ${errMsg(e)}`;
      fallbackReason = fallbackReason ? `${fallbackReason}; ${why}` : why;
      // A WebGPU failure (device lost, out of memory, unsupported op) will not be fixed by a bigger GPU variant.
      if (c.backend === "webgpu") skipGpu = true;
    } finally {
      onDownloadBytes = null;
    }
  }
  if (!l) throw namedError("ModelLoadError", `Could not load the PII model. ${fallbackReason ?? ""}`.trim());
  const info = l.info;
  info.loadMs = Math.round(now() - t0);
  loaded = l;
  return info;
}

async function doUnload(): Promise<void> {
  const l = loaded;
  loaded = null;
  if (l) await l.model.dispose().catch(() => undefined);
}

// ---------------------------------------------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------------------------------------------

function tokenizeWith(l: Loaded): (text: string) => TokenizedText {
  return (text) => {
    const ids = l.tokenizer.encode(text, { add_special_tokens: false });
    const tokens = new Array<string>(ids.length);
    for (let k = 0; k < ids.length; k++) tokens[k] = l.id2tok[ids[k]] ?? "";
    return { ids, tokens };
  };
}

async function doDetect(
  jobId: string,
  segments: DetectSegment[],
  opts: DetectOptions,
  onSegment: (r: SegmentResult) => void,
): Promise<DetectStats> {
  const job = jobs.get(jobId) ?? { cancelled: false };
  const checkCancelled = (): void => {
    if (job.cancelled) throw namedError("AbortError", "Detection cancelled");
  };
  checkCancelled();
  const l = loaded;
  if (!l) throw namedError("ModelNotLoaded", "The PII model is not loaded (call init first)");
  const t0 = now();
  const pipelineOpts = {
    rules: opts.rules,
    suppressNonPersonal: opts.suppressNonPersonal,
    sensitiveKeywords: opts.sensitiveKeywords,
  };
  const variant = l.info.variant;

  // Deliveries to the main thread are not awaited one by one (that would stall the GPU on IndexedDB writes), but at
  // most 16 are in flight, and all are settled before detect() resolves.
  const inflight = new Set<Promise<unknown>>();
  let callbackError: unknown = null;
  const deliver = async (r: SegmentResult): Promise<void> => {
    const p = Promise.resolve()
      .then(() => onSegment(r))
      .catch((e: unknown) => {
        callbackError ??= e;
      });
    inflight.add(p);
    void p.finally(() => inflight.delete(p));
    if (inflight.size >= 16) await Promise.race(inflight);
  };
  const failures: Array<{ id: string; message: string }> = [];
  const fail = async (id: string, e: unknown): Promise<void> => {
    const message = errMsg(e);
    failures.push({ id, message });
    await deliver({ id, spans: [], cached: false, positions: 0, ms: 0, error: message });
  };
  const finish = async (
    id: string,
    text: string,
    modelSpans: Span[],
    cached: boolean,
    positions: number,
    ms: number,
  ): Promise<void> => {
    const tp = now();
    let spans: ReturnType<typeof detectPipeline>;
    try {
      spans = detectPipeline(text, modelSpans, pipelineOpts);
    } catch (e) {
      await fail(id, e);
      return;
    }
    await deliver({ id, spans, cached, positions, ms: ms + (now() - tp) });
  };

  // 1. cache
  const useCache = (opts.useCache ?? true) && cache.enabled;
  const keys = useCache ? await Promise.all(segments.map((s) => cache.key(MODEL_OUTPUT_VERSION, variant, s.text))) : [];
  // The owner (a document id) lets deleting that document release its rows (src/services/detection-cache.ts).
  const hits = useCache
    ? await cache.getMany(
        keys,
        segments.map((s) => s.text),
        opts.owner,
      )
    : [];
  const misses: DetectSegment[] = [];
  const keyOf = new Map<string, string>();
  let cachedSegments = 0;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const hit = hits[i];
    if (hit) {
      cachedSegments++;
      await finish(s.id, s.text, hit, true, 0, 0);
      continue;
    }
    misses.push(s);
    if (useCache) keyOf.set(s.id, keys[i]);
  }
  checkCancelled();

  // 2. model
  const textOf = new Map(misses.map((s) => [s.id, s.text] as const));
  let toStore: Array<{ key: string; spans: Span[] }> = [];
  const flushCache = (): void => {
    if (!toStore.length) return;
    const batch = toStore;
    toStore = [];
    void cache.putMany(batch, opts.owner);
  };
  let modelStats = { positions: 0, ms: 0 };
  if (misses.length) {
    try {
      const st = await decodeSegments(
        misses,
        l.scheme,
        tokenizeWith(l),
        (p) => runModel(l.model, p),
        {
          batchSize: l.info.batchSize,
          special: l.special,
          padMultiple: l.info.backend === "webgpu" ? padMultiple : 0,
          // WASM inference blocks this thread for a whole batch; yield so Comlink can deliver cancel() in between.
          checkpoint: async () => {
            await yieldToEventLoop();
            checkCancelled();
          },
        },
        {
          onSegment: async (r: ScheduledSegment) => {
            const key = keyOf.get(r.id);
            if (key) {
              toStore.push({ key, spans: r.spans });
              if (toStore.length >= 32) flushCache();
            }
            await finish(r.id, textOf.get(r.id) ?? "", r.spans, false, r.positions, r.ms);
          },
          onSegmentError: (id, e) => fail(id, e),
        },
      );
      modelStats = { positions: st.positions, ms: st.ms };
    } catch (e) {
      flushCache();
      await Promise.allSettled([...inflight]);
      if (e instanceof Error && e.name === "AbortError") throw e;
      // The session may be unusable (device lost, OOM): drop it so the next init() reloads cleanly.
      await doUnload();
      throw namedError(
        "ModelError",
        `Inference failed on ${l.info.backend} (${l.info.variant}): ${errMsg(e)}. The model was unloaded; it will reload on the next run.`,
      );
    }
  }
  flushCache();
  await Promise.allSettled([...inflight]);
  if (callbackError) throw namedError("CallbackError", `Saving detection results failed: ${errMsg(callbackError)}`);
  if (failures.length) {
    throw namedError(
      "SegmentError",
      `${failures.length} of ${segments.length} segments could not be processed (first: ${failures[0].message})`,
    );
  }
  const ms = now() - t0;
  const chars = misses.reduce((a, s) => a + s.text.length, 0);
  return {
    segments: segments.length,
    cachedSegments,
    positions: modelStats.positions,
    ms,
    positionsPerSecond: modelStats.ms > 0 ? modelStats.positions / (modelStats.ms / 1000) : 0,
    modelMs: modelStats.ms,
    chars,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------------------------------------------

/** Extra knobs for benchmarks / e2e tests (not part of the app contract). */
export interface InferenceDebugApi {
  tune(opts: { padMultiple?: number }): Promise<void>;
  /** Raw model speed: `reps` calls of [batch, seqLen] full windows; ms per call (no tokenization / decoding). */
  benchModel(opts: {
    batch: number;
    seqLen: number;
    reps: number;
  }): Promise<{ msPerCall: number[]; positionsPerSecond: number }>;
}

const api: InferenceApi & InferenceDebugApi = {
  init(opts, onProgress) {
    return exclusive(async () => {
      if (loaded && satisfies(loaded.info, opts)) {
        if (opts.batchSize) loaded.info.batchSize = Math.max(1, Math.floor(opts.batchSize));
        return loaded.info;
      }
      await doUnload();
      return doInit(opts, onProgress);
    });
  },
  async info() {
    return loaded?.info ?? null;
  },
  detect(jobId, segments, opts, onSegment) {
    if (!jobs.has(jobId)) jobs.set(jobId, { cancelled: false });
    // Cache writes finish before detect() settles (also when cancelled): once the pipeline has stopped a document's
    // job, no write can add it as an owner after its rows were released (added for cleanup).
    return exclusive(async () => {
      try {
        return await doDetect(jobId, segments, opts, onSegment);
      } finally {
        await cache.flush();
      }
    }).finally(() => jobs.delete(jobId));
  },
  async cancel(jobId) {
    const j = jobs.get(jobId);
    if (j) j.cancelled = true;
  },
  unload() {
    for (const j of jobs.values()) j.cancelled = true;
    return exclusive(doUnload);
  },
  cacheStats() {
    return cache.stats();
  },
  clearCache() {
    return cache.clear();
  },
  async tune(opts) {
    if (opts.padMultiple !== undefined) padMultiple = Math.max(0, Math.floor(opts.padMultiple));
  },
  benchModel({ batch, seqLen, reps }) {
    return exclusive(async () => {
      const l = loaded;
      if (!l) throw namedError("ModelNotLoaded", "The PII model is not loaded (call init first)");
      const ids = new BigInt64Array(batch * seqLen).fill(1000n);
      const mask = new BigInt64Array(batch * seqLen).fill(1n);
      const msPerCall: number[] = [];
      for (let r = 0; r < reps; r++) {
        const t = now();
        await runModel(l.model, { inputIds: ids, attentionMask: mask, batch, seqLen });
        msPerCall.push(now() - t);
      }
      const total = msPerCall.reduce((a, b) => a + b, 0);
      return { msPerCall, positionsPerSecond: (reps * batch * seqLen) / (total / 1000) };
    });
  },
};

Comlink.expose(api);
