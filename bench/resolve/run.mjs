#!/usr/bin/env node

// Entity resolution + pseudonym benchmark / evaluation. Pure Node 24 (native TS type stripping), no browser.
//
//   node bench/resolve/run.mjs                         # quality + grammar + bundle (no timing-sensitive parts)
//   node scripts/with-lock.mjs node bench/resolve/run.mjs --part=perf    # timings (5 cold processes + warm reps)
//   node bench/resolve/run.mjs --part=quality|grammar|perf|bundle|all [--out=research/resolve.json] [--sample=60]
//
// Results are merged into research/resolve.json (one key per part). Input: tests/corpus/out (GT mentions are used as
// detector output = perfect detection; GT entityId is the gold coreference).

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const { PseudonymRegistry } = await import(resolve(ROOT, "src/core/pseudo/surrogates.ts"));
const { makeSettings } = await import(resolve(ROOT, "src/core/pseudo/policy.ts"));
const { applyPolicy } = await import(resolve(ROOT, "src/core/pseudo/apply.ts"));
const { parsePersonName } = await import(resolve(ROOT, "src/core/resolve/person.ts"));
const { paradigm, casesOf, foldKey } = await import(resolve(ROOT, "src/core/resolve/morph-pl.ts"));
const { PL_PERSONS } = await import(resolve(ROOT, "scripts/corpus/names.mjs"));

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
// Part 2: grammatical pseudonyms
// ------------------------------------------------------------------------------------------------------------------

const C6 = ["nom", "gen", "dat", "acc", "ins", "loc"];
const titleCaseWord = (w) => w[0] + w.slice(1).toLowerCase();
const titleCaseAll = (s) =>
  s
    .split(/(\s+|-)/)
    .map((w) => (/\p{L}/u.test(w) ? titleCaseWord(w) : w))
    .join("");

/** Does `out` (a rendered surrogate) express case `c` with the surrogate's lemmas and the right gender? */
function checkRendered(out, sur, c, gender, shape) {
  const rs = parsePersonName(out).readings;
  const fk = foldKey(sur.first);
  const ok = rs.some((r) => {
    if (r.gender !== "u" && r.gender !== gender) return false;
    if ((r.cases & (1 << C6.indexOf(c))) === 0) return false;
    if (shape !== "last" && r.first && r.first.key !== fk) return false;
    return true;
  });
  if (!ok) return false;
  // exact expected text for the inflected words
  const fn = paradigm(sur.first, sur.firstCls, sur.firstOblique)[c];
  if (shape === "full" && !out.startsWith(fn + " ")) return false;
  return true;
}

