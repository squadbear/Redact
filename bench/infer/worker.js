// Inference benchmark worker: runs exactly the way the app will (module Web Worker, transformers.js 4.3.2,
// local model files, decoder from src/core/detect/decoder.ts). Driven by bench/infer/main.js via postMessage.
import { AutoModelForTokenClassification, AutoTokenizer, env, Tensor } from "@huggingface/transformers";
import * as dec from "../../src/core/detect/decoder.ts";
import { AGREEMENT_TEXTS, LONG_DOCS, longDocument, POLISH_PAGE } from "./corpus.mjs";

const MODEL_ID = "bardsai/eu-pii-anonimization-multilang-v3";
const now = () => performance.now();

// Track WebAssembly memories (ORT's heap) so the bench can report the WASM heap size cheaply. (performance.
// measureUserAgentSpecificMemory takes ~60 s once ORT's pthread workers exist: they sit in Atomics.wait.)
const wasmMemories = [];
{
  const OrigMemory = WebAssembly.Memory;
  const Hooked = function (desc) {
    const m = new OrigMemory(desc);
    wasmMemories.push(m);
    return m;
  };
  Hooked.prototype = OrigMemory.prototype;
  WebAssembly.Memory = Hooked;
  const origInstantiate = WebAssembly.instantiate;
  WebAssembly.instantiate = async function (...a) {
    const r = await origInstantiate.apply(this, a);
    const inst = r.instance ?? r;
    const mem = inst?.exports && Object.values(inst.exports).find((v) => v instanceof OrigMemory);
    if (mem && !wasmMemories.includes(mem)) wasmMemories.push(mem);
    return r;
  };
}
const heapBytes = () => wasmMemories.reduce((a, m) => a + m.buffer.byteLength, 0);

let tok = null;
let id2tok = null;
let model = null;
let session = null;
let scheme = null;
let special = dec.MODEL_SPECIAL_TOKENS;
let loadCfg = null;
/** Tokenized corpora cache: name -> [{id, text, ids, tokens, offsets}] */
const corpora = new Map();
/** Direct-ORT state for static-shape / graph-capture runs. */
let direct = null;

function configureEnv({ threads = 4, browserCache = false, logLevel } = {}) {
  env.localModelPath = "/models/";
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.useBrowserCache = !!browserCache;
  env.backends.onnx.wasm.wasmPaths = "/ort/";
  env.backends.onnx.wasm.numThreads = threads;
  if (logLevel !== undefined) env.backends.onnx.logLevel = logLevel;
}

async function gpuInfo() {
  if (!navigator.gpu) return null;
  const a = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!a) return null;
  return {
    vendor: a.info?.vendor,
    architecture: a.info?.architecture,
    description: a.info?.description,
    f16: a.features.has("shader-f16"),
    maxBufferSize: a.limits.maxBufferSize,
    maxStorageBufferBindingSize: a.limits.maxStorageBufferBindingSize,
  };
}

