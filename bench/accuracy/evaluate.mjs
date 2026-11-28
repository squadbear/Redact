#!/usr/bin/env node
// Detection-quality evaluation on the synthetic corpus (no inference: reads the span cache written by infer.mjs).
//
//   node bench/accuracy/evaluate.mjs [--json=research/accuracy.json] [--md=<tables.md>]
//
// Matching is character-overlap based on letters/digits only (extracted text has different whitespace, line
// breaks, hyphenation and table flattening than the GT plainText; bench/accuracy/align.mjs aligns the two):
//  - a GT mention is FOUND ("masking recall") when >= 90% of its letters/digits are covered by predicted spans of any
//    label; TYPED when >= 90% are covered by spans of the same label group (src/core/types.ts LABEL_GROUP); EXACT when
//    >= 90% are covered by spans with the same label.
//  - a predicted span is TP when it overlaps a GT mention (core or optional), DECOY when it overlaps no mention but a
//    decoy (statute, case law, court, product, generic), NEUTRAL when it is PERSON_ROLE_OR_TITLE (not annotated),
//    UNKNOWN (= false positive, unannotated) otherwise, UNALIGNED when none of its characters exist in the GT.
//    Span precision = TP / (TP + DECOY + UNKNOWN); char precision = predicted letters/digits inside mentions / all
//    aligned predicted letters/digits (neutral spans excluded).
// Image-only mentions (scanned pages: no text layer) are excluded from all headline numbers and reported apart.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { detectRules, findNonPersonalRanges, isRoleWord, mergeSpans } from "../../src/core/detect/rules.ts";
import { LABEL_GROUP } from "../../src/core/types.ts";
import { alignStreams, alnumStream } from "./align.mjs";
import { CACHE, CORPUS, cachePath, ROOT } from "./infer.mjs";

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? true];
  }),
);
const OUT_JSON = resolve(ROOT, args.json ?? "research/accuracy.json");
const OUT_MD = args.md ? resolve(args.md) : join(CACHE, "..", "tables.md");
const log = (...a) => console.log(...a);

const manifest = JSON.parse(readFileSync(join(CORPUS, "manifest.json"), "utf8"));
const docById = new Map(manifest.documents.map((d) => [d.id, d]));
const entityById = new Map(manifest.entities.map((e) => [e.entityId, e]));
const LABELS = Object.keys(LABEL_GROUP);
const LIDX = new Map(LABELS.map((l, i) => [l, i]));
const GROUP_IDX = LABELS.map((l) => LABEL_GROUP[l]);

// ---------------------------------------------------------------------------------------------------------------
// label filters and propagation config
// ---------------------------------------------------------------------------------------------------------------
export const FILTERS = {
  all: null,
  "no-date": new Set(["DATE_TIME"]),
  "no-date-amount": new Set(["DATE_TIME", "FINANCIAL_AMOUNT"]),
  core: new Set(["DATE_TIME", "FINANCIAL_AMOUNT", "URL", "PERSON_ROLE_OR_TITLE"]),
};
const PROP_LABELS = new Set([
  "PERSON_NAME",
  "ORGANIZATION_NAME",
  "PERSON_IDENTIFIER",
  "ORGANIZATION_IDENTIFIER",
  "DOCUMENT_IDENTIFIER",
  "DOCUMENT_REFERENCE",
  "VEHICLE_IDENTIFIER",
  "BANK_ACCOUNT_IDENTIFIER",
  "PAYMENT_CARD",
  "EMAIL_ADDRESS",
  "PHONE_NUMBER",
  "ACCOUNT_IDENTIFIER",
  "DEVICE_IDENTIFIER",
]);

// ---------------------------------------------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------------------------------------------
const lowerBound = (arr, x) => {
  let lo = 0,
    hi = arr.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (arr[m] < x) lo = m + 1;
    else hi = m;
  }
  return lo;
};
const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : null);
const ratio = (a, b) => (b ? a / b : null);
const isAlnumChar = (c) => /[\p{L}\p{N}]/u.test(c);
const normWs = (s) => s.replace(/\s+/gu, " ").trim();

/** Alignment between GT plainText and a source text. Identity for the GT source. */
function buildAlignment(gtText, srcText, sameText) {
  const A = alnumStream(gtText);
  if (sameText) {
    const gtToSrc = new Int32Array(gtText.length).fill(-1);
    for (const p of A.pos) gtToSrc[p] = p;
    return { A, B: A, gtToSrc, srcToGt: gtToSrc, matched: A.pos.length };
  }
  const B = alnumStream(srcText);
  const gp = gtText.split("\f"),
    sp = srcText.split("\f");
  let segs = null;
  if (gp.length === sp.length) {
    segs = [];
    let ia = 0,
      ib = 0,
      offA = 0,
      offB = 0;
    for (let p = 0; p < gp.length; p++) {
      const endA = offA + gp[p].length,
        endB = offB + sp[p].length;
      let ea = ia;
      while (ea < A.pos.length && A.pos[ea] < endA) ea++;
      let eb = ib;
      while (eb < B.pos.length && B.pos[eb] < endB) eb++;
      segs.push([ia, ea, ib, eb]);
      ia = ea;
      ib = eb;
      offA = endA + 1;
      offB = endB + 1;
    }
  }
  const al = alignStreams(A.arr, B.arr, segs);
  const gtToSrc = new Int32Array(gtText.length).fill(-1);
  const srcToGt = new Int32Array(srcText.length).fill(-1);
  for (let i = 0; i < A.pos.length; i++) {
    const j = al.aToB[i];
    if (j >= 0) {
      gtToSrc[A.pos[i]] = B.pos[j];
      srcToGt[B.pos[j]] = A.pos[i];
    }
  }
  return { A, B, gtToSrc, srcToGt, matched: al.matched };
}