function partGrammar(sampleN) {
  const { docs, ent } = loadCorpus();
  // A. declension tables: 28 persons × 6 cases × {full, surname, first} rendered through a project of all persons
  const r = new EntityResolver();
  for (const p of PL_PERSONS)
    r.addMentions([{ docId: "tables", label: "PERSON_NAME", text: `${p.first[0]} ${p.last[0]}` }]);
  const ents = r.entities();
  const reg = new PseudonymRegistry({ projectSecret: "bench-grammar" });
  reg.registerReal(ents);
  const tab = { full: [0, 0], last: [0, 0], first: [0, 0], initial: [0, 0] },
    tabFails = [],
    tabSample = [];
  for (const p of PL_PERSONS) {
    const e = ents.find((x) => x.canonical.startsWith(p.first[0] + " "));
    const sur = reg.surrogate(e);
    for (let i = 0; i < 6; i++) {
      const c = C6[i];
      for (const [shape, text] of [
        ["full", `${p.first[i]} ${p.last[i]}`],
        ["last", p.last[i]],
        ["first", p.first[i]],
        ["initial", `${p.first[0][0]}. ${p.last[i]}`],
      ]) {
        const out = reg.render(e, text);
        // for single words, the table case may be ambiguous in isolation (Jana = gen|acc): accept any case
        // whose table form equals the given text
        const cases = C6.filter(
          (cc, k) =>
            (shape === "first" ? p.first[k] : shape === "full" ? `${p.first[k]} ${p.last[k]}` : p.last[k]) ===
            (shape === "initial" ? p.last[i] : text),
        );
        const ok = cases.some((cc) => checkRendered(out, sur, cc, p.gender, shape === "initial" ? "last" : shape));
        tab[shape][0] += ok ? 1 : 0;
        tab[shape][1]++;
        if (!ok) tabFails.push({ person: `${p.first[0]} ${p.last[0]}`, case: c, shape, text, out });
        if (shape === "full" && tabSample.length < 400) tabSample.push({ text, case: c, out });
      }
    }
  }
  // B. corpus: every PERSON_NAME mention of the 28 table persons in Polish documents, rendered in context
  const tableForms = new Map(); // gold canonical → { full: Map(text→cases), last: ..., first: ... }
  for (const p of PL_PERSONS) {
    const add = (m, k, i) => m.set(k, [...(m.get(k) ?? []), C6[i]]);
    const t = { full: new Map(), last: new Map(), first: new Map(), gender: p.gender };
    for (let i = 0; i < 6; i++) {
      add(t.full, `${p.first[i]} ${p.last[i]}`, i);
      add(t.last, p.last[i], i);
      add(t.first, p.first[i], i);
      add(t.last, p.last[i].toUpperCase(), i);
    }
    tableForms.set(`${p.first[0]} ${p.last[0]}`, t);
  }
  // minor persons of the scale collection: same declension rules as scripts/corpus/templates/scale.mjs (its tables
  // are module-private, so they are read from the source; this is our own trusted generator file)
  const src = readFileSync(resolve(ROOT, "scripts/corpus/templates/scale.mjs"), "utf8");
  const lit = (name) => new Function(`return ${new RegExp(`const ${name} = (\\[.*\\]);`).exec(src)[1]}`)();
  const FIRST_M = lit("FIRST_M"),
    FIRST_F = lit("FIRST_F"),
    SUR_CONS = lit("SUR_CONS");
  const adjDecl = (s, f) => {
    const st = s.slice(0, -1);
    return f
      ? [st + "a", st + "iej", st + "iej", st + "ą", st + "ą", st + "iej"]
      : [s, st + "iego", st + "iemu", st + "iego", st + "im", st + "im"];
  };
  const consDecl = (s, loc, f) => {
    if (f) return [s, s, s, s, s, s];
    const stem = s === "Banaś" ? "Banasi" : s;
    return [
      s,
      stem + "a",
      stem + "owi",
      stem + "a",
      s === "Banaś" ? "Banasiem" : /[kg]$/.test(s) ? s + "iem" : s + "em",
      loc,
    ];
  };
  let minorTables = 0;
  for (const e of ent.values()) {
    if (e.label !== "PERSON_NAME" || !String(e.meta?.kind ?? "").startsWith("minor") || tableForms.has(e.canonical))
      continue;
    const [fn, ln] = e.canonical.split(" ");
    const female = e.meta.gender === "f";
    const F = (female ? FIRST_F : FIRST_M).find((x) => x[0] === fn);
    let L;
    if (e.meta.kind === "minor adj") L = adjDecl(female ? ln.slice(0, -1) + "i" : ln, female);
    else {
      const sc = SUR_CONS.find((x) => x[0] === ln);
      if (sc) L = consDecl(sc[0], sc[1], female);
    }
    if (!F || !L) continue;
    const add = (m, k, i) => m.set(k, [...(m.get(k) ?? []), C6[i]]);
    const t = { full: new Map(), last: new Map(), first: new Map(), gender: e.meta.gender };
    for (let i = 0; i < 6; i++) {
      add(t.full, `${F[i]} ${L[i]}`, i);
      add(t.last, L[i], i);
      add(t.first, F[i], i);
    }
    tableForms.set(e.canonical, t);
    minorTables++;
  }
  const corpus = { evaluated: 0, correct: 0, personMentionsInPlDocs: 0, byShape: {} },
    corpusFails = [],
    sample = [];
  for (const coll of ["case-kowalski", "scale", "edge"]) {
    const ds = docs.filter((d) => d.collection === coll && d.lang === "pl");
    const { r: rr, items } = resolveProject(ds, { ambiguity: "nearest" });
    const allEnts = rr.entities();
    const em = new Map(allEnts.map((x) => [x.id, x]));
    const reg2 = new PseudonymRegistry({ projectSecret: "bench-corpus" });
    reg2.registerReal(allEnts);
    for (const x of items) {
      if (x.label !== "PERSON_NAME") continue;
      corpus.personMentionsInPlDocs++;
      const t = tableForms.get(ent.get(x.gold).canonical);
      if (!t) continue;
      let shape, cases;
      const text = x.text;
      if (t.full.has(text)) {
        shape = "full";
        cases = t.full.get(text);
      } else if (t.last.has(text)) {
        shape = "last";
        cases = t.last.get(text);
      } else if (t.first.has(text)) {
        shape = "first";
        cases = t.first.get(text);
      } else if ([...t.full.keys()][0].toUpperCase() === text) {
        shape = "full";
        cases = ["nom"];
      } // JAN KOWALSKI
      else if (text.split(" ").length === 2 && t.full.has(text.split(" ").reverse().join(" "))) {
        shape = "rev";
        cases = t.full.get(text.split(" ").reverse().join(" "));
      } else if (
        text.split(" ").length === 2 &&
        /^\p{Lu}+$/u.test(text.split(" ")[0]) &&
        t.full.has(`${text.split(" ")[1]} ${titleCaseWord(text.split(" ")[0])}`)
      ) {
        shape = "rev";
        cases = ["nom"];
      } // KOWALSKI Jan
      else {
        const mi = /^(\p{Lu}\p{Ll}?)\. (.+)$/u.exec(text); // "J. Kowalskiego"
        if (mi && t.last.has(mi[2])) {
          shape = "initial";
          cases = t.last.get(mi[2]);
        }
        const ma = /^(\S+) \p{Lu}\.$/u.exec(text); // "Jana K."
        if (!shape && ma && t.first.has(ma[1])) {
          shape = "abbr";
          cases = t.first.get(ma[1]);
        }
      }
      if (!shape) continue; // uppercase full names, reversed "Kowalski Jan", ...
      const e = em.get(x.pred);
      const doc = ds.find((d) => d.id === x.doc);
      const before = doc.gt.plainText.slice(Math.max(0, x.start - 40), x.start);
      const out = reg2.render(e, text, before);
      const sur = reg2.surrogate(e);
      const upper = text === text.toUpperCase();
      let ok =
        sur.kind === "person" &&
        cases.some((c) =>
          checkRendered(
            upper ? titleCaseAll(out) : out,
            sur,
            c,
            t.gender,
            shape === "full"
              ? "full"
              : shape === "abbr"
                ? "first"
                : shape === "initial" || shape === "rev"
                  ? "last"
                  : shape,
          ),
        );
      if (ok && upper && out !== out.toUpperCase()) ok = false;
      if (
        ok &&
        shape === "rev" &&
        !out.endsWith(
          " " + (/^\p{Lu}+ /u.test(text) ? sur.first : paradigm(sur.first, sur.firstCls, sur.firstOblique)[cases[0]]),
        )
      )
        ok = false;
      // the rendered surrogate must not contain the original surname
      if (ok && shape !== "first" && shape !== "abbr" && out.includes(text.split(" ").at(-1))) ok = false;
      corpus.evaluated++;
      corpus.correct += ok ? 1 : 0;
      const b = (corpus.byShape[shape] ??= [0, 0]);
      b[0] += ok ? 1 : 0;
      b[1]++;
      if (!ok)
        corpusFails.push({
          doc: x.doc,
          text,
          before: before.slice(-25),
          out,
          gold: ent.get(x.gold).canonical,
          linkedTo: e?.canonical,
        });
      sample.push({ doc: x.doc, ctx: before.slice(-28).replace(/\s+/g, " "), text, out, ok });
    }
  }
  // deterministic sample for manual checking
  const pick = [];
  const step = Math.max(1, Math.floor(sample.length / sampleN));
  for (let i = 0; i < sample.length && pick.length < sampleN; i += step) pick.push(sample[i]);
  corpus.tablesFor = { handWritten: PL_PERSONS.length, minorPersons: minorTables };
  return {
    tables: Object.fromEntries(
      Object.entries(tab).map(([k, [ok, n]]) => [k, { correct: ok, total: n, accuracy: r4(ok / n) }]),
    ),
    tableFailures: tabFails.slice(0, 40),
    corpus: {
      ...corpus,
      accuracy: r4(corpus.correct / corpus.evaluated),
      byShape: Object.fromEntries(Object.entries(corpus.byShape).map(([k, [ok, n]]) => [k, { correct: ok, total: n }])),
    },
    corpusFailures: corpusFails.slice(0, 40),
    sample: pick,
  };
}

