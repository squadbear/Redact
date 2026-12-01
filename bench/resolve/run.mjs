#!/usr/bin/env node

// Entity resolution and indexed placeholder benchmark / evaluation. Pure Node 24 (native TS type stripping), no browser.
//
//   node bench/resolve/run.mjs                         # quality + bundle (no timing-sensitive parts)
//   node scripts/with-lock.mjs node bench/resolve/run.mjs --part=perf    # timings (5 cold processes + warm reps)
//   node bench/resolve/run.mjs --part=quality|perf|bundle|all [--out=research/resolve.json]
//
// Results are merged into research/resolve.json (one key per part). Input: tests/corpus/out (GT mentions are used as
// detector output = perfect detection; GT entityId is the gold coreference).

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { clusterMetrics } from "./metrics.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const OUT = resolve(ROOT, "tests/corpus/out");
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? "1"];
  }),
);
const PART = args.part ?? "default";
const RESULT = resolve(ROOT, args.out ?? "research/resolve.json");

const { EntityResolver } = await import(resolve(ROOT, "src/core/resolve/cluster.ts"));
const { makeSettings } = await import(resolve(ROOT, "src/core/pseudo/policy.ts"));
const { applyPolicy } = await import(resolve(ROOT, "src/core/pseudo/apply.ts"));

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
};
const r4 = (x) => Math.round(x * 10000) / 10000;
const loadJson = (p) => JSON.parse(readFileSync(p, "utf8"));

function loadCorpus() {
  if (!existsSync(resolve(OUT, "manifest.json")))
    throw new Error("corpus missing: run node scripts/corpus/generate.mjs");
  const man = loadJson(resolve(OUT, "manifest.json"));
  const docs = man.documents.map((d) => ({ ...d, gt: loadJson(resolve(OUT, d.gt)) }));
  return { man, docs, ent: new Map(man.entities.map((e) => [e.entityId, e])) };
}

/** Resolve a set of documents as ONE project; returns items {gold, pred, ...} in input order. */
function resolveProject(docs, opts = {}, filter = () => true) {
  const r = new EntityResolver(opts);
  const items = [];
  for (const d of docs) {
    const ms = d.gt.mentions.filter(filter);
    const links = r.addMentions(
      ms.map((m, i) => ({
        id: `${d.id}#${i}`,
        docId: d.id,
        label: m.label,
        text: m.text,
        start: m.start,
        before: d.gt.plainText.slice(Math.max(0, m.start - 30), m.start),
      })),
    );
    links.forEach((l, i) =>
      items.push({
        gold: ms[i].entityId,
        pred: l.entityId,
        label: ms[i].label,
        text: ms[i].text,
        core: ms[i].core,
        doc: d.id,
        reason: l.reason,
        conf: l.confidence,
        start: ms[i].start,
        m: ms[i],
      }),
    );
  }
  return { r, items };
}

function summarize(m) {
  return {
    mentions: m.mentions,
    goldEntities: m.goldEntities,
    predEntities: m.predEntities,
    pairP: r4(m.pairwise.precision),
    pairR: r4(m.pairwise.recall),
    pairF1: r4(m.pairwise.f1),
    b3P: r4(m.bcubed.precision),
    b3R: r4(m.bcubed.recall),
    b3F1: r4(m.bcubed.f1),
    goldUnsplit: r4(m.goldUnsplit),
    predPure: r4(m.predPure),
  };
}

// ------------------------------------------------------------------------------------------------------------------
// Part 1: clustering quality
// ------------------------------------------------------------------------------------------------------------------