/**
 * Naive propagation: adds every other case-insensitive, whole-word occurrence of the given surface forms that does
 * not overlap an existing span. `guarded`: an occurrence of a capitalised form must itself start upper-case.
 */
function propagate(text, spans, forms, { guarded = false, block = [] } = {}) {
  if (!forms.size) return spans;
  const lower = text.toLowerCase().replace(/\s/gu, " ");
  if (lower.length !== text.length) return spans; // (never happens for the corpus scripts)
  const owner = new Uint8Array(text.length);
  for (const s of spans) owner.fill(1, s.start, s.end);
  for (const [a, b] of block) owner.fill(1, a, b); // never propagate into legal citations / public bodies
  const added = [];
  for (const [form, { label, cap }] of forms) {
    let i = lower.indexOf(form);
    while (i >= 0) {
      const e = i + form.length;
      const okB = (i === 0 || !isAlnumChar(text[i - 1])) && (e >= text.length || !isAlnumChar(text[e]));
      const okCase = !guarded || !cap || /\p{Lu}/u.test(text[i]);
      if (okB && okCase) {
        let free = true;
        for (let k = i; k < e; k++)
          if (owner[k]) {
            free = false;
            break;
          }
        if (free) {
          owner.fill(1, i, e);
          added.push({ start: i, end: e, label, text: text.slice(i, e), score: 0.5, propagated: true });
        }
      }
      i = lower.indexOf(form, i + 1);
    }
  }
  return added.length ? [...spans, ...added].sort((a, b) => a.start - b.start) : spans;
}

/**
 * Surface forms to propagate. Naive: every PROP_LABELS span with >= 3 letters/digits. Guarded: model spans need
 * score >= 0.5, and a name form that also occurs in lower case in the collection ("świadek", "pan") is dropped
 * (it is a common word the model mislabelled).
 */
function formsOf(spans, into = new Map(), { guarded = false } = {}) {
  for (const s of spans) {
    if (!PROP_LABELS.has(s.label)) continue;
    if (guarded && s.score !== undefined && s.score < 0.5) continue;
    const t = normWs(s.text);
    const f = t.toLowerCase();
    if ((f.match(/[\p{L}\p{N}]/gu) ?? []).length < 3) continue;
    if (!into.has(f)) into.set(f, { label: s.label, cap: /^\p{Lu}/u.test(t) });
  }
  return into;
}
function dropCommonWords(forms, texts) {
  for (const [f, v] of forms) {
    if (v.label !== "PERSON_NAME" && v.label !== "ORGANIZATION_NAME") continue;
    if (!/^\p{L}/u.test(f)) continue;
    // a free-standing lower-case word (not inside a URL / e-mail / domain such as "www.termex.com.pl")
    const re = new RegExp(
      `(?<=^|[\\s(„"])${f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[\\s,;:!?)”"]|\\.(?:\\s|$))`,
      "u",
    );
    if (texts.some((t) => re.test(t))) forms.delete(f);
  }
  return forms;
}