const cmds = {
  /** Current size of ORT's WebAssembly heap(s); WASM memory only grows, so this is the high-water mark. */
  async heap() {
    return { wasmHeapBytes: heapBytes(), memories: wasmMemories.length };
  },

  async init(cfg) {
    configureEnv(cfg);
    return {
      crossOriginIsolated: self.crossOriginIsolated,
      hardwareConcurrency: navigator.hardwareConcurrency,
      userAgent: navigator.userAgent,
      ort: env.backends.onnx.versions,
      gpu: await gpuInfo(),
      threads: env.backends.onnx.wasm.numThreads,
    };
  },

  /** Standalone fetch + compile of the ORT WASM binary transformers.js uses (asyncify build incl. WebGPU EP). */
  async wasmCompile({ file = "ort-wasm-simd-threaded.asyncify.wasm" } = {}) {
    const t0 = now();
    const buf = await (await fetch(`/ort/${file}`)).arrayBuffer();
    const t1 = now();
    await WebAssembly.compile(buf);
    return { file, bytes: buf.byteLength, fetchMs: t1 - t0, compileMs: now() - t1 };
  },

  /** Raw fetch speed of a model file (no transformers.js), optionally streaming through a reader. */
  async fetchSpeed({ path, stream = false }) {
    const t0 = now();
    const r = await fetch(path);
    let bytes = 0;
    if (stream) {
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
      }
    } else bytes = (await r.arrayBuffer()).byteLength;
    return { path, bytes, ms: now() - t0, MBps: bytes / 2 ** 20 / ((now() - t0) / 1000) };
  },

  async loadTokenizer() {
    const t0 = now();
    tok = await AutoTokenizer.from_pretrained(MODEL_ID);
    const t1 = now();
    const vocab = tok.get_vocab();
    id2tok = [];
    for (const [t, i] of vocab instanceof Map ? vocab : Object.entries(vocab)) id2tok[i] = t;
    const t2 = now();
    const v = vocab instanceof Map ? vocab : new Map(Object.entries(vocab));
    special = { bos: v.get("<bos>"), eos: v.get("<eos>"), pad: v.get("<pad>") };
    return { loadMs: t1 - t0, vocabMs: t2 - t1, vocabSize: id2tok.length, special };
  },

  /**
   * Loads the model. `progress: true` passes a progress_callback to from_pretrained, which in transformers.js 4.3.2
   * triggers a metadata probe (a full GET per file whose body is never consumed) - measured ~20 s stall with local
   * files. By default we instead time the download through an env.fetch wrapper (the same trick gives a cheap
   * byte-level progress bar in the app).
   */
  async loadModel({ device, dtype, session_options, progress = false, model_file_name, use_external_data_format }) {
    if (model) await cmds.disposeModel();
    loadCfg = { device, dtype, session_options };
    const marks = {};
    const timeline = [];
    const t0 = now();
    const origFetch = env.fetch;
    env.fetch = async (url, init) => {
      const r = await origFetch(url, init);
      if (!/\.onnx(_data)?$/.test(String(url)) || !r.body) return r;
      let loaded = 0;
      const counter = new TransformStream({
        transform(chunk, ctl) {
          loaded += chunk.byteLength;
          ctl.enqueue(chunk);
        },
        flush() {
          marks.done = now() - t0;
          marks.bytes = loaded;
        },
      });
      return new Response(r.body.pipeThrough(counter), {
        status: r.status,
        statusText: r.statusText,
        headers: r.headers,
      });
    };
    model = await AutoModelForTokenClassification.from_pretrained(MODEL_ID, {
      device,
      dtype,
      session_options,
      model_file_name,
      use_external_data_format,
      progress_callback: progress
        ? (p) => {
            if (p.status !== "progress" || !timeline.some((x) => x.file === p.file && x.status === "progress"))
              timeline.push({ t: Math.round(now() - t0), status: p.status, file: p.file });
            if (p.file?.endsWith(".onnx") && (p.status === "done" || p.status === "download"))
              marks[p.status] = now() - t0;
          }
        : undefined,
    });
    const ms = now() - t0;
    env.fetch = origFetch;
    scheme = dec.labelScheme(model.config.id2label);
    session = model.sessions.model ?? Object.values(model.sessions)[0];
    return {
      ms,
      fetchMs: marks.done,
      sessionMs: marks.done !== undefined ? ms - marks.done : undefined,
      inputNames: session.inputNames,
      outputNames: session.outputNames,
      timeline,
    };
  },

  async disposeModel() {
    if (direct) {
      for (const b of direct.buffers) b.destroy?.();
      direct = null;
    }
    if (model) await model.dispose();
    model = null;
    session = null;
    return true;
  },

  /** Tokenizes a named corpus once (agreement | long | page | agreement+long). */
  async encodeCorpus({ name }) {
    const t0 = now();
    const docs = getCorpus(name);
    return { name, docs: docs.map((d) => ({ id: d.id, chars: d.text.length, tokens: d.ids.length })), ms: now() - t0 };
  },

  /**
   * Full decode of a corpus: cross-document window queue, `batch` windows per model call (right-padded, or padded
   * to `padTo`), accumulate in plan order, finalize. Optionally returns per-window logits (real rows only).
   */
  async runCorpus({ name, window = 512, overlap = 128, batch = 1, padTo = 0, capture = false, useDirect = false }) {
    const docs = getCorpus(name);
    const queue = [];
    const accs = docs.map((d) => new dec.CharProbAccumulator(d.text, d.offsets, scheme));
    docs.forEach((d, di) => dec.planWindows(d.ids.length, { window, overlap }).forEach((w) => queue.push({ di, w })));
    const L = scheme.labels.length;
    const t = { packMs: 0, modelMs: 0, accMs: 0, finalizeMs: 0, calls: 0, positions: 0, realTokens: 0 };
    const logits = capture ? {} : undefined;
    const t0 = now();
    for (let i = 0; i < queue.length; i += batch) {
      const group = queue.slice(i, i + batch);
      let ta = now();
      const packed = dec.packBatch(
        group.map((g) => ({ ids: docs[g.di].ids, window: g.w })),
        special,
        padTo,
      );
      t.packMs += now() - ta;
      ta = now();
      const out = useDirect ? await runDirect(packed) : await runPacked(packed);
      t.modelMs += now() - ta;
      ta = now();
      t.calls++;
      t.positions += packed.batch * packed.seqLen;
      group.forEach((g, b) => {
        const base = b * packed.seqLen * L;
        accs[g.di].accumulate(g.w, out, base);
        const len = dec.windowSeqLen(g.w);
        t.realTokens += len;
        if (capture) logits[`${docs[g.di].id}#${g.w.index}`] = out.slice(base, base + len * L);
      });
      t.accMs += now() - ta;
    }
    let ta = now();
    const spans = docs.map((d, di) => ({ id: d.id, spans: accs[di].finalize().map(compactSpan) }));
    t.finalizeMs = now() - ta;
    t.totalMs = now() - t0;
    t.windows = queue.length;
    return { spans, timing: t, logits };
  },

  /**
   * Throughput on full-length windows from the long documents: `reps` timed passes over `nWindows` windows,
   * `batch` per call. Returns per-pass wall time (model + accumulate) and the first-call latency (shader warmup).
   */
  async throughput({
    window = 512,
    overlap = 128,
    batch = 1,
    nWindows = 32,
    reps = 3,
    useDirect = false,
    skipWarmup = false,
  }) {
    const docs = getCorpus("long");
    const items = [];
    for (const d of docs)
      for (const w of dec.planWindows(d.ids.length, { window, overlap }))
        if (dec.windowSeqLen(w) === window) items.push({ d, w });
    if (items.length === 0) throw new Error("no full windows");
    while (items.length < nWindows) items.push(...items.slice(0, nWindows - items.length));
    const work = items.slice(0, nWindows);
    const L = scheme.labels.length;
    const run = async () => {
      const accs = new Map();
      let modelMs = 0;
      const t0 = now();
      for (let i = 0; i < work.length; i += batch) {
        const group = work.slice(i, i + batch);
        const packed = dec.packBatch(
          group.map((g) => ({ ids: g.d.ids, window: g.w })),
          special,
          0,
        );
        const tm = now();
        const out = useDirect ? await runDirect(packed) : await runPacked(packed);
        modelMs += now() - tm;
        group.forEach((g, b) => {
          let a = accs.get(g.d.id);
          if (!a) accs.set(g.d.id, (a = new dec.CharProbAccumulator(g.d.text, g.d.offsets, scheme)));
          a.accumulate(g.w, out, b * packed.seqLen * L);
        });
      }
      return { ms: now() - t0, modelMs };
    };
    // Warmup: first call at this shape (pipeline/shader compilation on WebGPU).
    const wg = work.slice(0, batch);
    if (skipWarmup) {
      const passes = [];
      for (let r = 0; r < reps; r++) passes.push(await run());
      return { window, batch, nWindows: work.length, tokensPerPass: work.length * window, firstCallMs: null, passes };
    }
    const tw = now();
    const out = useDirect
      ? await runDirect(
          dec.packBatch(
            wg.map((g) => ({ ids: g.d.ids, window: g.w })),
            special,
            0,
          ),
        )
      : await runPacked(
          dec.packBatch(
            wg.map((g) => ({ ids: g.d.ids, window: g.w })),
            special,
            0,
          ),
        );
    const firstCallMs = now() - tw;
    if (!out || out.length !== wg.length * window * L) throw new Error(`bad logits length ${out?.length}`);
    const passes = [];
    for (let r = 0; r < reps; r++) passes.push(await run());
    const tokens = work.length * window;
    return { window, batch, nWindows: work.length, tokensPerPass: tokens, firstCallMs, passes };
  },

  /** Tokenizer throughput on a long text (default 1M chars). */
  async tokenizeBench({ chars = 1_000_000 }) {
    const text = longDocument(7, chars).slice(0, chars);
    const t0 = now();
    const ids = tok.encode(text, { add_special_tokens: false });
    const t1 = now();
    const tokens = ids.map((i) => id2tok[i] ?? "");
    const t2 = now();
    const offsets = dec.tokenOffsets(text, tokens);
    const t3 = now();
    // Sanity: offsets must cover the text monotonically.
    let maxEnd = 0;
    for (let k = 0; k < offsets.length; k += 2) maxEnd = Math.max(maxEnd, offsets[k + 1]);
    return {
      chars: text.length,
      tokens: ids.length,
      encodeMs: t1 - t0,
      mapMs: t2 - t1,
      offsetsMs: t3 - t2,
      coveredTo: maxEnd,
    };
  },

  /** Tokens for one page (~3000 chars) of Polish legal prose. */
  async pageTokens() {
    const ids = tok.encode(POLISH_PAGE, { add_special_tokens: false });
    return { chars: POLISH_PAGE.length, tokens: ids.length, charsPerToken: POLISH_PAGE.length / ids.length };
  },

  /** End-to-end pipeline on one long text: tokenize, offsets, windows, model, finalize. */
  async longText({ chars = 300_000, window = 512, overlap = 128, batch = 1, useDirect = false }) {
    const text = longDocument(11, chars).slice(0, chars);
    const t = {};
    let t0 = now();
    const ids = tok.encode(text, { add_special_tokens: false });
    t.encodeMs = now() - t0;
    t0 = now();
    const tokens = ids.map((i) => id2tok[i] ?? "");
    const offsets = dec.tokenOffsets(text, tokens);
    t.offsetsMs = now() - t0;
    t0 = now();
    const acc = new dec.CharProbAccumulator(text, offsets, scheme);
    const windows = dec.planWindows(ids.length, { window, overlap });
    const L = scheme.labels.length;
    for (let i = 0; i < windows.length; i += batch) {
      const group = windows.slice(i, i + batch);
      const packed = dec.packBatch(
        group.map((w) => ({ ids, window: w })),
        special,
        0,
      );
      const out = useDirect ? await runDirect(packed) : await runPacked(packed);
      group.forEach((w, b) => acc.accumulate(w, out, b * packed.seqLen * L));
    }
    t.modelMs = now() - t0;
    t0 = now();
    const spans = acc.finalize();
    t.finalizeMs = now() - t0;
    const byLabel = {};
    for (const s of spans) byLabel[s.label] = (byLabel[s.label] ?? 0) + 1;
    return { chars: text.length, tokens: ids.length, windows: windows.length, spans: spans.length, byLabel, timing: t };
  },

  /**
   * Memory stability: `n` windows in `batch`-sized calls; after every `every` windows the worker posts a tick
   * and waits for the page to sample memory and ack.
   */
  async stability({ n = 200, batch = 1, every = 20, window = 512 }, ctx) {
    const docs = getCorpus("long");
    const items = [];
    for (const d of docs) for (const w of dec.planWindows(d.ids.length, { window, overlap: 128 })) items.push({ d, w });
    const L = scheme.labels.length;
    const times = [];
    for (let i = 0; i < n; i += batch) {
      const group = [];
      for (let b = 0; b < batch && i + b < n; b++) group.push(items[(i + b) % items.length]);
      const packed = dec.packBatch(
        group.map((g) => ({ ids: g.d.ids, window: g.w })),
        special,
        0,
      );
      const t0 = now();
      const out = await runPacked(packed);
      times.push(now() - t0);
      const acc = new dec.CharProbAccumulator(group[0].d.text, group[0].d.offsets, scheme);
      acc.accumulate(group[0].w, out, 0);
      if (Math.floor((i + group.length) / every) > Math.floor(i / every)) await ctx.tick(i + group.length);
    }
    return { n, batch, callMs: times };
  },

  /** Set up direct ORT runs with GPU-resident IO (needed for graph capture) for a fixed [batch, seqLen]. */
  async setupDirect({ batch, seqLen, gpuIO = true }) {
    const OrtTensor = new Tensor("int64", new BigInt64Array(1), [1]).ort_tensor.constructor;
    const device = env.backends.onnx.webgpu?.device;
    if (gpuIO && !device) throw new Error("no WebGPU device on env.backends.onnx.webgpu.device");
    const L = scheme.labels.length;
    direct = { OrtTensor, device, batch, seqLen, gpuIO, buffers: [] };
    if (gpuIO) {
      const mk = (size, usage) => {
        const b = device.createBuffer({ size, usage });
        direct.buffers.push(b);
        return b;
      };
      const S = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
      direct.idsBuf = mk(batch * seqLen * 8, S);
      direct.maskBuf = mk(batch * seqLen * 8, S);
      direct.outBuf = mk(batch * seqLen * L * 4, S);
      direct.readBuf = mk(batch * seqLen * L * 4, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
      direct.ids = OrtTensor.fromGpuBuffer(direct.idsBuf, { dataType: "int64", dims: [batch, seqLen] });
      direct.mask = OrtTensor.fromGpuBuffer(direct.maskBuf, { dataType: "int64", dims: [batch, seqLen] });
      direct.out = OrtTensor.fromGpuBuffer(direct.outBuf, { dataType: "float32", dims: [batch, seqLen, L] });
    }
    return { ok: true };
  },
};

