#!/usr/bin/env node
// Detection-quality benchmark: model (bardsai v3, q8, onnxruntime-node) vs rules vs merged vs propagation, on the
// synthetic corpus (tests/corpus/out). Writes research/accuracy.json; tables for research/accuracy.md are written to
// <cache>/../tables.md.
//
//   node bench/accuracy/run.mjs                 # inference (only documents missing from the cache) + evaluation + parity
//   node bench/accuracy/run.mjs --eval          # evaluation only (cached spans; ~5 s, no model)
//   node bench/accuracy/run.mjs --throughput    # also the Node throughput side benchmark (median of 3)
//   node bench/accuracy/run.mjs --force         # re-run inference for every document
//
// Every model run goes through scripts/with-lock.mjs (benchmarks of other agents run on the same machine).
// Cache: $ACC_CACHE or <scratchpad>/accuracy/cache (spans per document per source/mode).
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const args = new Set(process.argv.slice(2));
const sh = (cmd, a, locked = false) => {
  const argv = locked ? ["scripts/with-lock.mjs", cmd, ...a] : a;
  const bin = locked ? "node" : cmd;
  console.log(`\n$ ${bin} ${argv.join(" ")}`);
  const r = spawnSync(bin, argv, { cwd: ROOT, stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`failed (${r.status})`);
    process.exit(r.status ?? 1);
  }
};
const force = args.has("--force") ? ["--force"] : [];

if (!args.has("--eval")) {
  sh("node", ["bench/accuracy/infer.mjs", "--source=gt", "--mode=page", ...force], true);
  sh("node", ["bench/accuracy/infer.mjs", "--source=ext", "--mode=page", ...force], true);
  // whole-document decoding for the per-page vs whole-document comparison (documents up to 25 pages)
  sh(
    "node",
    ["bench/accuracy/infer.mjs", "--source=gt", "--mode=doc", "--docs=^(?!scale-(050|100|200|500)p)", ...force],
    true,
  );
}
sh("node", ["bench/accuracy/evaluate.mjs"]);
if (!args.has("--eval")) sh("node", ["bench/accuracy/parity.mjs"], true);
if (args.has("--throughput")) sh("node", ["bench/accuracy/throughput.mjs", "--reps=3"], true);
