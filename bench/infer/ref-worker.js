// Parity reference: runs the verbatim HF-space decoder (ref/pii-ref.js, WASM q8, 512/128 windows) on the corpus and
// optionally captures the raw logits of every model call (for the decoder golden fixture).

import { AGREEMENT_TEXTS, LONG_DOCS } from "./corpus.mjs";
import { env, PIIDetector, tokenOffsets } from "./ref/pii-ref.js";

const MODEL_ID = "bardsai/eu-pii-anonimization-multilang-v3";
let det = null;

const cmds = {
  async load({ threads = 8 }) {
    env.localModelPath = "/models/";
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    env.useBrowserCache = false;
    env.backends.onnx.wasm.wasmPaths = "/ort/";
    env.backends.onnx.wasm.numThreads = threads;
    const t0 = performance.now();
    det = await PIIDetector.load(MODEL_ID, { dtype: "q8" });
    return { ms: performance.now() - t0, types: det.types.length };
  },

  /** pii.js predict() on each doc of the named corpus; with capture, also token ids/strings and per-call logits. */
  async predict({ name = "agreement", ids: only, docs: given, capture = false }) {
    let docs =
      given ??
      (name === "agreement" ? AGREEMENT_TEXTS : name === "long" ? LONG_DOCS : [...AGREEMENT_TEXTS, ...LONG_DOCS]);
    if (only) docs = docs.filter((d) => only.includes(d.id));
    const out = [];
    const realModel = det.model;
    for (const d of docs) {
      const calls = [];
      if (capture) {
        det.model = async (inputs) => {
          const res = await realModel(inputs);
          calls.push({ dims: res.logits.dims, data: Float32Array.from(res.logits.data) });
          return res;
        };
      }
      const t0 = performance.now();
      const spans = await det.predict(d.text);
      const ms = performance.now() - t0;
      det.model = realModel;
      const rec = { id: d.id, ms, spans: spans.map((s) => [s.start, s.end, s.label]) };
      if (capture) {
        const ids = det.tok.encode(d.text, { add_special_tokens: false });
        rec.text = d.text;
        rec.tokenIds = ids;
        rec.tokens = ids.map((i) => det.id2tok[i] ?? "");
        rec.calls = calls;
      }
      out.push(rec);
    }
    return out;
  },
};

/** pii.js tokenOffsets for arbitrary strings (with the real tokenizer), for the unit-test fixture. */
cmds.offsets = async ({ strings }) =>
  strings.map((text) => {
    const ids = det.tok.encode(text, { add_special_tokens: false });
    const tokens = ids.map((i) => det.id2tok[i] ?? "");
    return { text, tokenIds: ids, tokens, offsets: tokenOffsets(text, tokens) };
  });

self.onmessage = async ({ data }) => {
  const { id, cmd, args } = data;
  try {
    self.postMessage({ type: "result", id, ok: true, result: await cmds[cmd](args ?? {}) });
  } catch (e) {
    self.postMessage({ type: "result", id, ok: false, error: String(e?.stack ?? e) });
  }
};
