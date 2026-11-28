#!/usr/bin/env node
// Inference benchmark harness for bardsai/eu-pii-anonimization-multilang-v3 in headless Chromium (Web Worker,
// transformers.js 4.3.2, ORT-web 1.31 dev). Results are merged into research/inference.json.
//
//   node bench/infer/run.mjs                     # every phase, each one in its own `scripts/with-lock.mjs` run
//   node bench/infer/run.mjs --list              # print the plan
//   node scripts/with-lock.mjs node bench/infer/run.mjs --phase=batching --configs=webgpu-fp16
//
// Env: INFER_PORT (5301), INFER_TMP (scratch dir for profiles / captured logits).
// Model variants model_fp16 / model_q4 / model_q4f16 are produced by bench/infer/tools/*.py (see research/inference.md).
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { AGREEMENT_TEXTS, POLISH_PAGE } from "./corpus.mjs";
import {
  launch,
  loadResults,
  MB,
  median,
  ProcSampler,
  ROOT,
  readJson,
  saveResult,
  startVite,
  TMP,
  writeJson,
} from "./lib.mjs";

export const CONFIGS = {
  "wasm-q8": { device: "wasm", dtype: "q8", threads: 8 },
  "wasm-fp32": { device: "wasm", dtype: "fp32", threads: 8 },
  "wasm-q4": { device: "wasm", dtype: "q4", threads: 8 },
  "webgpu-fp32": { device: "webgpu", dtype: "fp32", threads: 4 },
  "webgpu-fp16": { device: "webgpu", dtype: "fp16", threads: 4 },
  "webgpu-q8": { device: "webgpu", dtype: "q8", threads: 4 },
  "webgpu-q4": { device: "webgpu", dtype: "q4", threads: 4 },
  "webgpu-q4f16": { device: "webgpu", dtype: "q4f16", threads: 4 },
  // Same weights, saved with external data (tools/to_external_data.py): onnx/model_ext_<suffix>.onnx + .onnx_data
  "webgpu-fp16-ext": {
    device: "webgpu",
    dtype: "fp16",
    threads: 4,
    model_file_name: "model_ext",
    use_external_data_format: true,
  },
  "wasm-q8-ext": {
    device: "wasm",
    dtype: "q8",
    threads: 8,
    model_file_name: "model_ext",
    use_external_data_format: true,
  },
};

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? true];
  }),
);
const listArg = (v, dflt) => (typeof v === "string" ? v.split(",") : dflt);
const log = (...a) => console.log(`[infer ${new Date().toISOString().slice(11, 19)}]`, ...a);
const r1 = (x) => (x === undefined || x === null ? x : Math.round(x * 10) / 10);

// ---------------------------------------------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------------------------------------------

/**
 * Other agents share this machine; the lock only serializes benchmarks. Before each browser session wait (max 2 min)
 * until the CPU used by processes outside this run's process tree ("foreign" %CPU from ps, 100 = one core) is below
 * FOREIGN_MAX, and record it, so contaminated numbers can be spotted. (The load average is useless here: our own
 * previous session keeps it high for minutes.)
 */
const FOREIGN_MAX = Number(process.env.INFER_FOREIGN_CPU_MAX ?? 300);
const loadLog = [];
function foreignCpu() {
  const txt = execFileSync("ps", ["-axo", "pid=,ppid=,pcpu=,comm="], { encoding: "utf8", maxBuffer: 64 << 20 });
  const procs = txt
    .split("\n")
    .map((l) => /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/.exec(l))
    .filter(Boolean)
    .map((m) => ({ pid: +m[1], ppid: +m[2], cpu: +m[3], comm: m[4] }));
  const mine = new Set([process.pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of procs)
      if (!mine.has(p.pid) && mine.has(p.ppid)) {
        mine.add(p.pid);
        grew = true;
      }
  }
  let total = 0;
  const top = [];
  for (const p of procs)
    if (!mine.has(p.pid) && p.pid !== process.ppid) {
      total += p.cpu;
      if (p.cpu > 30) top.push(`${p.comm.split("/").pop().slice(0, 40)}:${Math.round(p.cpu)}`);
    }
  return { total: Math.round(total), top: top.slice(0, 6) };
}
async function quiet(label) {
  const { loadavg } = await import("node:os");
  const t0 = Date.now();
  let fc = foreignCpu();
  while (fc.total > FOREIGN_MAX && Date.now() - t0 < 120000) {
    await new Promise((r) => setTimeout(r, 5000));
    fc = foreignCpu();
  }
  const l = loadavg().map((x) => Math.round(x * 100) / 100);
  loadLog.push({
    label,
    at: new Date().toISOString(),
    waitedMs: Date.now() - t0,
    foreignCpu: fc.total,
    foreignTop: fc.top,
    loadavg: l,
  });
  if (fc.total > FOREIGN_MAX)
    log(`WARNING: foreign CPU ${fc.total}% > ${FOREIGN_MAX}% before ${label}: ${fc.top.join(", ")}`);
  return fc;
}

async function withBrowser(profile, fn, { fresh = true } = {}) {
  await quiet(profile);
  const dir = resolve(TMP, `profile-${profile}`);
  if (fresh) rmSync(dir, { recursive: true, force: true });
  const B = await launch(dir);
  const S = new ProcSampler(dir, 500).start();
  try {
    return await fn(B, S);
  } finally {
    S.stop();
    if (B.consoleLines.some((l) => /error/i.test(l)))
      log(
        "console:",
        B.consoleLines
          .filter((l) => /error|warn/i.test(l))
          .slice(0, 8)
          .join("\n"),
      );
    await B.close();
  }
}