// ---- inflection-aware name propagation (experiment) ----
// Polish nominal endings, longest first; a stem keeps >= 3 letters. Final consonant alternations are folded
// (Piotrze -> piotr, Monice -> monik, Michale/Michał -> michal).
const PL_ENDINGS = [
  "iego",
  "iemu",
  "owie",
  "ach",
  "ami",
  "emu",
  "ego",
  "iej",
  "ich",
  "imi",
  "owi",
  "iem",
  "em",
  "om",
  "ie",
  "ym",
  "im",
  "ą",
  "ę",
  "a",
  "y",
  "i",
  "u",
  "e",
  "o",
];
export function plStem(tok) {
  let t = tok.toLowerCase();
  for (const e of PL_ENDINGS)
    if (t.length - e.length >= 3 && t.endsWith(e)) {
      t = t.slice(0, -e.length);
      break;
    }
  return t
    .replace(/rz$/u, "r")
    .replace(/(?<=\p{L}{2})c$/u, "k")
    .replace(/dz$/u, "g")
    .replace(/ł$/u, "l");
}
const NAME_TOKEN = /\p{Lu}[\p{Ll}]+(?:-\p{Lu}[\p{Ll}]+)?|\p{Lu}{2,}(?:-\p{Lu}{2,})?/gu;
const stemTok = (t) => t.split("-").map(plStem).join("-");
function nameIndexOf(spans, idx = { full: new Set(), single: new Set() }, isCommon = () => false) {
  for (const s of spans) {
    if (s.label !== "PERSON_NAME" || (s.score !== undefined && s.score < 0.5)) continue;
    if (isCommon(normWs(s.text).toLowerCase())) continue;
    const toks = s.text.match(NAME_TOKEN) ?? [];
    if (!toks.length) continue;
    const st = toks.filter((t) => !isRoleWord(t)).map(stemTok);
    if (!st.length) continue;
    if (st.length >= 2) idx.full.add(st.join(" "));
    for (const x of st) if (x.replace(/-/g, "").length >= 4) idx.single.add(x);
  }
  return idx;
}
/** Adds capitalised tokens / token pairs whose stems match a detected name (any inflected form). */
function propagateStem(text, spans, idx, block = []) {
  const owner = new Uint8Array(text.length);
  for (const s of spans) owner.fill(1, s.start, s.end);
  for (const [a, b] of block) owner.fill(1, a, b);
  const toks = [...text.matchAll(NAME_TOKEN)].map((m) => ({ s: m.index, e: m.index + m[0].length, st: stemTok(m[0]) }));
  const free = (a, b) => {
    for (let k = a; k < b; k++) if (owner[k]) return false;
    return true;
  };
  const added = [];
  for (let i = 0; i < toks.length; i++) {
    const a = toks[i],
      b = toks[i + 1];
    if (b && /^[  ]$/u.test(text.slice(a.e, b.s)) && idx.full.has(a.st + " " + b.st) && free(a.s, b.e)) {
      owner.fill(1, a.s, b.e);
      added.push({
        start: a.s,
        end: b.e,
        label: "PERSON_NAME",
        text: text.slice(a.s, b.e),
        score: 0.5,
        propagated: true,
      });
      i++;
      continue;
    }
    if (idx.single.has(a.st) && free(a.s, a.e)) {
      owner.fill(1, a.s, a.e);
      added.push({
        start: a.s,
        end: a.e,
        label: "PERSON_NAME",
        text: text.slice(a.s, a.e),
        score: 0.5,
        propagated: true,
      });
    }
  }
  return added.length ? [...spans, ...added].sort((x, y) => x.start - y.start) : spans;
}

// ---------------------------------------------------------------------------------------------------------------
// per-document evaluation
// ---------------------------------------------------------------------------------------------------------------
function newAcc() {
  return { n: 0, found: 0, typed: 0, exact: 0, touched: 0, half: 0 };
}
function addAcc(acc, key, r) {
  const a = (acc[key] ??= newAcc());
  a.n++;
  a.found += r.found;
  a.typed += r.typed;
  a.exact += r.exact;
  a.touched += r.cov > 0 ? 1 : 0;
  a.half += r.tot > 0 && r.cov >= 0.5 * r.tot ? 1 : 0;
}
function newPrec() {
  return { spans: 0, tp: 0, decoy: 0, unknown: 0, neutral: 0, unaligned: 0, chars: 0, charsIn: 0 };
}

/** Evaluates one span list against one document's GT. Returns per-mention results and per-span classes. */
function evalDoc(gt, al, spans, srcLen) {
  const labelAt = new Int16Array(srcLen).fill(-1);
  for (const s of spans) labelAt.fill(LIDX.get(s.label), s.start, s.end);
  const mres = [];
  for (let mi = 0; mi < gt.mentions.length; mi++) {
    const m = gt.mentions[mi];
    const a0 = lowerBound(al.A.pos, m.start),
      a1 = lowerBound(al.A.pos, m.end);
    const want = LIDX.get(m.label),
      wantG = LABEL_GROUP[m.label];
    let tot = 0,
      cov = 0,
      covG = 0,
      covE = 0,
      aligned = 0;
    for (let k = a0; k < a1; k++) {
      tot++;
      const sp = al.gtToSrc[al.A.pos[k]];
      if (sp < 0) continue;
      aligned++;
      const l = labelAt[sp];
      if (l < 0) continue;
      cov++;
      if (GROUP_IDX[l] === wantG) covG++;
      if (l === want) covE++;
    }
    mres.push({
      mi,
      tot,
      aligned,
      cov,
      found: tot > 0 && cov >= 0.9 * tot ? 1 : 0,
      typed: tot > 0 && covG >= 0.9 * tot ? 1 : 0,
      exact: tot > 0 && covE >= 0.9 * tot ? 1 : 0,
    });
  }
  // span classification
  const gtLen = gt.plainText.length;
  const mentionAt = new Int32Array(gtLen).fill(-1);
  gt.mentions.forEach((m, i) => mentionAt.fill(i, m.start, m.end));
  const decoyAt = new Int32Array(gtLen).fill(-1);
  gt.decoys.forEach((d, i) => {
    if (d.start != null) decoyAt.fill(i, d.start, d.end);
  });
  const sres = [];
  for (const s of spans) {
    const b0 = lowerBound(al.B.pos, s.start),
      b1 = lowerBound(al.B.pos, s.end);
    let chars = 0,
      inM = 0,
      inD = 0,
      mapped = 0,
      decoyIdx = -1,
      mentionIdx = -1;
    for (let k = b0; k < b1; k++) {
      chars++;
      const g = al.srcToGt[al.B.pos[k]];
      if (g < 0) continue;
      mapped++;
      if (mentionAt[g] >= 0) {
        inM++;
        if (mentionIdx < 0) mentionIdx = mentionAt[g];
      } else if (decoyAt[g] >= 0) {
        inD++;
        if (decoyIdx < 0) decoyIdx = decoyAt[g];
      }
    }
    let cls;
    if (!mapped) cls = "unaligned";
    else if (inM) cls = "tp";
    else if (s.label === "PERSON_ROLE_OR_TITLE") cls = "neutral";
    else if (inD) cls = "decoy";
    else cls = "unknown";
    sres.push({ cls, chars: mapped, inM, decoyIdx, mentionIdx });
  }
  return { mres, sres };
}