function partQuality() {
  const { docs, ent } = loadCorpus();
  const collections = ["case-kowalski", "invoices-2025", "edge", "scale"];
  const projects = [...collections.map((c) => [c, docs.filter((d) => d.collection === c)])];
  // each scale size (PDF + DOCX of the same judgment) is also a realistic one-case project
  for (const n of ["010", "100", "500"])
    projects.push([`scale-${n}p (pdf+docx)`, docs.filter((d) => d.id.startsWith(`scale-${n}p`))]);
  const out = { projects: {}, failures: {} };
  for (const policy of ["nearest", "separate"]) {
    for (const [name, ds] of projects) {
      const { items } = resolveProject(ds, { ambiguity: policy });
      const persons = items.filter((x) => x.label === "PERSON_NAME");
      const adj = (xs) => xs.map((x) => ({ gold: `${x.label}:${ent.get(x.gold).canonical}`, pred: x.pred }));
      const byLabel = {};
      for (const x of items) (byLabel[x.label] ??= []).push(x);
      const rec = {
        all: summarize(clusterMetrics(items)),
        core: summarize(clusterMetrics(items.filter((x) => x.core))),
        persons: summarize(clusterMetrics(persons)),
        personsHomonymAdjusted: summarize(clusterMetrics(adj(persons))),
        allHomonymAdjusted: summarize(clusterMetrics(adj(items))),
        homonymGoldPersons: (() => {
          const by = new Map();
          for (const x of persons) {
            const c = ent.get(x.gold).canonical;
            (by.get(c) ?? by.set(c, new Set()).get(c)).add(x.gold);
          }
          return [...by].filter(([, s]) => s.size > 1).map(([c, s]) => `${c}×${s.size}`);
        })(),
        perLabel: Object.fromEntries(
          Object.entries(byLabel).map(([l, xs]) => {
            const m = clusterMetrics(xs);
            return [
              l,
              {
                n: xs.length,
                pairF1: r4(m.pairwise.f1),
                pairP: r4(m.pairwise.precision),
                pairR: r4(m.pairwise.recall),
                b3F1: r4(m.bcubed.f1),
              },
            ];
          }),
        ),
        reasons: items.reduce((a, x) => ((a[x.reason] = (a[x.reason] ?? 0) + 1), a), {}),
      };
      (out.projects[policy] ??= {})[name] = rec;
      if (policy === "nearest") out.failures[name] = failureList(items, ent);
    }
  }
  return out;
}

/** Splits (a gold entity in several predicted ones) and merges (one predicted cluster with several gold entities). */
function failureList(items, ent) {
  const g2p = new Map(),
    p2g = new Map();
  for (const x of items) {
    (g2p.get(x.gold) ?? g2p.set(x.gold, new Map()).get(x.gold)).set(x.pred, [
      ...(g2p.get(x.gold).get(x.pred) ?? []),
      x,
    ]);
    (p2g.get(x.pred) ?? p2g.set(x.pred, new Map()).get(x.pred)).set(x.gold, [
      ...(p2g.get(x.pred).get(x.gold) ?? []),
      x,
    ]);
  }
  const splits = [],
    merges = [];
  for (const [g, m] of g2p)
    if (m.size > 1) {
      const parts = [...m.values()].sort((a, b) => b.length - a.length);
      splits.push({
        gold: g,
        label: ent.get(g).label,
        canonical: ent.get(g).canonical,
        strayMentions: parts.slice(1).reduce((s, p) => s + p.length, 0),
        clusters: parts.map((p) => ({
          n: p.length,
          forms: [...new Set(p.map((x) => x.text))].slice(0, 6),
          reasons: [...new Set(p.map((x) => x.reason))],
        })),
      });
    }
  for (const [p, m] of p2g)
    if (m.size > 1) {
      const golds = [...m.keys()];
      const sameName = new Set(golds.map((g) => ent.get(g).canonical)).size === 1;
      const sizes = [...m.values()].map((x) => x.length);
      const minority = [...m.values()]
        .sort((a, b) => b.length - a.length)
        .slice(1)
        .flat();
      merges.push({
        pred: p,
        label: ent.get(golds[0]).label,
        golds: golds.map((g) => `${g} ${ent.get(g).canonical}`),
        mentions: sizes.reduce((a, b) => a + b, 0),
        wrongMentions: minority.length,
        wrongForms: [...new Set(minority.map((x) => `${x.text} <${x.reason}>`))].slice(0, 6),
        kind: sameName ? "homonym (identical gold canonical)" : "different",
      });
    }
  splits.sort((a, b) => b.strayMentions - a.strayMentions);
  merges.sort((a, b) => b.mentions - a.mentions);
  const strayByReason = {};
  for (const s of splits)
    for (const c of s.clusters.slice(1)) for (const r of c.reasons) strayByReason[r] = (strayByReason[r] ?? 0) + 1;
  const wrong = {};
  for (const m of merges)
    for (const f of m.wrongForms) {
      const r = /<(.+)>$/.exec(f)[1];
      wrong[r] = (wrong[r] ?? 0) + 1;
    }
  return {
    splitCount: splits.length,
    mergeCount: merges.length,
    mergeKinds: merges.reduce((a, m) => ((a[m.kind] = (a[m.kind] ?? 0) + 1), a), {}),
    wrongMentionsByKind: merges.reduce((a, m) => ((a[m.kind] = (a[m.kind] ?? 0) + m.wrongMentions), a), {}),
    strayMentions: splits.reduce((a, s) => a + s.strayMentions, 0),
    strayClusterReasons: strayByReason,
    topSplits: splits.slice(0, 15),
    topMerges: merges.slice(0, 15),
  };
}