async function loadConfig(B, w, name, { threads, session_options, browserCache = false, kind } = {}) {
  const c = CONFIGS[name];
  await B.spawn(w, kind);
  const init = await B.call(w, "init", { threads: threads ?? c.threads, browserCache });
  const tok = await B.call(w, "loadTokenizer");
  const load = await B.call(w, "loadModel", {
    device: c.device,
    dtype: c.dtype,
    session_options,
    model_file_name: c.model_file_name,
    use_external_data_format: c.use_external_data_format,
  });
  return { init, tok, load };
}

const tps = (t) => t.tokensPerPass / (median(t.passes.map((p) => p.ms)) / 1000);
const storeFile = (name) => resolve(TMP, `logits-${name}.json`);
const spansFile = (name) => resolve(TMP, `spans-${name}.json`);
const subset = (spans, long) => spans.filter((d) => d.id.startsWith("long-") === long);

// ---------------------------------------------------------------------------------------------------------------
// phases
// ---------------------------------------------------------------------------------------------------------------

/**
 * Agreement of every variant vs the reference (WASM q8, 512/128, batch 1) and vs WASM fp32 (the unquantized model):
 * span-level exact match and logit differences, on 36 snippets + 4 long multi-window documents. With wasm-q8 in
 * --configs, also checks decoder.ts against the verbatim pii.js decoder (must be identical).
 */
async function agreement() {
  const names = listArg(args.configs, Object.keys(CONFIGS));
  await withBrowser("agreement", async (B, S) => {
    if (names.includes("wasm-q8")) {
      log("pii.js reference decoder (wasm q8)");
      await B.spawn("ref", "ref");
      await B.call("ref", "load", { threads: 8 });
      const ref = await B.call("ref", "predict", { name: "all" });
      await B.kill("ref");
      writeJson(
        spansFile("piijs"),
        ref.map((r) => ({ id: r.id, spans: r.spans })),
      );
    }
    for (const name of names) {
      log("agreement", name);
      const seg = S.segment();
      const res = {};
      try {
        const info = await loadConfig(B, "w", name);
        res.loadMs = r1(info.load.ms);
        const enc = await B.call("w", "encodeCorpus", { name: "all" });
        saveResult(["corpus"], {
          docs: enc.docs,
          totalTokens: enc.docs.reduce((a, d) => a + d.tokens, 0),
          totalChars: enc.docs.reduce((a, d) => a + d.chars, 0),
        });
        const a = await B.call("w", "runCorpus", { name: "agreement", capture: true }, { storeAs: `${name}:a` });
        res.msPerWindowShort = r1(a.timing.modelMs / a.timing.windows);
        let spans = a.spans;
        const projected = (a.timing.modelMs / a.timing.realTokens) * 20000;
        if (projected < 150000) {
          const l = await B.call("w", "runCorpus", { name: "long", capture: true }, { storeAs: `${name}:l` });
          spans = spans.concat(l.spans);
          res.longTiming = l.timing;
        } else res.longSkipped = `projected ${Math.round(projected / 1000)} s`;
        res.shortTiming = a.timing;
        writeJson(spansFile(name), spans);
        // merge the two stores and persist
        const sa = await B.exportStore(`${name}:a`);
        const sl = res.longTiming ? await B.exportStore(`${name}:l`) : {};
        writeJson(storeFile(name), { ...sa, ...sl });
        res.footprint = S.footprint();
      } catch (e) {
        res.error = String(e.message ?? e).slice(0, 2000);
        log("  error:", res.error.slice(0, 300));
      }
      res.mem = seg.end();
      await B.kill("w");
      await B.clearStore(null);
      saveResult(["agreement", "configs", name, "run"], res);
    }
    // comparisons (load persisted stores)
    const refs = ["wasm-q8", "wasm-fp32"];
    for (const r of refs) {
      const st = readJson(storeFile(r));
      if (st) await B.importStore(r, st);
    }
    const piijs = readJson(spansFile("piijs"));
    const q8spans = readJson(spansFile("wasm-q8"));
    if (piijs && q8spans && names.includes("wasm-q8")) {
      const parity = await B.compareSpans(piijs, q8spans);
      saveResult(["agreement", "decoderParity"], {
        ...parity,
        note: "decoder.ts (worker, cross-doc queue) vs verbatim pii.js on the same backend (wasm q8, 512/128)",
      });
      log("decoder parity:", parity.identicalDocs, "/", parity.docs, "docs identical, spanF1", parity.spanF1);
    }
    for (const name of names) {
      const spans = readJson(spansFile(name));
      const st = readJson(storeFile(name));
      if (!spans || !st) continue;
      await B.importStore(name, st);
      const cmp = {};
      for (const r of refs) {
        const rs = readJson(spansFile(r));
        if (!rs || r === name) continue;
        cmp[r] = {
          logits: await B.compareLogits(r, name),
          spansShort: await B.compareSpans(subset(rs, false), subset(spans, false)),
          spansLong: await B.compareSpans(subset(rs, true), subset(spans, true)),
          spansAll: await B.compareSpans(rs, spans),
        };
      }
      saveResult(["agreement", "configs", name, "vs"], cmp);
      if (name !== "wasm-q8" && name !== "wasm-fp32") await B.clearStore(name);
      log(
        name,
        JSON.stringify(
          Object.fromEntries(
            Object.entries(cmp).map(([k, v]) => [
              k,
              {
                f1: v.spansAll.spanF1.toFixed(4),
                maxAbs: v.logits.maxAbs.toFixed(3),
                meanAbs: v.logits.meanAbs.toFixed(4),
              },
            ]),
          ),
        ),
      );
    }
  });
}