// ---------------------------------------------------------------------------------------------------------------
// load runs
// ---------------------------------------------------------------------------------------------------------------
const RUNS = [
  ["gt", "page"],
  ["ext", "page"],
  ["gt", "doc"],
].filter(([s, m]) => existsSync(join(CACHE, `${s}-${m}`)));
const gtCache = new Map();
const loadGt = (id) => {
  if (!gtCache.has(id)) gtCache.set(id, JSON.parse(readFileSync(join(CORPUS, docById.get(id).gt), "utf8")));
  return gtCache.get(id);
};

const SYSTEMS = [
  "model",
  "rules",
  "model+cite",
  "model+rules",
  "model+rules+cite",
  "model+propDoc",
  "model+rules+cite+propDoc",
  "model+rules+cite+propColl",
  "model+rules+cite+propColl-guarded",
  "model+rules+cite+propColl-guarded+stem",
];

const results = { generatedAt: new Date().toISOString(), runs: {} };
const mdOut = [];
const t0 = performance.now();

for (const [source, mode] of RUNS) {
  const runKey = `${source}-${mode}`;
  const ids = manifest.documents.map((d) => d.id).filter((id) => existsSync(cachePath(source, mode, id)));
  log(`\n=== run ${runKey}: ${ids.length} documents`);
  // 1. load + build system span lists
  const docsData = [];
  for (const id of ids) {
    const run = JSON.parse(readFileSync(cachePath(source, mode, id), "utf8"));
    const gt = loadGt(id);
    const al = buildAlignment(gt.plainText, run.text, source === "gt");
    const model = run.spans.map((s) => ({ ...s, text: run.text.slice(s.start, s.end) }));
    const tr = performance.now();
    const rules = detectRules(run.text);
    const cites = findNonPersonalRanges(run.text);
    const rulesMs = performance.now() - tr;
    const blockRanges = cites;
    const sys = {
      model,
      rules,
      "model+cite": mergeSpans(model, [], { suppress: cites }),
      "model+rules": mergeSpans(model, rules),
      "model+rules+cite": mergeSpans(model, rules, { suppress: cites }),
    };
    sys["model+propDoc"] = propagate(run.text, model, formsOf(model));
    sys["model+rules+cite+propDoc"] = propagate(run.text, sys["model+rules+cite"], formsOf(sys["model+rules+cite"]), {
      block: blockRanges,
    });
    docsData.push({ id, d: docById.get(id), run, gt, al, sys, rulesMs, blockRanges });
  }
  // collection-level propagation (forms from every document of the same collection)
  const byColl = new Map();
  for (const x of docsData) (byColl.get(x.d.collection) ?? byColl.set(x.d.collection, []).get(x.d.collection)).push(x);
  const tp0 = performance.now();
  for (const [, xs] of byColl) {
    const naive = new Map(),
      guarded = new Map(),
      names = { full: new Set(), single: new Set() };
    for (const x of xs) {
      formsOf(x.sys["model+rules+cite"], naive);
      formsOf(x.sys["model+rules+cite"], guarded, { guarded: true });
    }
    const before = new Set(guarded.keys());
    dropCommonWords(
      guarded,
      xs.map((x) => x.run.text),
    );
    const common = new Set([...before].filter((f) => !guarded.has(f)));
    for (const x of xs) nameIndexOf(x.sys["model+rules+cite"], names, (f) => common.has(f));
    for (const x of xs) {
      x.sys["model+rules+cite+propColl"] = propagate(x.run.text, x.sys["model+rules+cite"], naive, {
        block: x.blockRanges,
      });
      x.sys["model+rules+cite+propColl-guarded"] = propagate(x.run.text, x.sys["model+rules+cite"], guarded, {
        guarded: true,
        block: x.blockRanges,
      });
      x.sys["model+rules+cite+propColl-guarded+stem"] = propagateStem(
        x.run.text,
        x.sys["model+rules+cite+propColl-guarded"],
        names,
        x.blockRanges,
      );
    }
  }
  const propMs = performance.now() - tp0;

  // 2. evaluate
  const runRes = { documents: ids.length, systems: {} };
  for (const sysName of SYSTEMS) {
    for (const [fname, excl] of Object.entries(FILTERS)) {
      const key = `${sysName}|${fname}`;
      const R = {
        recall: {},
        byDoc: {},
        byLabel: {},
        byLang: {},
        byDocType: {},
        byCollection: {},
        byPart: {},
        byFormat: {},
        byGenerator: {},
        byValidity: {},
        byHyphenated: {},
        byRole: {},
        prec: newPrec(),
        precByLabel: {},
        precByCollection: {},
        imageOnly: newAcc(),
        misses: [],
        fps: [],
      };
      for (const x of docsData) {
        const spans = excl ? x.sys[sysName].filter((s) => !excl.has(s.label)) : x.sys[sysName];
        const { mres, sres } = evalDoc(x.gt, x.al, spans, x.run.text.length);
        for (const r of mres) {
          const m = x.gt.mentions[r.mi];
          if (m.part === "image-only") {
            addAcc(R, "imageOnly", r);
            continue;
          }
          addAcc(R.recall, "all", r);
          addAcc(R.recall, m.core ? "core" : "optional", r);
          if (m.core) addAcc(R.recall, x.d.collection === "scale" ? "core-scale" : "core-nonscale", r);
          if (m.core) {
            addAcc(R.byLabel, m.label, r);
            addAcc(R.byDoc, x.id, r);
            addAcc(R.byLang, x.d.lang, r);
            addAcc(R.byDocType, x.d.docType, r);
            addAcc(R.byCollection, x.d.collection, r);
            addAcc(R.byPart, m.part, r);
            addAcc(R.byFormat, x.d.format, r);
            addAcc(R.byGenerator, x.d.generator, r);
            if (m.valid !== undefined) addAcc(R.byValidity, m.valid ? "valid" : "invalid", r);
            if (m.hyphenatedInPdf) addAcc(R.byHyphenated, "hyphenated", r);
            const role = entityById.get(m.entityId)?.meta?.role;
            if (m.label === "PERSON_NAME") addAcc(R.byRole, role ?? "party/other", r);
            if (!r.found && R.misses.length < 20000)
              R.misses.push({
                doc: x.id,
                label: m.label,
                text: m.text,
                part: m.part,
                coverage: r.tot ? r.cov / r.tot : 0,
                aligned: r.tot ? r.aligned / r.tot : 0,
                ctx: normWs(x.gt.plainText.slice(Math.max(0, m.start - 40), m.start)),
              });
          } else addAcc(R.byLabel, m.label + " (optional)", r);
        }
        sres.forEach((c, i) => {
          const s = spans[i];
          const P = R.prec;
          const PL = (R.precByLabel[s.label] ??= newPrec());
          const PC = (R.precByCollection[x.d.collection] ??= newPrec());
          const PR = s.rule ? ((R.precByRule ??= {})[s.rule] ??= newPrec()) : null;
          for (const p of [P, PL, PC, PR]) {
            if (!p) continue;
            p.spans++;
            p[c.cls]++;
            if (c.cls !== "neutral") {
              p.chars += c.chars;
              p.charsIn += c.inM;
            }
          }
          if ((c.cls === "unknown" || c.cls === "decoy") && R.fps.length < 20000)
            R.fps.push({
              doc: x.id,
              label: s.label,
              text: s.text,
              cls: c.cls,
              kind: c.decoyIdx >= 0 ? x.gt.decoys[c.decoyIdx].kind : null,
              propagated: !!s.propagated,
            });
        });
      }
      runRes.systems[key] = R;
    }
  }
  runRes.rulesMsTotal = docsData.reduce((a, x) => a + x.rulesMs, 0);
  runRes.propagationMsTotal = propMs;
  runRes.chars = docsData.reduce((a, x) => a + x.run.text.length, 0);
  runRes.alignedMentionChars = (() => {
    let t = 0,
      a = 0;
    for (const x of docsData)
      for (const m of x.gt.mentions) {
        if (m.part === "image-only") continue;
        for (let i = m.start; i < m.end; i++)
          if (isAlnumChar(x.gt.plainText[i])) {
            t++;
            if (x.al.gtToSrc[i] >= 0) a++;
          }
      }
    return pct(a, t);
  })();
  runRes.inference = (() => {
    const s = { chars: 0, contentTokens: 0, calls: 0, positions: 0, modelMs: 0, wallMs: 0 };
    for (const x of docsData) for (const k of Object.keys(s)) s[k] += x.run.stats[k] ?? 0;
    return s;
  })();
  results.runs[runKey] = runRes;
}

