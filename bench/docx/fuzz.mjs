#!/usr/bin/env node
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
// Invariant fuzzing of the DOCX extractor + rewriter on many real files.
//
//   node bench/docx/fuzz.mjs [--files=<glob dir or file list>] [--word-templates] [--corpus] [--seed=1] [--json=out.json]
//
// For every file:
//   1. extraction: every segment's XML value decodes to exactly its text (offset map is exact);
//   2. identity rewrite (no replacements, no scrubbing) re-extracts to the same text;
//   3. random replacements (inside single paragraphs of part-backed stories, not crossing deleted/non-deleted text)
//      -> rewrite -> package validates -> re-extracted text of part-backed stories equals the original text with the
//      replacements applied as plain string edits (nothing else changed, nothing left over).
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const ROOT = resolve(import.meta.dirname, "../..");
const { openDocx } = await jiti.import(resolve(ROOT, "src/core/docx/extract.ts"));
const { rewriteDocx } = await jiti.import(resolve(ROOT, "src/core/docx/rewrite.ts"));
const { validateDocxPackage } = await jiti.import(resolve(ROOT, "src/core/docx/validate.ts"));
const { decodeXml } = await jiti.import(resolve(ROOT, "src/core/docx/xml.ts"));
const { applyToString } = await jiti.import(resolve(ROOT, "tests/unit/docx-gt.ts"));

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? true];
  }),
);
const baseSeed = Number(args.seed ?? 1);
let seed = baseSeed;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
/** Per-file seed: results do not depend on which other files are fuzzed. */
const seedFor = (name) => {
  let h = baseSeed;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) & 0x7fffffff;
  return h;
};

function walk(dir, re, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, re, out);
    else if (re.test(n)) out.push(p);
  }
  return out;
}

const files = [];
if (args.corpus || (!args["word-templates"] && !args.files))
  files.push(...walk(resolve(ROOT, "tests/corpus/out/docx"), /\.docx$/));
if (args["word-templates"])
  files.push(...walk("/Applications/Microsoft Word.app/Contents/Resources", /\.(dotx|docx)$/));
if (typeof args.only === "string") files.splice(0, files.length, ...files.filter((f) => f.includes(args.only)));
if (typeof args.files === "string")
  for (const f of args.files.split(","))
    files.push(...(statSync(f).isDirectory() ? walk(f, /\.(docx|dotx|docm)$/) : [f]));

const PART_STORIES = new Set(["body", "header", "footer", "footnotes", "endnotes", "comments", "glossary", "drawing"]);
const partText = (ex) => {
  const ss = ex.stories.filter((s) => PART_STORIES.has(s.kind));
  return ss.length ? ex.text.slice(0, ss[ss.length - 1].end) : "";
};