/** Throughput vs batch size + padded-vs-unpadded correctness. */
async function batching() {
  const names = listArg(args.configs, ["webgpu-fp16"]);
  const batches = args.batches === "none" ? [] : listArg(args.batches, ["1", "2", "4", "8", "16"]).map(Number);
  for (const name of names) {
    await withBrowser(`batch-${name}`, async (B, S) => {
      const isGpu = CONFIGS[name].device === "webgpu";
      const res = { batches: {} };
      const segAll = S.segment();
      const info = await loadConfig(B, "w", name);
      res.loadMs = r1(info.load.ms);
      // padded vs unpadded: the 36 short texts (lengths 60-400 tokens) batched 8 at a time
      const b1 = await B.call("w", "runCorpus", { name: "agreement", batch: 1, capture: true }, { storeAs: "b1" });
      const b8 = await B.call("w", "runCorpus", { name: "agreement", batch: 8, capture: true }, { storeAs: "b8" });
      const b8p = await B.call(
        "w",
        "runCorpus",
        { name: "agreement", batch: 8, padTo: 512, capture: true },
        { storeAs: "b8p" },
      );
      res.padding = {
        b8_vs_b1: { logits: await B.compareLogits("b1", "b8"), spans: await B.compareSpans(b1.spans, b8.spans) },
        b8pad512_vs_b1: {
          logits: await B.compareLogits("b1", "b8p"),
          spans: await B.compareSpans(b1.spans, b8p.spans),
        },
        timing: { b1: b1.timing, b8: b8.timing, b8pad512: b8p.timing },
      };
      await B.clearStore(null);
      log(
        name,
        "padding",
        JSON.stringify({ b8: res.padding.b8_vs_b1.logits.maxAbs, b8p: res.padding.b8pad512_vs_b1.logits.maxAbs }),
      );
      const nWindows = Number(args.nwindows ?? (isGpu ? 48 : 16));
      for (const b of batches) {
        const seg = S.segment();
        try {
          const t = await B.call("w", "throughput", { batch: b, nWindows: Math.max(nWindows, b), reps: 3 });
          const h = await B.call("w", "heap");
          res.batches[b] = {
            tokensPerSec: r1(tps(t)),
            msPerWindow: r1(median(t.passes.map((p) => p.ms)) / t.nWindows),
            firstCallMs: r1(t.firstCallMs),
            passesMs: t.passes.map((p) => r1(p.ms)),
            nWindows: t.nWindows,
            wasmHeapMB: MB(h.wasmHeapBytes),
            mem: seg.end(),
          };
          log(name, `b${b}`, res.batches[b].tokensPerSec, "tok/s", res.batches[b].msPerWindow, "ms/window");
        } catch (e) {
          seg.end();
          res.batches[b] = { error: String(e.message ?? e).slice(0, 1000) };
          log(name, `b${b} error`, res.batches[b].error.slice(0, 200));
        }
      }
      res.footprint = S.footprint();
      res.wasmHeapMB = MB((await B.call("w", "heap")).wasmHeapBytes);
      res.mem = segAll.end();
      await B.kill("w");
      saveResult(["batching", name], res);
    });
  }
}