// ---------------------------------------------------------------------------------------------------------------
// summaries
// ---------------------------------------------------------------------------------------------------------------
const rate = (a) =>
  a && a.n
    ? {
        n: a.n,
        found: pct(a.found, a.n),
        typed: pct(a.typed, a.n),
        exact: pct(a.exact, a.n),
        half: pct(a.half, a.n),
        touched: pct(a.touched, a.n),
      }
    : null;
const precOf = (p) => ({
  spans: p.spans,
  tp: p.tp,
  decoy: p.decoy,
  unknown: p.unknown,
  neutral: p.neutral,
  unaligned: p.unaligned,
  spanPrecision: pct(p.tp, p.tp + p.decoy + p.unknown),
  charPrecision: pct(p.charsIn, p.chars),
});
const summary = {};
for (const [runKey, rr] of Object.entries(results.runs)) {
  summary[runKey] = {};
  for (const [key, R] of Object.entries(rr.systems)) {
    summary[runKey][key] = {
      coreRecall: rate(R.recall.core),
      coreRecallNonScale: rate(R.recall["core-nonscale"]),
      coreRecallScale: rate(R.recall["core-scale"]),
      optionalRecall: rate(R.recall.optional),
      precisionNonScale: precOf(
        Object.entries(R.precByCollection)
          .filter(([k]) => k !== "scale")
          .reduce((a, [, p]) => {
            for (const kk of Object.keys(a)) a[kk] += p[kk];
            return a;
          }, newPrec()),
      ),
      allRecall: rate(R.recall.all),
      imageOnly: rate(R.imageOnly),
      precision: precOf(R.prec),
    };
  }
}