// ------------------------------------------------------------------------------------------------------------------
// Part 3: performance (cold processes + warm reps) — run under scripts/with-lock.mjs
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
  // pseudonyms for every entity + rendering of the largest document
  const t1 = performance.now();
  const reg = new PseudonymRegistry({ projectSecret: "perf" });
  reg.registerReal(ents);
  for (const e of ents) reg.pseudonym(e);
  const tSur = performance.now() - t1;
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
  const res = applyPolicy(
    big.gt.plainText,
    bigMentions,
    em,
    makeSettings({ mode: "pseudonym", dates: { shift: true } }),
    reg,
  );
  const tApply = performance.now() - t2;
  return {
    n: take.length,
    entities: ents.length,
    loadMs: tLoad,
    coldMs: runs[0],
    warmMs: runs.slice(1),
    heapDeltaMB: (heap1 - heap0) / 2 ** 20,
    stateBytes,
    surrogatesMs: tSur,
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
      surrogatesAllEntitiesMs: {
        median: median(pick((x) => x.surrogatesMs)),
        runs: pick((x) => Math.round(x.surrogatesMs)),
      },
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
// Part 4: bundle size of the modules vs faker locales
// ------------------------------------------------------------------------------------------------------------------

async function partBundle() {
  const { rolldown } = await import("rolldown");
  const dir = resolve(ROOT, "bench/resolve/.tmp-bundle");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const entries = {
    "resolve+pseudo (this work)": `export * from "../../../src/core/resolve/cluster.ts"; export * from "../../../src/core/pseudo/surrogates.ts"; export * from "../../../src/core/pseudo/policy.ts"; export * from "../../../src/core/pseudo/apply.ts";`,
    "resolve only": `export * from "../../../src/core/resolve/cluster.ts";`,
    "faker PL (fakerPL)": `import { fakerPL } from "@faker-js/faker"; fakerPL.seed(1); console.log(fakerPL.person.firstName(), fakerPL.person.lastName(), fakerPL.location.street(), fakerPL.location.city());`,
    "faker PL+DE+EN": `import { fakerPL, fakerDE, fakerEN } from "@faker-js/faker"; fakerPL.seed(1); console.log(fakerPL.person.fullName(), fakerDE.person.fullName(), fakerEN.person.fullName(), fakerPL.company.name(), fakerPL.location.street());`,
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
    PART === "default"
      ? ["quality", "grammar", "bundle"]
      : PART === "all"
        ? ["quality", "grammar", "bundle", "perf"]
        : PART.split(",");
  for (const p of parts) {
    const t = performance.now();
    let data;
    if (p === "quality") data = partQuality();
    else if (p === "grammar") data = partGrammar(Number(args.sample ?? 60));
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
    if (p === "grammar")
      console.log("  tables", JSON.stringify(data.tables), "\n  corpus", JSON.stringify(data.corpus));
    if (p === "perf")
      for (const [n, x] of Object.entries(data.results))
        console.log(
          `  ${n}: cold ${x.resolveColdMs.median.toFixed(0)} ms, warm ${x.resolveWarmMs.median.toFixed(0)} ms, heap +${x.heapDeltaMB.median.toFixed(1)} MB, surrogates ${x.surrogatesAllEntitiesMs.median.toFixed(0)} ms, apply(500p) ${x.apply500pDocMs.median.toFixed(0)} ms`,
        );
    if (p === "bundle") console.log(" ", JSON.stringify(data));
  }
}