/** WASM thread scaling, 2 workers in parallel, WASM dtype comparison. */
async function threads() {
  const part = args.part ?? "scaling";
  if (part === "scaling") {
    const list = listArg(args.threads, ["1", "2", "4", "8", "10"]).map(Number);
    for (const th of list) {
      await withBrowser(`threads-${th}`, async (B, S) => {
        const seg = S.segment();
        const info = await loadConfig(B, "w", "wasm-q8", { threads: th });
        const n = th === 1 ? 2 : th === 2 ? 3 : th === 4 ? 6 : 8;
        const t = await B.call("w", "throughput", { batch: 1, nWindows: n, reps: 3 });
        const h = await B.call("w", "heap");
        const res = {
          threads: info.init.threads,
          loadMs: r1(info.load.ms),
          tokensPerSec: r1(tps(t)),
          msPerWindow: r1(median(t.passes.map((p) => p.ms)) / t.nWindows),
          passesMs: t.passes.map((p) => r1(p.ms)),
          nWindows: n,
          wasmHeapMB: MB(h.wasmHeapBytes),
          footprint: S.footprint(),
          mem: seg.end(),
        };
        log("wasm-q8 threads", th, res.tokensPerSec, "tok/s");
        await B.kill("w");
        saveResult(["threads", "wasm-q8", String(th)], res);
      });
    }
  } else if (part === "parallel") {
    // Interleaved: rep-major order so background drift affects every layout equally; fresh browser per sample.
    const layouts = [
      [1, 8],
      [2, 4],
      [2, 5],
    ];
    const samples = Object.fromEntries(layouts.map(([nw, th]) => [`${nw}x${th}`, []]));
    const n = 8;
    for (let rep = 0; rep < 3; rep++) {
      for (const [nw, th] of layouts) {
        await withBrowser(`par-${nw}x${th}`, async (B, S) => {
          const seg = S.segment();
          const ws = Array.from({ length: nw }, (_, i) => `w${i}`);
          for (const w of ws) await loadConfig(B, w, "wasm-q8", { threads: th });
          // warm every worker once (first-call cost), then time all workers running concurrently
          await Promise.all(ws.map((w) => B.call(w, "throughput", { batch: 1, nWindows: 1, reps: 0 })));
          const t0 = performance.now();
          const res = await Promise.all(
            ws.map((w) => B.call(w, "throughput", { batch: 1, nWindows: n, reps: 1, skipWarmup: true })),
          );
          const wall = performance.now() - t0;
          let heap = 0;
          for (const w of ws) heap += (await B.call(w, "heap")).wasmHeapBytes;
          const fp = S.footprint();
          samples[`${nw}x${th}`].push({
            wallMs: r1(wall),
            tokensPerSec: r1((nw * n * 512) / (wall / 1000)),
            perWorkerPassMs: res.map((x) => r1(x.passes[0].ms)),
            wasmHeapMB: MB(heap),
            footprintMB: { renderer: MB(fp.renderer), gpu: MB(fp.gpu) },
            peakRssMB: MB(seg.end().peak.total),
            foreignCpu: loadLog.at(-1)?.foreignCpu,
          });
          log(`parallel ${nw}x${th} rep ${rep}`, JSON.stringify(samples[`${nw}x${th}`].at(-1)));
          for (const w of ws) await B.kill(w);
        });
      }
    }
    for (const [k, v] of Object.entries(samples)) {
      const [nw, th] = k.split("x").map(Number);
      saveResult(["threads", "parallel", k], {
        workers: nw,
        threadsEach: th,
        tokensPerSec: r1(median(v.map((x) => x.tokensPerSec))),
        wallMs: v.map((x) => x.wallMs),
        wasmHeapMB: v[0].wasmHeapMB,
        footprint: { renderer: v[0].footprintMB.renderer * 2 ** 20, gpu: v[0].footprintMB.gpu * 2 ** 20 },
        mem: { peak: { total: Math.max(...v.map((x) => x.peakRssMB)) * 2 ** 20 } },
        samples: v,
        note: "one untimed warmup call per worker first; wall = all workers running concurrently, 8 windows each",
      });
    }
  } else if (part === "dtypes") {
    for (const name of listArg(args.configs, ["wasm-fp32", "wasm-q4"])) {
      await withBrowser(`wdt-${name}`, async (B, S) => {
        const seg = S.segment();
        const info = await loadConfig(B, "w", name);
        const t = await B.call("w", "throughput", { batch: 1, nWindows: 8, reps: 3 });
        const h = await B.call("w", "heap");
        const res = {
          loadMs: r1(info.load.ms),
          tokensPerSec: r1(tps(t)),
          msPerWindow: r1(median(t.passes.map((p) => p.ms)) / t.nWindows),
          passesMs: t.passes.map((p) => r1(p.ms)),
          wasmHeapMB: MB(h.wasmHeapBytes),
          footprint: S.footprint(),
          mem: seg.end(),
        };
        log(name, res.tokensPerSec, "tok/s");
        await B.kill("w");
        saveResult(["threads", "dtypes", name], res);
      });
    }
  }
}

/** Window size: 512 (reference) vs 1024 / 2048 — speed and span agreement on the long documents. */
async function windows() {
  const names = listArg(args.configs, ["webgpu-fp16"]);
  const plans = [
    [512, 128],
    [1024, 128],
    [1024, 256],
    [2048, 128],
    [2048, 512],
  ];
  const ref = readJson(spansFile("wasm-q8"));
  for (const name of names) {
    await withBrowser(`win-${name}`, async (B, S) => {
      const isGpu = CONFIGS[name].device === "webgpu";
      await loadConfig(B, "w", name);
      const res = {};
      let base = null;
      for (const [W, O] of plans) {
        const key = `${W}/${O}`;
        const seg = S.segment();
        try {
          // batch 1 for the agreement run so differences are attributable to the window size alone
          const run = await B.call("w", "runCorpus", { name: "long", window: W, overlap: O, batch: 1 });
          if (W === 512) base = run.spans;
          writeJson(resolve(TMP, `spans-win-${name}-${W}-${O}.json`), run.spans);
          const speedBatch = isGpu ? Math.max(1, 4096 / W) : 1;
          const t = await B.call("w", "throughput", {
            window: W,
            overlap: O,
            batch: speedBatch,
            nWindows: Math.max(speedBatch, (isGpu ? 16384 : 2048) / W),
            reps: 3,
          });
          res[key] = {
            window: W,
            overlap: O,
            windows: run.timing.windows,
            positions: run.timing.positions,
            corpusModelMs: r1(run.timing.modelMs),
            tokensPerSec: r1(tps(t)),
            speedBatch,
            firstCallMs: r1(t.firstCallMs),
            vs512SameBackend: base ? await B.compareSpans(base, run.spans) : null,
            vsReference: ref ? await B.compareSpans(subset(ref, true), run.spans) : null,
            footprint: S.footprint(),
            mem: seg.end(),
          };
          log(
            name,
            key,
            res[key].tokensPerSec,
            "tok/s",
            "F1 vs 512:",
            res[key].vs512SameBackend?.spanF1?.toFixed(4),
            "vs ref:",
            res[key].vsReference?.spanF1?.toFixed(4),
          );
        } catch (e) {
          seg.end();
          res[key] = { error: String(e.message ?? e).slice(0, 1000) };
          log(name, key, "error", res[key].error.slice(0, 200));
        }
      }
      await B.kill("w");
      saveResult(["windows", name], res);
    });
  }
}