const results = [];
let failures = 0;
const t0 = Date.now();
for (const file of files) {
  const r = { file: file.replace(ROOT + "/", ""), ok: true, problems: [] };
  seed = seedFor(r.file.replace(/^.*\/Resources\//, ""));
  try {
    const bytes = new Uint8Array(readFileSync(file));
    const doc = await openDocx(bytes);
    const ex = doc.extraction;
    r.chars = ex.text.length;
    r.segments = ex.segments.length;
    r.stats = ex.stats;
    r.warnings = ex.warnings;
    // 1. offset map
    let bad = 0;
    for (const s of ex.segments) {
      if (s.kind === "char") continue;
      const v = decodeXml(doc.parts[s.part].xml.slice(s.xs, s.xe)).replace(/[\t\n\r]/g, " ");
      if (v !== ex.text.slice(s.start, s.end)) bad++;
    }
    if (bad) r.problems.push(`offset map: ${bad} mismatching segments`);
    // 2. identity rewrite
    const id = await rewriteDocx(doc, [], { scrubMetadata: false, removeThumbnail: false });
    const ex1 = (await openDocx(id.bytes)).extraction;
    if (ex1.text !== ex.text) r.problems.push("identity rewrite changed the text");
    const v1 = await validateDocxPackage(id.bytes);
    const v0 = await validateDocxPackage(bytes);
    const newProblems = v1.filter((p) => !v0.includes(p));
    if (newProblems.length) r.problems.push(`identity rewrite package problems: ${newProblems.slice(0, 3).join("; ")}`);
    r.sourcePackageProblems = v0.length;
    // 3. random replacements inside paragraphs, not crossing del/non-del boundaries
    const pt = partText(ex);
    const reps = [];
    let lastEnd = 0;
    const paras = ex.paragraphs.filter((p) => p.end <= pt.length && p.end - p.start >= 3);
    for (const p of paras) {
      if (rnd() > 0.6) continue;
      const len = p.end - p.start;
      const a = p.start + Math.floor(rnd() * (len - 1));
      const b = Math.min(p.end, a + 1 + Math.floor(rnd() * Math.min(40, len)));
      if (a < lastEnd || b <= a) continue;
      // no synthetic text inside, single revision state
      const segsIn = ex.segments.filter((s) => s.start < b && s.end > a);
      let covered = 0;
      for (const s of segsIn) covered += Math.min(b, s.end) - Math.max(a, s.start);
      if (covered !== b - a) continue;
      if (new Set(segsIn.map((s) => s.rev === 2)).size > 1) continue;
      if (!segsIn.some((s) => s.kind !== "char")) continue;
      // separator-sensitive boundary: keep replacement edges word-like
      reps.push({ start: a, end: b, text: rnd() < 0.15 ? "" : `«R${reps.length}»` });
      lastEnd = b;
    }
    r.replacements = reps.length;
    const rw = await rewriteDocx(doc, reps, { scrubMetadata: false, removeThumbnail: false });
    const v2 = await validateDocxPackage(rw.bytes);
    const newProblems2 = v2.filter((p) => !v0.includes(p));
    if (newProblems2.length) r.problems.push(`rewrite package problems: ${newProblems2.slice(0, 3).join("; ")}`);
    const ex2 = (await openDocx(rw.bytes)).extraction;
    const expected = partText({
      ...ex,
      text: applyToString(ex.text, reps),
      stories: ex.stories.map((s) => ({
        ...s,
        end: s.end + reps.filter((x) => x.end <= s.end).reduce((d, x) => d + x.text.length - (x.end - x.start), 0),
      })),
    });
    const got = partText(ex2);
    if (got !== expected) {
      let i = 0;
      while (i < got.length && got[i] === expected[i]) i++;
      // revision separators may legitimately appear/disappear when a replacement creates/removes whitespace at a
      // deleted/non-deleted boundary; normalise them before declaring a failure
      const norm = (s) => s.replace(/; /g, "");
      if (args.debug) {
        const { writeFileSync: w } = await import("node:fs");
        w(args.debug, JSON.stringify({ reps, got, expected, text: ex.text }, null, 1));
      }
      if (norm(got) !== norm(expected))
        r.problems.push(
          `rewrite text mismatch at ${i}: got ${JSON.stringify(got.slice(Math.max(0, i - 30), i + 40))} expected ${JSON.stringify(expected.slice(Math.max(0, i - 30), i + 40))}`,
        );
      else r.separatorOnlyDiffs = true;
    }
  } catch (e) {
    r.problems.push(`exception: ${e.message}`);
  }
  r.ok = r.problems.length === 0;
  if (!r.ok) {
    failures++;
    console.log("FAIL", r.file, r.problems.join(" | "));
  }
  results.push(r);
}
const summary = {
  files: results.length,
  failures,
  ms: Date.now() - t0,
  segments: results.reduce((a, r) => a + (r.segments ?? 0), 0),
  chars: results.reduce((a, r) => a + (r.chars ?? 0), 0),
  replacements: results.reduce((a, r) => a + (r.replacements ?? 0), 0),
  textboxes: results.reduce((a, r) => a + (r.stats?.textboxes ?? 0), 0),
  fields: results.reduce((a, r) => a + (r.stats?.fields ?? 0), 0),
  tables: results.reduce((a, r) => a + (r.stats?.tables ?? 0), 0),
  sourcePackageProblems: results.filter((r) => r.sourcePackageProblems).length,
  warnings: [...new Set(results.flatMap((r) => r.warnings ?? []).map((w) => w.replace(/\d+/g, "N")))],
};
console.log(JSON.stringify(summary, null, 1));
if (args.json) writeFileSync(args.json, JSON.stringify({ summary, results }, null, 1));
process.exit(failures ? 1 : 0);