// ---------------------------------------------------------------------------------------------------------------

function compactSpan(s) {
  return [s.start, s.end, s.label, Math.round(s.score * 1e4) / 1e4];
}

function getCorpus(name) {
  if (corpora.has(name)) return corpora.get(name);
  let src;
  if (name === "agreement") src = AGREEMENT_TEXTS.map(({ id, text }) => ({ id, text }));
  else if (name === "long") src = LONG_DOCS;
  else if (name === "page") src = [{ id: "page", text: POLISH_PAGE }];
  else if (name === "all") src = [...AGREEMENT_TEXTS.map(({ id, text }) => ({ id, text })), ...LONG_DOCS];
  else throw new Error(`unknown corpus ${name}`);
  const docs = src.map(({ id, text }) => {
    const ids = tok.encode(text, { add_special_tokens: false });
    const tokens = ids.map((i) => id2tok[i] ?? "");
    return { id, text, ids, tokens, offsets: dec.tokenOffsets(text, tokens) };
  });
  corpora.set(name, docs);
  return docs;
}

/** Runs a packed batch through transformers.js (`model({input_ids, attention_mask})`) and returns CPU logits. */
async function runPacked(p) {
  // A session created with freeDimensionOverrides {b, t} only accepts that exact shape: pad rows/positions.
  const fixed = loadCfg?.session_options?.freeDimensionOverrides;
  if (fixed && (p.batch < (fixed.b ?? p.batch) || p.seqLen < (fixed.t ?? p.seqLen))) {
    const fb = fixed.b ?? p.batch,
      ft = fixed.t ?? p.seqLen,
      L = scheme.labels.length;
    const ids = new BigInt64Array(fb * ft).fill(BigInt(special.pad));
    const mask = new BigInt64Array(fb * ft);
    for (let b = 0; b < fb; b++) {
      if (b < p.batch) {
        ids.set(p.inputIds.subarray(b * p.seqLen, (b + 1) * p.seqLen), b * ft);
        mask.set(p.attentionMask.subarray(b * p.seqLen, (b + 1) * p.seqLen), b * ft);
      } else {
        ids[b * ft] = BigInt(special.bos);
        ids[b * ft + 1] = BigInt(special.eos);
        mask[b * ft] = 1n;
        mask[b * ft + 1] = 1n;
      }
    }
    const full = await runPacked({ inputIds: ids, attentionMask: mask, batch: fb, seqLen: ft, _fixed: true });
    const out = new Float32Array(p.batch * p.seqLen * L);
    for (let b = 0; b < p.batch; b++) out.set(full.subarray(b * ft * L, (b * ft + p.seqLen) * L), b * p.seqLen * L);
    return out;
  }
  const shape = [p.batch, p.seqLen];
  const out = await model({
    input_ids: new Tensor("int64", p.inputIds, shape),
    attention_mask: new Tensor("int64", p.attentionMask, shape),
  });
  const lg = out.logits;
  if (lg.location === "gpu-buffer" || lg.ort_tensor?.location === "gpu-buffer") {
    const data = await lg.ort_tensor.getData(true); // downloads and releases the GPU buffer
    return data;
  }
  return lg.data;
}