/** WebGPU static shapes (freeDimensionOverrides), GPU-resident IO and graph capture. */
async function staticShapes() {
  const name = args.configs ?? "webgpu-fp16";
  const B8 = Number(args.batch ?? 8);
  const variants = [
    { key: "dynamic", so: undefined },
    { key: "freeDims", so: { freeDimensionOverrides: { b: B8, t: 512 } } },
    { key: "gpuIO", so: { preferredOutputLocation: "gpu-buffer" }, direct: { batch: B8, seqLen: 512, gpuIO: true } },
    {
      key: "freeDims+gpuIO",
      so: { freeDimensionOverrides: { b: B8, t: 512 }, preferredOutputLocation: "gpu-buffer" },
      direct: { batch: B8, seqLen: 512, gpuIO: true },
    },
    {
      key: "graphCapture",
      so: {
        executionProviders: [{ name: "webgpu" }],
        enableGraphCapture: true,
        freeDimensionOverrides: { b: B8, t: 512 },
      },
      direct: { batch: B8, seqLen: 512, gpuIO: true },
    },
  ];
  const only = listArg(args.variants, null);
  const res = {};
  for (const v of variants) {
    if (only && !only.includes(v.key)) continue;
    await withBrowser(`static-${v.key}`, async (B, S) => {
      const seg = S.segment();
      const r = {};
      try {
        const info = await loadConfig(B, "w", name, { session_options: v.so });
        r.loadMs = r1(info.load.ms);
        if (v.direct) await B.call("w", "setupDirect", v.direct);
        const useDirect = !!v.direct;
        const t = await B.call("w", "throughput", { batch: B8, nWindows: 48, reps: 3, useDirect });
        r.tokensPerSec = r1(tps(t));
        r.firstCallMs = r1(t.firstCallMs);
        r.passesMs = t.passes.map((p) => r1(p.ms));
        r.msPerWindow = r1(median(t.passes.map((p) => p.ms)) / t.nWindows);
        // correctness on the short texts, padded to the static shape
        const c = await B.call(
          "w",
          "runCorpus",
          { name: "agreement", batch: B8, padTo: 512, useDirect, capture: true },
          { storeAs: v.key },
        );
        const ref = readJson(spansFile(name));
        if (ref) r.spansVsSameBackendB1 = await B.compareSpans(subset(ref, false), c.spans);
        const st = readJson(storeFile(name));
        if (st) {
          await B.importStore(name, st);
          r.logitsVsB1 = await B.compareLogits(name, v.key);
        }
        if (!useDirect) {
          // batch-1 call on a session with b fixed to 8 must fail; on dynamic it works
          try {
            await B.call("w", "throughput", { batch: 1, nWindows: 2, reps: 1 });
            r.batch1Works = true;
          } catch (e) {
            r.batch1Works = false;
            r.batch1Error = String(e.message).slice(0, 300);
          }
        }
        r.footprint = S.footprint();
      } catch (e) {
        r.error = String(e.message ?? e).slice(0, 1500);
      }
      r.mem = seg.end();
      log("static", v.key, r.tokensPerSec ?? r.error?.slice(0, 200), "tok/s");
      await B.kill("w");
      res[v.key] = r;
      saveResult(["static", name, v.key], r);
    });
  }
}

