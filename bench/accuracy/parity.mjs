#!/usr/bin/env node
// Parity of this Node harness (onnxruntime-node q8) with the browser reference (transformers.js WASM q8 running the
// HF-space pii.js decoder), using the golden fixture captured in Chromium by bench/infer (raw logits per window).
//   node bench/accuracy/parity.mjs        -> prints and merges { parityBrowser } into research/accuracy.json
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Tensor } from "@huggingface/transformers";
import { ROOT } from "./infer.mjs";
import { PIIDetector } from "./ref-decoder.mjs";

const g = JSON.parse(readFileSync(resolve(ROOT, "tests/unit/fixtures/decoder-golden.json"), "utf8"));
const det = await PIIDetector.load({ dtype: "q8" });
const L = det.labels.length;
let maxAbs = 0,
  sumAbs = 0,
  n = 0,
  agree = 0,
  tot = 0,
  tokSame = 0,
  docsSame = 0,
  refSpans = 0,
  nodeSpans = 0,
  matched = 0;
for (const d of g.docs) {
  const ids = det.tok.encode(d.text, { add_special_tokens: false });
  if (JSON.stringify(ids) === JSON.stringify(d.tokenIds)) tokSame++;
  let st = 0;
  for (const w of d.windows) {
    const ref = new Float32Array(Buffer.from(w.logitsF32Base64, "base64").buffer.slice(0));
    const seq = w.dims[1];
    const inp = [det.bos, ...d.tokenIds.slice(st, st + seq - 2), det.eos].map(BigInt);
    const out = await det.model({
      input_ids: new Tensor("int64", BigInt64Array.from(inp), [1, inp.length]),
      attention_mask: new Tensor("int64", new BigInt64Array(inp.length).fill(1n), [1, inp.length]),
    });
    const lg = out.logits.data;
    for (let j = 0; j < inp.length; j++) {
      let am = 0,
        bm = 0;
      for (let c = 0; c < L; c++) {
        const x = Math.abs(lg[j * L + c] - ref[j * L + c]);
        maxAbs = Math.max(maxAbs, x);
        sumAbs += x;
        n++;
        if (lg[j * L + c] > lg[j * L + am]) am = c;
        if (ref[j * L + c] > ref[j * L + bm]) bm = c;
      }
      tot++;
      if (am === bm) agree++;
    }
    st += seq - 2 - 128;
  }
  const sp = (await det.predict(d.text)).map((s) => [s.start, s.end, s.label].join());
  const ref = new Set(d.spans.map((s) => s.join()));
  refSpans += ref.size;
  nodeSpans += sp.length;
  matched += sp.filter((x) => ref.has(x)).length;
  if (sp.length === ref.size && sp.every((x) => ref.has(x))) docsSame++;
}
const res = {
  reference: g.reference,
  docs: g.docs.length,
  tokenizationIdentical: tokSame,
  logitMaxAbsDiff: +maxAbs.toFixed(3),
  logitMeanAbsDiff: +(sumAbs / n).toFixed(4),
  tokens: tot,
  tokenArgmaxAgreement: +(agree / tot).toFixed(4),
  docsWithIdenticalSpans: docsSame,
  refSpans,
  nodeSpans,
  exactSpanMatches: matched,
  spanF1: +((2 * matched) / (refSpans + nodeSpans)).toFixed(4),
};
console.log(res);
const OUT = resolve(ROOT, "research/accuracy.json");
if (existsSync(OUT)) {
  const j = JSON.parse(readFileSync(OUT, "utf8"));
  j.parityBrowser = res;
  writeFileSync(OUT, JSON.stringify(j, null, 1));
}