// top misses / FPs
function topBy(list, keyFn, n = 30) {
  const m = new Map();
  for (const x of list) {
    const k = keyFn(x);
    const e = m.get(k) ?? { key: k, count: 0, docs: new Set(), example: x };
    e.count++;
    e.docs.add(x.doc);
    m.set(k, e);
  }
  return [...m.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, n)
    .map((e) => ({ ...e, docs: e.docs.size }));
}

const breakdown = (R) =>
  Object.fromEntries(
    [
      "byDoc",
      "byLabel",
      "byLang",
      "byDocType",
      "byCollection",
      "byPart",
      "byFormat",
      "byGenerator",
      "byValidity",
      "byHyphenated",
      "byRole",
    ].map((k) => [
      k,
      Object.fromEntries(
        Object.entries(R[k])
          .sort((a, b) => b[1].n - a[1].n)
          .map(([kk, v]) => [kk, rate(v)]),
      ),
    ]),
  );

const MAIN = [
  "rules|all",
  "model|all",
  "model|core",
  "model+rules+cite+propColl-guarded+stem|core",
  "model+rules+cite|all",
  "model+rules+cite+propDoc|all",
  "model+rules+cite+propColl|all",
  "model+rules+cite+propColl-guarded|all",
  "model+rules+cite+propColl-guarded+stem|all",
];
const json = { generatedAt: results.generatedAt, method: "see bench/accuracy/evaluate.mjs header", runs: {} };
for (const [runKey, rr] of Object.entries(results.runs)) {
  const J = (json.runs[runKey] = {
    documents: rr.documents,
    chars: rr.chars,
    alignedMentionCharsPct: rr.alignedMentionChars,
    inference: rr.inference,
    rulesMsTotal: Math.round(rr.rulesMsTotal),
    propagationMsTotal: Math.round(rr.propagationMsTotal),
    summary: summary[runKey],
    detail: {},
  });
  for (const key of MAIN) {
    const R = rr.systems[key];
    if (!R) continue;
    J.detail[key] = {
      ...breakdown(R),
      precisionByLabel: Object.fromEntries(
        Object.entries(R.precByLabel)
          .sort((a, b) => b[1].spans - a[1].spans)
          .map(([k, v]) => [k, precOf(v)]),
      ),
      precisionByCollection: Object.fromEntries(Object.entries(R.precByCollection).map(([k, v]) => [k, precOf(v)])),
      ...(R.precByRule
        ? {
            precisionByRule: Object.fromEntries(
              Object.entries(R.precByRule)
                .sort((a, b) => b[1].spans - a[1].spans)
                .map(([k, v]) => [k, precOf(v)]),
            ),
          }
        : {}),
      topMisses: topBy(R.misses, (x) => `${x.label} | ${normWs(x.text)}`).map((e) => ({
        label: e.example.label,
        text: normWs(e.example.text),
        count: e.count,
        docs: e.docs,
        part: e.example.part,
        coverage: Math.round(e.example.coverage * 100),
        ctx: e.example.ctx,
      })),
      missesByLabel: Object.fromEntries(topBy(R.misses, (x) => x.label, 40).map((e) => [e.key, e.count])),
      topFalsePositives: topBy(
        R.fps,
        (x) => `${x.cls}${x.kind ? ":" + x.kind : ""} | ${x.label} | ${normWs(x.text)}`,
      ).map((e) => ({
        cls: e.example.cls,
        kind: e.example.kind,
        label: e.example.label,
        text: normWs(e.example.text),
        count: e.count,
        docs: e.docs,
        propagated: e.example.propagated,
      })),
      fpByLabel: Object.fromEntries(
        topBy(R.fps, (x) => `${x.cls}${x.kind ? ":" + x.kind : ""} | ${x.label}`, 40).map((e) => [e.key, e.count]),
      ),
    };
  }
}