/** Startup: cold vs warm (Cache Storage, persistent profile), WASM compile, shader warmup, tokenizer throughput. */
async function startup() {
  const reps = Number(args.reps ?? 3);
  const configs = listArg(args.configs, ["wasm-q8-ext", "webgpu-fp16-ext"]);
  const runs = [];
  const sequence = async (B, phase, browserCache) => {
    const out = { phase, browserCache };
    if (phase === "cold") {
      await B.spawn("c");
      await B.call("c", "init", { threads: 8, browserCache });
      out.wasmCompile = await B.call("c", "wasmCompile", {});
      await B.kill("c");
    }
    for (const name of configs) {
      const t0 = performance.now();
      await B.spawn("w");
      const init = await B.call("w", "init", { threads: CONFIGS[name].threads, browserCache });
      const workerStartMs = performance.now() - t0;
      const tok = await B.call("w", "loadTokenizer");
      const c = CONFIGS[name];
      const load = await B.call("w", "loadModel", {
        device: c.device,
        dtype: c.dtype,
        model_file_name: c.model_file_name,
        use_external_data_format: c.use_external_data_format,
      });
      const b = c.device === "webgpu" ? 8 : 1;
      const first = await B.call("w", "throughput", { batch: b, nWindows: b, reps: 2 });
      out[name] = {
        workerStartMs: r1(workerStartMs),
        tokenizerMs: r1(tok.loadMs + tok.vocabMs),
        modelMs: r1(load.ms),
        fetchMs: r1(load.fetchMs),
        sessionMs: r1(load.sessionMs),
        firstCallMs: r1(first.firstCallMs),
        steadyCallMs: r1(median(first.passes.map((p) => p.ms))),
        batch: b,
        readyMs: r1(performance.now() - t0),
      };
      await B.kill("w");
      log(phase, name, JSON.stringify(out[name]));
    }
    out.cache = await B.page.evaluate(async () => {
      const res = [];
      for (const k of await caches.keys()) {
        const c = await caches.open(k);
        for (const req of await c.keys()) {
          const r = await c.match(req);
          res.push({
            cache: k,
            url: req.url.replace(location.origin, ""),
            bytes: Number(r.headers.get("content-length") ?? 0),
          });
        }
      }
      return res;
    });
    return out;
  };
  for (const browserCache of [true, false]) {
    for (let rep = 0; rep < reps; rep++) {
      const prof = `startup-${browserCache ? "cache" : "nocache"}`;
      runs.push(await withBrowser(prof, (B) => sequence(B, "cold", browserCache), { fresh: true }));
      runs.push(await withBrowser(prof, (B) => sequence(B, "warm", browserCache), { fresh: false }));
    }
  }
  // tokenizer throughput + tokens per page
  const tokBench = await withBrowser("tokbench", async (B) => {
    await B.spawn("w");
    await B.call("w", "init", { threads: 1 });
    await B.call("w", "loadTokenizer");
    const page = await B.call("w", "pageTokens");
    const tb = [];
    for (let i = 0; i < 3; i++) tb.push(await B.call("w", "tokenizeBench", { chars: 1_000_000 }));
    const ag = await B.call("w", "encodeCorpus", { name: "agreement" });
    await B.kill("w");
    return { page, tokenize1M: tb, agreementCorpus: ag };
  });
  saveResult(["startup"], { runs, tokenizer: tokBench });
}

/** Memory stability (200 windows) and 300k-char robustness. */
async function memory() {
  const part = args.part ?? "gpu";
  const names = listArg(args.configs, part === "gpu" ? ["webgpu-fp16", "webgpu-fp32"] : ["wasm-q8"]);
  for (const name of names) {
    const isGpu = CONFIGS[name].device === "webgpu";
    if (!args.skipstability) {
      await withBrowser(`stab-${name}`, async (B, S) => {
        const seg = S.segment();
        await loadConfig(B, "w", name);
        const snap = () => {
          const f = S.footprint(),
            r = S.snapshot();
          return {
            footprintMB: { renderer: MB(f.renderer), gpu: MB(f.gpu) },
            rssMB: { renderer: MB(r.renderer), gpu: MB(r.gpu) },
          };
        };
        const afterLoad = { ...snap(), wasmHeapMB: MB((await B.call("w", "heap")).wasmHeapBytes) };
        B.setSampleHook((info) => ({ ...snap(), wasmHeapMB: MB(info.wasmHeapBytes) }));
        const st = await B.call("w", "stability", { n: 200, batch: 1, every: 20 });
        B.setSampleHook(null);
        const ticks = await B.takeTicks();
        const t0 = performance.now();
        const uasm = await B.mem();
        const uasmMs = performance.now() - t0;
        const mem = seg.end();
        saveResult(["memory", name, "stability"], {
          windows: 200,
          callMsMedian: r1(median(st.callMs)),
          callMsFirst10: st.callMs.slice(0, 10).map(r1),
          callMsLast10: st.callMs.slice(-10).map(r1),
          afterLoad,
          ticks: ticks.map((t) => ({ i: t.i, wasmHeapMB: t.wasmHeapMB, footprintMB: t.footprintMB, rssMB: t.rssMB })),
          measureUserAgentSpecificMemory: {
            totalMB: MB(uasm.uasmTotal ?? 0),
            workersMB: MB(uasm.uasmWorkers ?? 0),
            tookMs: r1(uasmMs),
            error: uasm.uasmError,
          },
          peakRssMB: Object.fromEntries(Object.entries(mem.peak).map(([k, v]) => [k, MB(v)])),
        });
        log(
          name,
          "stability done",
          JSON.stringify(ticks.map((t) => [t.i, t.footprintMB?.renderer, t.footprintMB?.gpu, t.wasmHeapMB])),
        );
        await B.kill("w");
      });
    }
    await withBrowser(`long-${name}`, async (B, S) => {
      const seg = S.segment();
      const r = {};
      try {
        await loadConfig(B, "w", name);
        const lt = await B.call("w", "longText", { chars: 300_000, batch: isGpu ? 8 : 1 });
        Object.assign(r, lt);
        r.wasmHeapMB = MB((await B.call("w", "heap")).wasmHeapBytes);
        const f = S.footprint();
        r.footprintMB = { renderer: MB(f.renderer), gpu: MB(f.gpu) };
      } catch (e) {
        r.error = String(e.message ?? e).slice(0, 1500);
      }
      const mem = seg.end();
      r.peakRssMB = Object.fromEntries(Object.entries(mem.peak).map(([k, v]) => [k, MB(v)]));
      log(name, "300k", JSON.stringify(r.timing ?? r.error), r.spans);
      await B.kill("w");
      saveResult(["memory", name, "longText300k"], r);
    });
  }
}

