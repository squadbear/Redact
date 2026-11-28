#!/usr/bin/env node
// Prints the markdown tables of research/inference.md from research/inference.json (single source of truth).
//   node bench/infer/report.mjs > /tmp/tables.md
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const R = JSON.parse(readFileSync(resolve(ROOT, "research/inference.json"), "utf8"));
const ONNX = resolve(ROOT, "models/bardsai/eu-pii-anonimization-multilang-v3/onnx");
const med = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const f = (x, d = 0) => (x === undefined || x === null || Number.isNaN(x) ? "–" : Number(x).toFixed(d));
const mb = (b) => (b === undefined || b === null ? "–" : (b / 2 ** 20).toFixed(0));
const pct = (x, d = 1) => (x === undefined || x === null ? "–" : (100 * x).toFixed(d) + "%");
const table = (head, rows) =>
  [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join(
    "\n",
  );
const size = (file) =>
  existsSync(resolve(ONNX, file)) ? (statSync(resolve(ONNX, file)).size / 1e6).toFixed(0) + " MB" : "–";
const FILES = {
  "wasm-q8": "model_quantized.onnx",
  "wasm-fp32": "model.onnx",
  "webgpu-fp32": "model.onnx",
  "webgpu-fp16": "model_fp16.onnx",
  "webgpu-q8": "model_quantized.onnx",
  "webgpu-q4": "model_q4.onnx",
  "webgpu-q4f16": "model_q4f16.onnx",
  "wasm-q4": "model_q4.onnx",
};
const out = [];

// 1. Variants
if (R.agreement?.configs) {
  const rows = [];
  for (const [k, v] of Object.entries(R.agreement.configs)) {
    const run = v.run ?? {};
    const q = R.quality?.[k];
    const vq = v.vs?.["wasm-q8"],
      vf = v.vs?.["wasm-fp32"];
    const longTps = run.longTiming ? run.longTiming.realTokens / (run.longTiming.modelMs / 1000) : undefined;
    rows.push([
      `\`${k}\``,
      size(FILES[k]),
      run.error
        ? `**fails**: ${run.error.match(/ERROR_MESSAGE: ([^\n]*?)(at |$)/)?.[1]?.slice(0, 90) ?? run.error.slice(0, 90)}`
        : f(longTps),
      vq ? f(vq.spansAll.spanF1, 3) : k === "wasm-q8" ? "1 (ref)" : "–",
      vf ? f(vf.spansAll.spanF1, 3) : k === "wasm-fp32" ? "1 (ref)" : "–",
      q?.vsFp32 ? f(q.vsFp32.mask.charMaskF1, 4) : "–",
      vf ? `${f(vf.logits.meanAbs, 3)} / ${f(vf.logits.maxAbs, 2)}` : "–",
      vf ? pct(vf.logits.tokenArgmaxAgree, 2) : "–",
      q ? `${f(q.short.charRecall, 3)} / ${q.short.leaks}` : "–",
      q ? `${f(q.long.charRecall, 3)} / ${q.long.leaks}` : "–",
    ]);
  }
  out.push("### Variants: speed and agreement (512/128 windows, batch 1, 36 snippets + 4 long docs)\n");
  out.push(
    table(
      [
        "config",
        "file",
        "tok/s (long docs, b1)",
        "span F1 vs wasm-q8",
        "span F1 vs wasm-fp32",
        "char-mask F1 vs fp32",
        "logit Δ vs fp32 mean / max",
        "token argmax = fp32",
        "gold recall / leaks (36 snippets, 238 items)",
        "gold recall / leaks (long, 816 items)",
      ],
      rows,
    ),
  );
  if (R.agreement.decoderParity) {
    const p = R.agreement.decoderParity;
    out.push(
      `\nDecoder parity (decoder.ts in the worker vs verbatim pii.js, same WASM q8 session type): ${p.identicalDocs}/${p.docs} documents identical, span F1 ${f(p.spanF1, 4)} (${p.refSpans} spans).`,
    );
  }
}

// 2. Batching
if (R.batching) {
  const bs = [1, 2, 4, 8, 16];
  const rows = [];
  for (const [k, v] of Object.entries(R.batching)) {
    if (!v.batches || !Object.keys(v.batches).length) continue;
    rows.push([
      `\`${k}\``,
      ...bs.map((b) =>
        v.batches[b]?.tokensPerSec ? `${f(v.batches[b].tokensPerSec)} (${f(v.batches[b].msPerWindow)} ms)` : "–",
      ),
      ...bs.map((b) => f(v.batches[b]?.firstCallMs)).slice(0, 1),
      f(v.batches[8]?.firstCallMs ?? v.batches[4]?.firstCallMs),
      f(v.wasmHeapMB),
      v.footprint ? `${mb(v.footprint.renderer)} / ${mb(v.footprint.gpu)}` : "–",
      v.mem ? `${mb(v.mem.peak.renderer)} / ${mb(v.mem.peak.gpu)}` : "–",
    ]);
  }
  out.push("\n### Throughput vs batch size (full 512-token windows; tok/s = model positions/s, median of 3 passes)\n");
  out.push(
    table(
      [
        "config",
        "b1",
        "b2",
        "b4",
        "b8",
        "b16",
        "1st call b1 ms",
        "1st call b8 ms",
        "WASM heap MB",
        "footprint MB renderer / GPU",
        "peak RSS MB renderer / GPU",
      ],
      rows,
    ),
  );
  const prow = [];
  for (const [k, v] of Object.entries(R.batching)) {
    const p = v.padding;
    if (!p) continue;
    prow.push([
      `\`${k}\``,
      `${f(p.b8_vs_b1.logits.maxAbs, 5)} / ${f(p.b8_vs_b1.logits.meanAbs, 5)}`,
      `${f(p.b8_vs_b1.spans.spanF1, 4)} (${p.b8_vs_b1.spans.identicalDocs}/${p.b8_vs_b1.spans.docs})`,
      `${f(p.b8pad512_vs_b1.logits.maxAbs, 5)} / ${f(p.b8pad512_vs_b1.logits.meanAbs, 5)}`,
      `${f(p.b8pad512_vs_b1.spans.spanF1, 4)} (${p.b8pad512_vs_b1.spans.identicalDocs}/${p.b8pad512_vs_b1.spans.docs})`,
    ]);
  }
  out.push(
    "\n### Padding: batched + right-padded (attention_mask = 0) vs unpadded batch 1 (36 snippets of 60–400 tokens)\n",
  );
  out.push(
    table(
      [
        "config",
        "b8 pad-to-longest: logit Δ max / mean",
        "spans F1 (identical docs)",
        "b8 pad-to-512: logit Δ max / mean",
        "spans F1 (identical docs)",
      ],
      prow,
    ),
  );
}

// 3. Threads
if (R.threads) {
  const rows = [];
  for (const [k, v] of Object.entries(R.threads["wasm-q8"] ?? {}))
    rows.push([
      k,
      f(v.tokensPerSec),
      f(v.msPerWindow),
      f(v.wasmHeapMB),
      v.footprint ? mb(v.footprint.renderer) : "–",
      v.mem ? mb(v.mem.peak.total) : "–",
    ]);
  out.push("\n### WASM q8 thread scaling (batch 1, 512 windows)\n");
  out.push(
    table(["threads", "tok/s", "ms/window", "WASM heap MB", "renderer footprint MB", "peak RSS MB (all procs)"], rows),
  );
  const prow = [];
  for (const [k, v] of Object.entries(R.threads.parallel ?? {}))
    prow.push([
      k,
      f(v.tokensPerSec),
      f(med(v.wallMs)),
      f(v.wasmHeapMB),
      v.footprint ? mb(v.footprint.renderer) : "–",
      v.mem ? mb(v.mem.peak.total) : "–",
    ]);
  if (prow.length) {
    out.push("\n### Parallel WASM workers (each worker: own model + ORT thread pool, 8 windows each per rep)\n");
    out.push(
      table(
        [
          "workers x threads",
          "aggregate tok/s",
          "wall ms (median)",
          "WASM heap MB (sum)",
          "renderer footprint MB",
          "peak RSS MB (all procs)",
        ],
        prow,
      ),
    );
  }
  const drow = [];
  for (const [k, v] of Object.entries(R.threads.dtypes ?? {}))
    drow.push([
      `\`${k}\``,
      f(v.tokensPerSec),
      f(v.msPerWindow),
      f(v.wasmHeapMB),
      v.footprint ? mb(v.footprint.renderer) : "–",
    ]);
  if (drow.length) {
    out.push("\n### Other WASM dtypes (8 threads, batch 1)\n");
    out.push(table(["config", "tok/s", "ms/window", "WASM heap MB", "renderer footprint MB"], drow));
  }
}

// 4. Windows
if (R.windows) {
  const rows = [];
  for (const [k, v] of Object.entries(R.windows)) {
    for (const [w, x] of Object.entries(v)) {
      if (x.error) {
        rows.push([`\`${k}\``, w, `error: ${x.error.slice(0, 80)}`, "", "", "", "", ""]);
        continue;
      }
      rows.push([
        `\`${k}\``,
        w,
        String(x.windows),
        f(x.tokensPerSec),
        `b${x.speedBatch}`,
        f(x.firstCallMs),
        x.vs512SameBackend
          ? `${f(x.vs512SameBackend.spanF1, 4)} (${x.vs512SameBackend.identicalDocs}/${x.vs512SameBackend.docs})`
          : "–",
        x.vsReference ? f(x.vsReference.spanF1, 4) : "–",
        x.mem ? mb(x.mem.peak.renderer) : "–",
      ]);
    }
  }
  out.push("\n### Window size (4 long documents, 71k chars; agreement run at batch 1)\n");
  out.push(
    table(
      [
        "config",
        "window/overlap",
        "windows",
        "tok/s",
        "speed batch",
        "1st call ms",
        "span F1 vs same backend 512/128",
        "span F1 vs wasm-q8 512/128",
        "peak renderer RSS MB",
      ],
      rows,
    ),
  );
  const q = R.quality ?? {};
  const qrows = Object.entries(q)
    .filter(([k]) => k.startsWith("win-"))
    .map(([k, v]) => [
      k.replace("win-", ""),
      f(v.long.charRecall, 4),
      String(v.long.leaks),
      v.vsFp32 ? f(v.vsFp32.mask.charMaskF1, 4) : "–",
    ]);
  if (qrows.length) {
    out.push("\nGold recall on the long documents per window size:\n");
    out.push(
      table(["config-window-overlap", "gold char recall", "leaks (of 816)", "char-mask F1 vs wasm-fp32 512"], qrows),
    );
  }
}

// 5. Static shapes
if (R.static) {
  const rows = [];
  for (const [k, v] of Object.entries(R.static))
    for (const [vk, x] of Object.entries(v))
      rows.push([
        `\`${k}\``,
        vk,
        x.error ? `error: ${x.error.slice(0, 120)}` : f(x.tokensPerSec),
        f(x.msPerWindow),
        f(x.firstCallMs),
        f(x.loadMs),
        x.logitsVsB1 ? f(x.logitsVsB1.maxAbs, 3) : "–",
        x.spansVsSameBackendB1 ? f(x.spansVsSameBackendB1.spanF1, 4) : "–",
      ]);
  out.push("\n### WebGPU static shapes / GPU IO / graph capture (batch 8 x 512)\n");
  out.push(
    table(
      ["config", "variant", "tok/s", "ms/window", "1st call ms", "load ms", "logit Δ max vs b1", "span F1 vs b1"],
      rows,
    ),
  );
}

// 6. External data
if (R.extdata) {
  const rows = Object.entries(R.extdata).map(([k, x]) => [
    `\`${k}\``,
    x.error ? "error" : f(x.loadMs),
    f(x.afterLoad?.wasmHeapMB),
    x.afterLoad ? `${f(x.afterLoad.footprintMB.renderer)} / ${f(x.afterLoad.footprintMB.gpu)}` : "–",
    x.afterRun ? `${f(x.afterRun.footprintMB.renderer)} / ${f(x.afterRun.footprintMB.gpu)}` : "–",
    x.peakDuringLoad ? f(x.peakDuringLoad.renderer) : "–",
    x.logitsVsSingleFile ? f(x.logitsVsSingleFile.maxAbs, 6) : "–",
    f(x.tokensPerSec),
  ]);
  out.push("\n### Single-file vs external-data ONNX (same weights)\n");
  out.push(
    table(
      [
        "config",
        "load ms",
        "WASM heap MB",
        "footprint MB after load (renderer / GPU)",
        "after inference",
        "peak renderer RSS during load MB",
        "logit Δ vs single file",
        "tok/s",
      ],
      rows,
    ),
  );
}

// 7. Startup
if (R.startup) {
  const runs = R.startup.runs ?? [];
  const rows = [];
  const keys = [...new Set(runs.flatMap((r) => Object.keys(r).filter((k) => r[k]?.modelMs !== undefined)))];
  for (const cache of [true, false])
    for (const phase of ["cold", "warm"])
      for (const k of keys) {
        const rs = runs.filter((r) => r.phase === phase && r.browserCache === cache && r[k]);
        if (!rs.length) continue;
        const m = (sel) => f(med(rs.map((r) => sel(r[k])).filter((x) => x !== undefined && x !== null)));
        rows.push([
          cache ? "Cache API on" : "Cache API off",
          phase,
          `\`${k}\``,
          m((x) => x.workerStartMs),
          m((x) => x.tokenizerMs),
          m((x) => x.modelMs),
          m((x) => x.fetchMs),
          m((x) => x.firstCallMs),
          m((x) => x.steadyCallMs),
          m((x) => x.readyMs),
          String(rs.length),
        ]);
      }
  out.push("\n### Startup (medians; worker spawn -> tokenizer -> model -> first inference)\n");
  out.push(
    table(
      [
        "cache",
        "visit",
        "config",
        "worker start ms",
        "tokenizer ms",
        "model load ms",
        "model fetch ms",
        "1st inference ms",
        "2nd inference ms",
        "ready (spawn->1st result) ms",
        "reps",
      ],
      rows,
    ),
  );
  const wc = runs.filter((r) => r.wasmCompile).map((r) => r.wasmCompile);
  if (wc.length)
    out.push(
      `\nORT WASM binary (${(wc[0].bytes / 1e6).toFixed(1)} MB asyncify build): fetch median ${f(med(wc.map((x) => x.fetchMs)))} ms, WebAssembly.compile median ${f(med(wc.map((x) => x.compileMs)))} ms (${wc.length} runs).`,
    );
  const cached = runs.find((r) => r.phase === "warm" && r.browserCache)?.cache;
  if (cached)
    out.push(
      `\nCache Storage after a visit: ${cached.map((c) => `${c.url} (${(c.bytes / 1e6).toFixed(1)} MB)`).join(", ")}.`,
    );
  const t = R.startup.tokenizer;
  if (t) {
    const tb = t.tokenize1M;
    out.push(
      `\nTokenizer: one Polish legal page = ${t.page.chars} chars -> ${t.page.tokens} tokens (${f(t.page.charsPerToken, 2)} chars/token). 1M chars: encode median ${f(med(tb.map((x) => x.encodeMs)))} ms (${f(1e6 / (med(tb.map((x) => x.encodeMs)) / 1000) / 1e6, 2)} M chars/s), id->token ${f(med(tb.map((x) => x.mapMs)))} ms, tokenOffsets ${f(med(tb.map((x) => x.offsetsMs)))} ms, ${tb[0].tokens} tokens.`,
    );
  }
}

// 8. Memory
if (R.memory) {
  const rows = [];
  for (const [k, v] of Object.entries(R.memory)) {
    const s = v.stability;
    if (s) {
      const first = s.ticks?.[0],
        last = s.ticks?.at(-1);
      rows.push([
        `\`${k}\``,
        f(s.callMsMedian),
        `${f(first?.footprintMB?.renderer)} -> ${f(last?.footprintMB?.renderer)}`,
        `${f(first?.footprintMB?.gpu)} -> ${f(last?.footprintMB?.gpu)}`,
        `${f(first?.wasmHeapMB)} -> ${f(last?.wasmHeapMB)}`,
        s.measureUserAgentSpecificMemory
          ? `${f(s.measureUserAgentSpecificMemory.totalMB)} (${f(s.measureUserAgentSpecificMemory.tookMs / 1000)} s)`
          : "–",
        s.peakRssMB ? `${f(s.peakRssMB.renderer)} / ${f(s.peakRssMB.gpu)}` : "–",
      ]);
    }
  }
  if (rows.length) {
    out.push("\n### Memory stability: 200 consecutive windows (batch 1), sampled every 20 windows\n");
    out.push(
      table(
        [
          "config",
          "ms/call median",
          "renderer footprint MB (20 -> 200)",
          "GPU footprint MB",
          "WASM heap MB",
          "measureUserAgentSpecificMemory MB (call time)",
          "peak RSS MB renderer / GPU",
        ],
        rows,
      ),
    );
  }
  const lrows = [];
  for (const [k, v] of Object.entries(R.memory)) {
    const l = v.longText300k;
    if (!l) continue;
    lrows.push([
      `\`${k}\``,
      l.error ? `**error**: ${l.error.slice(0, 120)}` : "ok",
      f(l.tokens),
      f(l.windows),
      f(l.timing?.encodeMs),
      f(l.timing?.offsetsMs),
      f(l.timing?.modelMs),
      f(l.timing?.finalizeMs),
      f(l.spans),
      l.footprintMB ? `${f(l.footprintMB.renderer)} / ${f(l.footprintMB.gpu)}` : "–",
      l.peakRssMB ? `${f(l.peakRssMB.renderer)} / ${f(l.peakRssMB.gpu)}` : "–",
    ]);
  }
  if (lrows.length) {
    out.push("\n### 300,000-char document through the full pipeline in the worker\n");
    out.push(
      table(
        [
          "config",
          "result",
          "tokens",
          "windows",
          "tokenize ms",
          "offsets ms",
          "model ms",
          "finalize ms",
          "spans",
          "footprint MB renderer / GPU",
          "peak RSS MB renderer / GPU",
        ],
        lrows,
      ),
    );
  }
}

if (R._load) {
  const rows = Object.entries(R._load).map(([k, v]) => [
    k,
    v
      .filter((x) => x.label !== "end")
      .map((x) => x.foreignCpu ?? `la ${x.loadavg[0]}`)
      .join(", "),
    String(Math.round(v.reduce((a, x) => a + (x.waitedMs ?? 0), 0) / 1000)),
  ]);
  out.push(
    "\n### Machine load before each browser session (foreign %CPU = other processes, 100 = 1 core; older runs: 1-min load avg)\n",
  );
  out.push(table(["phase", "foreign CPU % (per session)", "waited s"], rows));
}
console.log(out.join("\n"));