// ------------------------------------------------------------------------------------------------------------------
// Part 2: performance (cold processes + warm reps) — run under scripts/with-lock.mjs
// ------------------------------------------------------------------------------------------------------------------

function perfChild(n) {
  const t0 = performance.now();
  const { docs } = loadCorpus();
  const scale = docs.filter((d) => d.collection === "scale");
  const inputs = [];
  for (const d of scale)
    d.gt.mentions.forEach((m, i) =>
      inputs.push({
        id: `${d.id}#${i}`,
        docId: d.id,
        label: m.label,
        text: m.text,
        start: m.start,
        before: d.gt.plainText.slice(Math.max(0, m.start - 30), m.start),
      }),
    );
  const take = inputs.slice(0, n);
  const tLoad = performance.now() - t0;
  global.gc?.();
  const heap0 = process.memoryUsage().heapUsed;
  const runs = [];
  let r;
  for (let rep = 0; rep < 3; rep++) {
    const t = performance.now();
    r = new EntityResolver();
    // documents arrive one by one, as in the app
    let i = 0;
    while (i < take.length) {
      let j = i;
      while (j < take.length && take[j].docId === take[i].docId) j++;
      r.addMentions(take.slice(i, j));
      i = j;
    }
    runs.push(performance.now() - t);
  }
  const ents = r.entities();
  global.gc?.();
  const heap1 = process.memoryUsage().heapUsed;
  const stateBytes = JSON.stringify(r.exportState()).length;
  // Render indexed placeholders in the largest document.
  const big = scale.find((d) => d.id === "scale-500p-pdf");
  const em = new Map(ents.map((e) => [e.id, e]));
  const idx = new Map(take.map((m) => [m.id, m]));
  const bigMentions = big.gt.mentions.map((m, i) => ({
    id: `${big.id}#${i}`,
    start: m.start,
    end: m.end,
    label: m.label,
    entityId: idx.has(`${big.id}#${i}`) ? r.entityOf(`${big.id}#${i}`) : undefined,
  }));
  const t2 = performance.now();
  const res = applyPolicy(big.gt.plainText, bigMentions, em, makeSettings({ mode: "indexed" }));
  const tApply = performance.now() - t2;
  return {
    n: take.length,
    entities: ents.length,
    loadMs: tLoad,
    coldMs: runs[0],
    warmMs: runs.slice(1),
    heapDeltaMB: (heap1 - heap0) / 2 ** 20,
    stateBytes,
    applyMs: tApply,
    applyChars: big.gt.plainText.length,
    applyMentions: bigMentions.length,
    replacements: res.replacements.length,
    rssMB: process.memoryUsage().rss / 2 ** 20,
  };
}