// headline: the systems compared in research/accuracy.md (extracted text, page by page)
{
  const pick = (run, key) => {
    const v = summary[run]?.[key];
    return v
      ? {
          coreFound: v.coreRecall.found,
          coreTyped: v.coreRecall.typed,
          nonScaleCoreFound: v.coreRecallNonScale?.found,
          nonScaleCoreTyped: v.coreRecallNonScale?.typed,
          optionalFound: v.optionalRecall?.found,
          spanPrecision: v.precision.spanPrecision,
          decoyFP: v.precision.decoy,
          unknownFP: v.precision.unknown,
          spans: v.precision.spans,
        }
      : null;
  };
  json.headline = {
    note: "core-mention masking recall (>=90% of letters/digits covered), extracted text, page-by-page; best = model+rules+cite+propColl-guarded+stem",
    ext: {},
    gt: {},
  };
  for (const key of [
    "model|all",
    "model|no-date-amount",
    "rules|all",
    "model+cite|all",
    "model+rules|all",
    "model+rules+cite|all",
    "model+rules+cite+propDoc|all",
    "model+rules+cite+propColl|all",
    "model+rules+cite+propColl-guarded|all",
    "model+rules+cite+propColl-guarded+stem|all",
    "model+rules+cite+propColl-guarded+stem|no-date-amount",
    "model+rules+cite+propColl-guarded+stem|core",
  ]) {
    json.headline.ext[key] = pick("ext-page", key);
    json.headline.gt[key] = pick("gt-page", key);
  }
}

// per-page vs whole-doc: same docs
if (results.runs["gt-doc"] && results.runs["gt-page"]) {
  // recompute both on the gt-doc document subset
  const ids = manifest.documents.map((d) => d.id).filter((id) => existsSync(cachePath("gt", "doc", id)));
  const cmp = {};
  for (const mode of ["page", "doc"]) {
    const acc = { all: newAcc(), core: newAcc() };
    const P = newPrec();
    const byLabel = {};
    for (const id of ids) {
      const run = JSON.parse(readFileSync(cachePath("gt", mode, id), "utf8"));
      const gt = loadGt(id);
      const al = buildAlignment(gt.plainText, run.text, true);
      const { mres, sres } = evalDoc(gt, al, run.spans, run.text.length);
      for (const r of mres) {
        const m = gt.mentions[r.mi];
        if (m.part === "image-only") continue;
        addAcc(acc, "all", r);
        if (m.core) {
          addAcc(acc, "core", r);
          addAcc(byLabel, m.label, r);
        }
      }
      for (const c of sres) {
        P.spans++;
        P[c.cls]++;
        if (c.cls !== "neutral") {
          P.chars += c.chars;
          P.charsIn += c.inM;
        }
      }
    }
    cmp[mode] = {
      documents: ids.length,
      coreRecall: rate(acc.core),
      allRecall: rate(acc.all),
      precision: precOf(P),
      byLabel: Object.fromEntries(Object.entries(byLabel).map(([k, v]) => [k, rate(v)])),
    };
  }
  json.pageVsDocument = cmp;
}

// model score thresholds (decoder tweak check): drop model spans with score < t
{
  const th = {};
  for (const runKey of ["gt-page", "ext-page"]) {
    if (!results.runs[runKey]) continue;
    th[runKey] = {};
    const ids = manifest.documents
      .map((d) => d.id)
      .filter((id) => existsSync(cachePath(runKey.split("-")[0], "page", id)));
    const loaded = ids.map((id) => {
      const run = JSON.parse(readFileSync(cachePath(runKey.split("-")[0], "page", id), "utf8"));
      const gt = loadGt(id);
      return { run, gt, al: buildAlignment(gt.plainText, run.text, runKey.startsWith("gt")) };
    });
    for (const t of [0, 0.5, 0.6, 0.7, 0.8, 0.9]) {
      const acc = {};
      const P = newPrec();
      for (const x of loaded) {
        const spans = x.run.spans.filter((s) => s.score >= t);
        const { mres, sres } = evalDoc(x.gt, x.al, spans, x.run.text.length);
        for (const r of mres) {
          const m = x.gt.mentions[r.mi];
          if (m.part !== "image-only" && m.core) addAcc(acc, "core", r);
        }
        for (const c of sres) {
          P.spans++;
          P[c.cls]++;
        }
      }
      th[runKey][t] = {
        coreFound: rate(acc.core).found,
        spanPrecision: pct(P.tp, P.tp + P.decoy + P.unknown),
        spans: P.spans,
      };
    }
  }
  json.modelScoreThresholds = th;
}

mkdirSync(dirname(OUT_JSON), { recursive: true });
// keep the side measurements written by throughput.mjs / parity.mjs
if (existsSync(OUT_JSON)) {
  try {
    const old = JSON.parse(readFileSync(OUT_JSON, "utf8"));
    for (const k of ["throughputNode", "parityBrowser"]) if (old[k]) json[k] = old[k];
  } catch {}
}
writeFileSync(OUT_JSON, JSON.stringify(json, null, 1));
log(`\nwrote ${OUT_JSON} in ${((performance.now() - t0) / 1000).toFixed(1)} s`);