/**
 * Direct ORT run at a fixed [batch, seqLen] (padTo). With gpuIO, inputs are written into persistent GPU buffers and
 * logits are fetched into a persistent output buffer (required by enableGraphCapture).
 */
async function runDirect(p) {
  const d = direct;
  if (!d) throw new Error("setupDirect first");
  if (p.batch > d.batch || p.seqLen > d.seqLen)
    throw new Error(`batch ${p.batch}x${p.seqLen} exceeds direct ${d.batch}x${d.seqLen}`);
  // Re-pack to the static shape.
  const L = scheme.labels.length;
  const ids = new BigInt64Array(d.batch * d.seqLen).fill(BigInt(special.pad));
  const mask = new BigInt64Array(d.batch * d.seqLen);
  for (let b = 0; b < p.batch; b++) {
    ids.set(p.inputIds.subarray(b * p.seqLen, (b + 1) * p.seqLen), b * d.seqLen);
    mask.set(p.attentionMask.subarray(b * p.seqLen, (b + 1) * p.seqLen), b * d.seqLen);
  }
  let full;
  if (d.gpuIO) {
    d.device.queue.writeBuffer(d.idsBuf, 0, ids);
    d.device.queue.writeBuffer(d.maskBuf, 0, mask);
    await session.run({ input_ids: d.ids, attention_mask: d.mask }, { logits: d.out });
    const enc = d.device.createCommandEncoder();
    enc.copyBufferToBuffer(d.outBuf, 0, d.readBuf, 0, d.outBuf.size);
    d.device.queue.submit([enc.finish()]);
    await d.readBuf.mapAsync(GPUMapMode.READ);
    full = new Float32Array(d.readBuf.getMappedRange().slice(0));
    d.readBuf.unmap();
  } else {
    const shape = [d.batch, d.seqLen];
    const res = await session.run({
      input_ids: new d.OrtTensor("int64", ids, shape),
      attention_mask: new d.OrtTensor("int64", mask, shape),
    });
    full = res.logits.data;
  }
  if (p.seqLen === d.seqLen) return full.subarray(0, p.batch * p.seqLen * L);
  // Re-stride rows to the caller's seqLen.
  const out = new Float32Array(p.batch * p.seqLen * L);
  for (let b = 0; b < p.batch; b++)
    out.set(full.subarray(b * d.seqLen * L, (b * d.seqLen + p.seqLen) * L), b * p.seqLen * L);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------

let ackResolve = null;
self.onmessage = async ({ data }) => {
  if (data.type === "ack") {
    ackResolve?.();
    ackResolve = null;
    return;
  }
  const { id, cmd, args } = data;
  const ctx = {
    tick: (i) =>
      new Promise((res) => {
        ackResolve = res;
        self.postMessage({ type: "tick", id, i, wasmHeapBytes: heapBytes() });
      }),
  };
  try {
    const result = await cmds[cmd](args ?? {}, ctx);
    const transfer = [];
    if (result?.logits) for (const v of Object.values(result.logits)) transfer.push(v.buffer);
    self.postMessage({ type: "result", id, ok: true, result }, transfer);
  } catch (e) {
    self.postMessage({ type: "result", id, ok: false, error: String(e?.stack ?? e) });
  }
};