function partPerf() {
  const results = {};
  for (const n of [50_000, 68_649]) {
    const runs = [];
    for (let k = 0; k < 5; k++) {
      const p = spawnSync(process.execPath, ["--expose-gc", import.meta.filename, "--part=perf-child", `--n=${n}`], {
        encoding: "utf8",
        maxBuffer: 1 << 26,
      });
      if (p.status !== 0) throw new Error(p.stderr);
      runs.push(JSON.parse(p.stdout.trim().split("\n").at(-1)));
    }
    const pick = (f) => runs.map(f);
    results[n] = {
      mentions: runs[0].n,
      entities: runs[0].entities,
      resolveColdMs: { median: median(pick((x) => x.coldMs)), runs: pick((x) => Math.round(x.coldMs)) },
      resolveWarmMs: {
        median: median(runs.flatMap((x) => x.warmMs)),
        runs: runs.flatMap((x) => x.warmMs.map(Math.round)),
      },
      heapDeltaMB: { median: median(pick((x) => x.heapDeltaMB)) },
      rssMB: { median: median(pick((x) => x.rssMB)) },
      stateJsonMB: runs[0].stateBytes / 2 ** 20,
      apply500pDocMs: {
        median: median(pick((x) => x.applyMs)),
        chars: runs[0].applyChars,
        mentions: runs[0].applyMentions,
        replacements: runs[0].replacements,
      },
    };
  }
  return {
    node: process.version,
    machine: "Apple M1 Max (shared with parallel agents; run under scripts/with-lock.mjs)",
    results,
  };
}

// ------------------------------------------------------------------------------------------------------------------
// Part 3: resolver and placeholder bundle sizes
// ------------------------------------------------------------------------------------------------------------------

async function partBundle() {
  const { rolldown } = await import("rolldown");
  const dir = resolve(ROOT, "bench/resolve/.tmp-bundle");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const entries = {
    "resolve and placeholders": `export * from "../../../src/core/resolve/cluster.ts"; export * from "../../../src/core/pseudo/policy.ts"; export * from "../../../src/core/pseudo/apply.ts";`,
    "resolve only": `export * from "../../../src/core/resolve/cluster.ts";`,
  };
  const out = {};
  let i = 0;
  for (const [name, src] of Object.entries(entries)) {
    const f = resolve(dir, `e${i++}.mjs`);
    writeFileSync(f, src);
    const b = await rolldown({ input: f, cwd: ROOT, logLevel: "silent" });
    const { output } = await b.generate({ format: "esm", minify: true });
    const code = output
      .filter((o) => o.type === "chunk")
      .map((o) => o.code)
      .join("\n");
    out[name] = { minKB: Math.round(code.length / 102.4) / 10, gzipKB: Math.round(gzipSync(code).length / 102.4) / 10 };
  }
  rmSync(dir, { recursive: true, force: true });
  return out;
}

// ------------------------------------------------------------------------------------------------------------------

function merge(part, data) {
  const cur = existsSync(RESULT) ? loadJson(RESULT) : {};
  cur[part] = { ...data, measuredAt: new Date().toISOString() };
  mkdirSync(dirname(RESULT), { recursive: true });
  writeFileSync(RESULT, JSON.stringify(cur, null, 1));
}

if (PART === "perf-child") {
  console.log(JSON.stringify(perfChild(Number(args.n ?? 50000))));
} else {
  const parts =
    PART === "default" ? ["quality", "bundle"] : PART === "all" ? ["quality", "bundle", "perf"] : PART.split(",");
  for (const p of parts) {
    const t = performance.now();
    let data;
    if (p === "quality") data = partQuality();
    else if (p === "perf") data = partPerf();
    else if (p === "bundle") data = await partBundle();
    else throw new Error(`unknown part ${p}`);
    merge(p, data);
    console.log(`[${p}] done in ${((performance.now() - t) / 1000).toFixed(1)} s → ${RESULT}`);
    if (p === "quality")
      for (const [pol, projs] of Object.entries(data.projects))
        for (const [n, x] of Object.entries(projs))
          console.log(
            `  ${pol.padEnd(8)} ${n.padEnd(22)} all pairF1 ${x.all.pairF1} B3 ${x.all.b3F1} | persons pairF1 ${x.persons.pairF1} (homonym-adj ${x.personsHomonymAdjusted.pairF1}) B3 ${x.persons.b3F1}`,
          );
    if (p === "perf")
      for (const [n, x] of Object.entries(data.results))
        console.log(
          `  ${n}: cold ${x.resolveColdMs.median.toFixed(0)} ms, warm ${x.resolveWarmMs.median.toFixed(0)} ms, heap +${x.heapDeltaMB.median.toFixed(1)} MB, apply(500p) ${x.apply500pDocMs.median.toFixed(0)} ms`,
        );
    if (p === "bundle") console.log(" ", JSON.stringify(data));
  }
}