// ---------------------------------------------------------------------------------------------------------------
// markdown tables (printed + saved, pasted into research/accuracy.md)
// ---------------------------------------------------------------------------------------------------------------
const md = (s = "") => {
  mdOut.push(s);
};
const f = (x) => (x === null || x === undefined ? "–" : String(x));
for (const [runKey, S] of Object.entries(summary)) {
  md(`\n### ${runKey} (${results.runs[runKey].documents} documents)\n`);
  md(
    "| system | labels | core found | core typed | core exact | non-scale core found | non-scale typed | optional found | span prec. | non-scale span prec. | char prec. | spans | decoy FP | unknown FP |",
  );
  md("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const [key, v] of Object.entries(S)) {
    const [sys, fl] = key.split("|");
    md(
      `| ${sys} | ${fl} | ${f(v.coreRecall?.found)} | ${f(v.coreRecall?.typed)} | ${f(v.coreRecall?.exact)} | ${f(v.coreRecallNonScale?.found)} | ${f(v.coreRecallNonScale?.typed)} | ${f(v.optionalRecall?.found)} | ${f(v.precision.spanPrecision)} | ${f(v.precisionNonScale.spanPrecision)} | ${f(v.precision.charPrecision)} | ${v.precision.spans} | ${v.precision.decoy} | ${v.precision.unknown} |`,
    );
  }
}
for (const [runKey, J] of Object.entries(json.runs)) {
  const A = J.detail["model|all"],
    B = J.detail["model+rules+cite+propColl-guarded+stem|all"];
  if (!A || !B) continue;
  md(`\n### ${runKey}: core recall by label (model -> model+rules+cite+propColl-guarded+stem)\n`);
  md("| label | n | model found | model typed | best found | best typed |");
  md("|---|---|---|---|---|---|");
  for (const [k, v] of Object.entries(A.byLabel)) {
    const w = B.byLabel[k];
    md(`| ${k} | ${v.n} | ${v.found} | ${v.typed} | ${w?.found} | ${w?.typed} |`);
  }
  for (const dim of [
    "byLang",
    "byDocType",
    "byCollection",
    "byPart",
    "byGenerator",
    "byValidity",
    "byRole",
    "byHyphenated",
  ]) {
    md(`\n#### ${runKey} ${dim}\n`);
    md("| value | n | model found | model typed | best found | best typed |");
    md("|---|---|---|---|---|---|");
    for (const [k, v] of Object.entries(A[dim])) {
      const w = B[dim][k];
      md(`| ${k} | ${v.n} | ${v.found} | ${v.typed} | ${w?.found} | ${w?.typed} |`);
    }
  }
  md(`\n#### ${runKey} precision by predicted label (model)\n`);
  md("| label | spans | TP | decoy | unknown | span prec. |");
  md("|---|---|---|---|---|---|");
  for (const [k, v] of Object.entries(A.precisionByLabel))
    md(`| ${k} | ${v.spans} | ${v.tp} | ${v.decoy} | ${v.unknown} | ${v.spanPrecision} |`);
  md(`\n#### ${runKey} top misses (model)\n`);
  for (const e of A.topMisses.slice(0, 25))
    md(`- ${e.count}x [${e.label}] "${e.text}" (${e.docs} docs, part ${e.part}, cov ${e.coverage}%) ctx: …${e.ctx}`);
  md(`\n#### ${runKey} top misses (best)\n`);
  for (const e of B.topMisses.slice(0, 25))
    md(`- ${e.count}x [${e.label}] "${e.text}" (${e.docs} docs, part ${e.part}, cov ${e.coverage}%) ctx: …${e.ctx}`);
  md(`\n#### ${runKey} top false positives (model)\n`);
  for (const e of A.topFalsePositives.slice(0, 30))
    md(`- ${e.count}x ${e.cls}${e.kind ? ":" + e.kind : ""} [${e.label}] "${e.text}" (${e.docs} docs)`);
  md(`\n#### ${runKey} top false positives (best)\n`);
  for (const e of B.topFalsePositives.slice(0, 30))
    md(
      `- ${e.count}x ${e.cls}${e.kind ? ":" + e.kind : ""} [${e.label}] "${e.text}" (${e.docs} docs${e.propagated ? ", propagated" : ""})`,
    );
}
if (json.pageVsDocument) {
  md(`\n### per-page vs whole-document (GT text, model only, ${json.pageVsDocument.page.documents} documents)\n`);
  md("| mode | core found | core typed | all found | span prec. | spans |");
  md("|---|---|---|---|---|---|");
  for (const [k, v] of Object.entries(json.pageVsDocument))
    md(
      `| ${k} | ${v.coreRecall.found} | ${v.coreRecall.typed} | ${v.allRecall.found} | ${v.precision.spanPrecision} | ${v.precision.spans} |`,
    );
}
writeFileSync(OUT_MD, mdOut.join("\n"));
log(mdOut.slice(0, 60).join("\n"));
log(`\nmarkdown tables: ${OUT_MD}`);
