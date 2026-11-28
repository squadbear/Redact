#!/usr/bin/env node
// Side benchmark: onnxruntime-node (CPU) q8 throughput of the reference decoder + rule-layer speed.
//
//   node scripts/with-lock.mjs node bench/accuracy/throughput.mjs [--reps=3] [--doc=scale-010p-pdf]
//
// For each configuration the same document is decoded `reps` times (after one warm-up pass) and the median is
// reported: content tokens/s (tokens of the text), model positions/s (incl. <bos>/<eos> and the 128-token window
// overlap), ms per 512-token window. Configurations: per-page vs whole-document decoding, and intra-op thread counts.
// Also times detectRules + findNonPersonalRanges + mergeSpans on the 500-page document (1.38M chars).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { detectRules, findNonPersonalRanges, mergeSpans } from "../../src/core/detect/rules.ts";
import { CORPUS, ROOT } from "./infer.mjs";
import { PIIDetector } from "./ref-decoder.mjs";

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? true];
  }),
);
const REPS = Number(args.reps ?? 3);
const DOC = args.doc ?? "scale-010p-pdf";
const OUT = resolve(ROOT, "research/accuracy.json");
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const gtOf = (id) => JSON.parse(readFileSync(join(CORPUS, "gt", `${id}.json`), "utf8"));

const pages = gtOf(DOC).plainText.split("\f");
const whole = pages.join("\n");
const res = { doc: DOC, pages: pages.length, chars: whole.length, reps: REPS, configs: {} };

async function bench(name, loadOpts, mode) {
  const t0 = performance.now();
  const det = await PIIDetector.load(loadOpts);
  const loadMs = performance.now() - t0;
  const runOnce = async () => {
    const before = { ...det.stats };
    const w0 = performance.now();
    if (mode === "page") for (const p of pages) await det.predict(p);
    else await det.predict(whole);
    const wall = performance.now() - w0;
    const d = Object.fromEntries(Object.keys(det.stats).map((k) => [k, det.stats[k] - before[k]]));
    return { wall, ...d };
  };
  await runOnce(); // warm-up
  const runs = [];
  for (let i = 0; i < REPS; i++) runs.push(await runOnce());
  const r = runs[0];
  const wall = median(runs.map((x) => x.wall));
  const model = median(runs.map((x) => x.modelMs));
  const out = {
    loadMs: Math.round(loadMs),
    mode,
    windows: r.calls,
    contentTokens: r.contentTokens,
    positions: r.positions,
    wallMsMedian: Math.round(wall),
    wallMsAll: runs.map((x) => Math.round(x.wall)),
    tokensPerSec: Math.round(r.contentTokens / (wall / 1000)),
    positionsPerSec: Math.round(r.positions / (model / 1000)),
    msPerWindow: Math.round(model / r.calls),
    charsPerSec: Math.round(whole.length / (wall / 1000)),
    rssMB: Math.round(process.memoryUsage().rss / 1048576),
  };
  res.configs[name] = out;
  console.log(name.padEnd(22), JSON.stringify(out));
  await det.model.dispose?.();
}

await bench("q8-page-default", { dtype: "q8" }, "page");
await bench("q8-doc-default", { dtype: "q8" }, "doc");
await bench("q8-page-4threads", { dtype: "q8", session_options: { intraOpNumThreads: 4 } }, "page");
await bench("q8-page-8threads", { dtype: "q8", session_options: { intraOpNumThreads: 8 } }, "page");

// rule layer on the largest document
const big = gtOf("scale-500p-pdf").plainText;
const times = [];
let nRules = 0;
for (let i = 0; i < REPS + 1; i++) {
  const t0 = performance.now();
  const rules = detectRules(big);
  const ranges = findNonPersonalRanges(big);
  const merged = mergeSpans([], rules, { suppress: ranges });
  if (i > 0) times.push(performance.now() - t0);
  nRules = merged.length;
}
res.rules500p = {
  chars: big.length,
  msMedian: Math.round(median(times)),
  msAll: times.map(Math.round),
  spans: nRules,
  charsPerSec: Math.round(big.length / (median(times) / 1000)),
};
console.log("rules on scale-500p-pdf", JSON.stringify(res.rules500p));

if (existsSync(OUT)) {
  const j = JSON.parse(readFileSync(OUT, "utf8"));
  j.throughputNode = {
    measuredAt: new Date().toISOString(),
    runtime: "onnxruntime-node (transformers.js 4.3.2), CPU, Apple M1 Max",
    ...res,
  };
  writeFileSync(OUT, JSON.stringify(j, null, 1));
  console.log("merged into", OUT);
}