/** Golden fixture for tests/unit/decoder.test.ts: pii.js spans + raw logits of every call + tricky offsets. */
async function fixture() {
  const pick = ["pl-judgment-2", "pl-invoice-1", "en-email", "de-rechnung", "mixed-noise", "pl-table", "cs-faktura"];
  const docs = AGREEMENT_TEXTS.filter((t) => pick.includes(t.id)).map(({ id, text }) => ({ id, text }));
  const multi = AGREEMENT_TEXTS.find((t) => t.id === "pl-contract-1").text;
  docs.push({ id: "multi-window", text: `${POLISH_PAGE}\n\n${multi}\n\n${POLISH_PAGE.slice(0, 1500)}` });
  const tricky = [
    "Zażółć gęślą jaźń — Łódź, ul. Świętokrzyska 7",
    "Emoji 😀 test 👩‍⚖️ sąd ✔ ok",
    "Multiple   spaces\tand\ttabs   here",
    "Line one\nLine two\n\n\nAfter blank lines\r\nCRLF",
    "  leading and trailing spaces  ",
    "Ünïcödé façade naïve coöperate — «quotes» „cudzysłów”",
    "中文 日本語 한국어 العربية עברית",
    "IBAN: PL61109010140000071219812874; NIP 779-23-45-678",
    "𝔘𝔫𝔦𝔠𝔬𝔡𝔢 math 𝟙𝟚𝟛 and  nbsp thin​zw",
    "áé combining marks, Ǆ ǅ ǆ",
  ];
  const out = await withBrowser("fixture", async (B) => {
    await B.spawn("ref", "ref");
    await B.call("ref", "load", { threads: 8 });
    const pred = await B.call("ref", "predict", { docs, capture: true });
    const offs = await B.call("ref", "offsets", { strings: tricky });
    const config = readJson(resolve(ROOT, "models/bardsai/eu-pii-anonimization-multilang-v3/config.json"));
    const b64 = (f32) => Buffer.from(new Float32Array(Object.values(f32)).buffer).toString("base64");
    return {
      model: "bardsai/eu-pii-anonimization-multilang-v3 (onnx/model_quantized.onnx, transformers.js 4.3.2 WASM)",
      reference: "pii.js from HF space bardsai/eu-pii-anonymization-demo (bench/infer/ref/pii-ref.js), 512/128 windows",
      id2label: config.id2label,
      special: { bos: 2, eos: 1, pad: 0 },
      docs: pred.map((p) => ({
        id: p.id,
        text: p.text,
        tokenIds: p.tokenIds,
        tokens: p.tokens,
        spans: p.spans,
        windows: p.calls.map((c) => ({ dims: c.dims, logitsF32Base64: b64(c.data) })),
      })),
      offsets: offs,
    };
  });
  const file = resolve(ROOT, "tests/unit/fixtures/decoder-golden.json");
  mkdirSync(resolve(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(out));
  log("fixture written", file, (JSON.stringify(out).length / 2 ** 20).toFixed(2), "MB");
}

/** Offline: gold core-PII recall + label-agnostic mask agreement for every captured span set (no browser). */
async function analyze() {
  const { readdirSync } = await import("node:fs");
  const { coreRecall, maskAgreement, spanAgreement, CORE_LABELS } = await import("./analyze.mjs");
  const files = readdirSync(TMP).filter((f) => f.startsWith("spans-") && f.endsWith(".json"));
  const q8 = readJson(spansFile("wasm-q8"));
  const fp32 = readJson(spansFile("wasm-fp32"));
  const out = {};
  for (const f of files.sort()) {
    const name = f.slice(6, -5);
    const spans = readJson(resolve(TMP, f));
    const r = { short: coreRecall(subset(spans, false)), long: coreRecall(subset(spans, true)) };
    if (q8) {
      const base = name.startsWith("win-") ? subset(q8, true) : q8;
      r.vsQ8 = {
        mask: maskAgreement(base, spans),
        coreSpans: spanAgreement(base, spans, CORE_LABELS),
        allSpans: spanAgreement(base, spans),
      };
    }
    if (fp32) {
      const base = name.startsWith("win-") ? subset(fp32, true) : fp32;
      r.vsFp32 = {
        mask: maskAgreement(base, spans),
        coreSpans: spanAgreement(base, spans, CORE_LABELS),
        allSpans: spanAgreement(base, spans),
      };
    }
    out[name] = r;
    log(
      name.padEnd(28),
      "gold charRecall short/long",
      r.short.charRecall?.toFixed(4),
      r.long.charRecall?.toFixed(4),
      "leaks",
      r.short.leaks,
      r.long.leaks,
      "| maskF1 vs q8",
      r.vsQ8?.mask.charMaskF1.toFixed(4),
      "vs fp32",
      r.vsFp32?.mask.charMaskF1.toFixed(4),
      "| core F1 vs fp32",
      r.vsFp32?.coreSpans.spanF1.toFixed(4),
    );
  }
  saveResult(["quality"], out);
}

/** Single-file vs external-data model: load time, WASM heap, process memory, identical outputs. */
async function extdata() {
  const pairs = listArg(args.configs, ["webgpu-fp16", "webgpu-fp16-ext", "wasm-q8", "wasm-q8-ext", "webgpu-q4f16"]);
  for (const name of pairs) {
    await withBrowser(`ext-${name}`, async (B, S) => {
      const seg = S.segment();
      const r = {};
      try {
        const info = await loadConfig(B, "w", name);
        r.loadMs = r1(info.load.ms);
        r.fetchMs = r1(info.load.fetchMs);
        r.afterLoad = {
          wasmHeapMB: MB((await B.call("w", "heap")).wasmHeapBytes),
          footprint: S.footprint(),
          rss: S.snapshot(),
        };
        r.peakDuringLoad = { ...seg.peak };
        const base = name.replace(/-ext$/, "");
        const c = await B.call("w", "runCorpus", { name: "agreement", capture: true }, { storeAs: name });
        const st = readJson(storeFile(base));
        if (st) {
          await B.importStore(base, st);
          r.logitsVsSingleFile = await B.compareLogits(base, name);
        }
        const isGpu = CONFIGS[name].device === "webgpu";
        const t = await B.call("w", "throughput", { batch: isGpu ? 8 : 1, nWindows: isGpu ? 32 : 4, reps: 1 });
        r.tokensPerSec = r1(tps(t));
        r.afterRun = {
          wasmHeapMB: MB((await B.call("w", "heap")).wasmHeapBytes),
          footprint: S.footprint(),
          rss: S.snapshot(),
        };
      } catch (e) {
        r.error = String(e.message ?? e).slice(0, 1500);
      }
      r.mem = seg.end();
      for (const k of ["afterLoad", "afterRun"])
        if (r[k])
          r[k] = {
            wasmHeapMB: r[k].wasmHeapMB,
            footprintMB: { renderer: MB(r[k].footprint.renderer), gpu: MB(r[k].footprint.gpu) },
            rssMB: { renderer: MB(r[k].rss.renderer), gpu: MB(r[k].rss.gpu) },
          };
      if (r.peakDuringLoad)
        r.peakDuringLoad = Object.fromEntries(Object.entries(r.peakDuringLoad).map(([k, v]) => [k, MB(v)]));
      log(
        "extdata",
        name,
        JSON.stringify({
          loadMs: r.loadMs,
          heap: r.afterLoad?.wasmHeapMB,
          fp: r.afterLoad?.footprintMB,
          peakLoad: r.peakDuringLoad,
          logits: r.logitsVsSingleFile?.maxAbs,
          tps: r.tokensPerSec,
          err: r.error?.slice(0, 200),
        }),
      );
      await B.kill("w");
      saveResult(["extdata", name], r);
    });
  }
}

async function smoke() {
  await withBrowser("smoke", async (B, S) => {
    const info = await loadConfig(B, "w", args.configs ?? "wasm-q8");
    log(JSON.stringify(info));
    const r = await B.call("w", "runCorpus", { name: "page" });
    log(JSON.stringify(r.timing), JSON.stringify(r.spans[0].spans.slice(0, 6)));
    log("mem", JSON.stringify(await B.mem()), JSON.stringify(S.footprint()));
  });
}

const PHASES = {
  smoke,
  analyze,
  extdata,
  agreement,
  batching,
  threads,
  windows,
  static: staticShapes,
  startup,
  memory,
  fixture,
};

/** Default plan: each entry is one locked run (kept under ~10 min each). */
const PLAN = [
  ["fixture"],
  ["agreement", "--configs=wasm-q8,wasm-fp32"],
  ["agreement", "--configs=wasm-q4,webgpu-fp32,webgpu-fp16,webgpu-q8,webgpu-q4,webgpu-q4f16"],
  ["batching", "--configs=webgpu-fp16,webgpu-fp32"],
  ["batching", "--configs=webgpu-q4f16,webgpu-q4"],
  ["batching", "--configs=wasm-q8", "--batches=1,2,4,8"],
  ["threads", "--part=scaling"],
  ["threads", "--part=parallel"],
  ["threads", "--part=dtypes"],
  ["windows", "--configs=webgpu-fp16,webgpu-fp32"],
  ["windows", "--configs=wasm-q8"],
  ["static", "--configs=webgpu-fp16"],
  ["extdata"],
  ["startup"],
  ["memory", "--part=gpu"],
  ["memory", "--part=wasm"],
];
const UNLOCKED = new Set(["analyze"]);

if (args.list) {
  for (const p of PLAN) console.log("node scripts/with-lock.mjs node bench/infer/run.mjs --phase=" + p.join(" "));
} else if (!args.phase) {
  for (const [phase, ...rest] of [...PLAN, ["analyze"]]) {
    log("== locked run:", phase, rest.join(" "));
    const cmd = [import.meta.filename, `--phase=${phase}`, ...rest];
    const r = UNLOCKED.has(phase)
      ? spawnSync("node", cmd, { stdio: "inherit", cwd: ROOT, env: process.env })
      : spawnSync("node", [resolve(ROOT, "scripts/with-lock.mjs"), "node", ...cmd], {
          stdio: "inherit",
          cwd: ROOT,
          env: process.env,
        });
    if (r.status !== 0) log(`phase ${phase} exited with ${r.status}`);
  }
} else if (UNLOCKED.has(args.phase)) {
  await PHASES[args.phase]();
} else {
  const vite = await startVite();
  const t0 = performance.now();
  try {
    await PHASES[args.phase]();
  } finally {
    const { loadavg } = await import("node:os");
    loadLog.push({
      label: "end",
      at: new Date().toISOString(),
      loadavg: loadavg().map((x) => Math.round(x * 100) / 100),
    });
    saveResult(["_load", [args.phase, args.part, args.configs].filter(Boolean).join(":")], loadLog);
    vite.stop();
    log(`phase ${args.phase} done in ${((performance.now() - t0) / 1000).toFixed(0)} s`);
  }
}
