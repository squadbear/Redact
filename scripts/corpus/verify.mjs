#!/usr/bin/env node
// Corpus self-check.
//  1. validates GT (offsets, page numbers, labels, entity ids, checksum flags)
//  2. extracts text from every PDF (pdfjs-dist legacy build) and DOCX (fflate + regex over all XML parts incl.
//     headers/footers/footnotes/comments/tracked changes/core.xml) and reports, per doc, the fraction of
//     non-image-only mention texts found in the extracted text (whitespace-normalized; PDFs also de-hyphenated),
//     plus page-level coverage for PDFs (mention found on its GT page)
//  3. checks actual PDF page counts vs manifest; image-only pages must have no text layer
// Usage: node scripts/corpus/verify.mjs [--json=<out.json>] [--quiet]
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { VALIDATORS } from "./ids.mjs";

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? true];
  }),
);
const ROOT = resolve(import.meta.dirname, "..", "..");
const OUT = args.out ? resolve(args.out) : resolve(ROOT, "tests/corpus/out");
const manifest = JSON.parse(readFileSync(join(OUT, "manifest.json"), "utf8"));
const LABELS = new Set(
  [
    ...readFileSync(resolve(ROOT, "src/core/types.ts"), "utf8")
      .match(/PII_LABELS = \[([\s\S]*?)\] as const/)[1]
      .matchAll(/"([A-Z_]+)"/g),
  ].map((m) => m[1]),
);
const PARTS = new Set([
  "body",
  "header",
  "footer",
  "footnote",
  "comment",
  "tracked-insert",
  "tracked-delete",
  "textbox",
  "table",
  "metadata",
  "image-only",
]);
const entities = new Map(manifest.entities.map((e) => [e.entityId, e]));

const norm = (s) => s.normalize("NFKC").replace(/­/g, "").replace(/[   ]/g, " ").replace(/\s+/g, " ").trim();
const strip = (s) => s.normalize("NFKC").replace(/­/g, "").replace(/\s+/g, "");
// A hyphen at a line end is either soft hyphenation ("Kowal-|skiego" → remove it) or a real hyphen that happened to
// fall at the line end ("Wiśniewska-|Sobczak", "61-|309" → keep it). Both readings are produced; a mention matches either.
const dehyph = (s) => s.replace(/(\p{L})-[ \t]*\n[ \t]*(\p{L})/gu, "$1$2").replace(/-[ \t]*\n[ \t]*/g, "-");
const keephyph = (s) => s.replace(/-[ \t]*\n[ \t]*/g, "-");
const decodeXml = (s) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&");

async function pdfText(buf) {
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf),
    verbosity: 0,
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
  });
  const doc = await task.promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    let s = "";
    for (const it of tc.items) {
      if (!("str" in it)) continue;
      s += it.str;
      s += it.hasEOL ? "\n" : "";
    }
    pages.push(s);
    page.cleanup();
  }
  const meta = await doc.getMetadata().catch(() => ({ info: {} }));
  const info = meta.info ?? {};
  await task.destroy();
  return { pages, meta: [info.Author, info.Title, info.Subject, info.Keywords].filter(Boolean).join("\n") };
}

function docxText(buf) {
  const files = unzipSync(new Uint8Array(buf));
  const parts = Object.keys(files).filter(
    (f) =>
      /^word\/(document|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/.test(f) || f === "docProps/core.xml",
  );
  let out = "";
  for (const f of parts.sort()) {
    const xml = strFromU8(files[f]);
    if (f === "docProps/core.xml") {
      for (const m of xml.matchAll(/<(dc:creator|cp:lastModifiedBy|dc:title|dc:description)>([^<]*)</g))
        out += "\n" + decodeXml(m[2]);
      continue;
    }
    for (const m of xml.matchAll(
      /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:delText(?:\s[^>]*)?>([^<]*)<\/w:delText>|<\/w:p>|<w:tab\/>|<w:br\/>|w:author="([^"]*)"/g,
    )) {
      if (m[1] != null) out += decodeXml(m[1]);
      else if (m[2] != null) out += decodeXml(m[2]);
      else if (m[3] != null) out += "\n" + decodeXml(m[3]) + "\n";
      else if (m[0] === "<w:tab/>") out += "\t";
      else out += "\n";
    }
    out += "\n";
  }
  return out;
}

// ---- GT completeness lint: PII-looking strings / known entity surface forms that no mention or decoy covers ----
const MONTHS =
  "stycznia|lutego|marca|kwietnia|maja|czerwca|lipca|sierpnia|września|października|listopada|grudnia|January|February|March|April|May|June|July|August|September|October|November|December|Januar|Februar|März|Juni|Juli|Oktober|Dezember";
const LINT = [
  ["date", new RegExp(`\\b\\d{1,2}\\.? (?:${MONTHS}) \\d{4}`, "gu")],
  ["date", /\b\d{2}\.\d{2}\.\d{4}\b/g],
  ["date", /\b\d{4}-\d{2}-\d{2}\b/g],
  [
    "month-year",
    /(?<![\p{L}])(?:styczeń|stycznia|styczniu|luty|lutego|lutym|marzec|marca|marcu|kwiecień|kwietnia|kwietniu|maj|maja|maju|czerwiec|czerwca|czerwcu|lipiec|lipca|lipcu|sierpień|sierpnia|sierpniu|wrzesień|września|wrześniu|październik|października|październiku|listopad|listopada|listopadzie|grudzień|grudnia|grudniu) \d{4}/gu,
  ],
  ["time", /\b\d{1,2}:\d{2}\b/g],
  ["email", /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
  ["pesel-like", /(?<!\d)\d{11}(?!\d)/g],
  ["nip-like", /\b\d{3}-\d{3}-\d{2}-\d{2}\b/g],
  ["iban-like", /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}\b/g],
  ["amount", /\d[\d .]*,\d{2} ?(?:zł|PLN|EUR|€)/g],
  ["amount", /£[\d,]+\.\d{2}/g],
  ["phone", /\+\d{2}[\d ]{8,}\d/g],
  ["url", /(?:https?:\/\/|www\.)[^\s,;)]+/g],
];
const FORMS = manifest.entities
  .filter((e) => ["PERSON_NAME", "ORGANIZATION_NAME", "POSTAL_ADDRESS", "LOCATION"].includes(e.label))
  .flatMap((e) => e.forms.filter((f) => f.length >= 4).map((f) => [e.label, f]));
const formRe = FORMS.length
  ? new RegExp(
      `(?<![\\p{L}\\p{N}])(?:${[...new Set(FORMS.map(([, f]) => f))]
        .sort((a, b) => b.length - a.length)
        .map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("|")})(?![\\p{L}\\p{N}])`,
      "gu",
    )
  : null;
function lint(gt) {
  const cov = new Uint8Array(gt.plainText.length);
  for (const x of [...gt.mentions, ...gt.decoys]) if (x.start != null) cov.fill(1, x.start, x.end);
  const hits = [];
  const check = (kind, m) => {
    let c = false;
    for (let i = m.index; i < m.index + m[0].length; i++)
      if (cov[i]) {
        c = true;
        break;
      }
    if (!c) hits.push(`${kind}:${m[0]}`);
  };
  for (const [kind, re] of LINT) for (const m of gt.plainText.matchAll(re)) check(kind, m);
  if (formRe && gt.plainText.length < 400000) for (const m of gt.plainText.matchAll(formRe)) check("entity-form", m);
  return hits;
}
const lintRows = [];

const problems = [];
const rows = [];
const tot = { mentions: 0, checked: 0, found: 0, foundStrip: 0, pageFound: 0, pageChecked: 0, imageOnly: 0 };
for (const d of manifest.documents) {
  const gt = JSON.parse(readFileSync(join(OUT, d.gt), "utf8"));
  const p = (msg) => problems.push(`${d.id}: ${msg}`);
  // ---- 1. GT validation
  if (gt.id !== d.id) p("gt.id mismatch");
  const nPagesText = gt.plainText.split("\f").length;
  if (nPagesText !== d.pages) p(`plainText has ${nPagesText} pages, manifest ${d.pages}`);
  if (gt.plainText.length !== d.chars) p("chars mismatch");
  for (const m of gt.mentions) {
    if (gt.plainText.slice(m.start, m.end) !== m.text) p(`offset mismatch ${JSON.stringify(m)}`);
    const pg = 1 + (gt.plainText.slice(0, m.start).match(/\f/g)?.length ?? 0);
    if (pg !== m.page) p(`page mismatch ${m.text} ${pg} vs ${m.page}`);
    if (!LABELS.has(m.label)) p(`bad label ${m.label}`);
    if (!PARTS.has(m.part)) p(`bad part ${m.part}`);
    if (typeof m.core !== "boolean") p(`core missing ${m.text}`);
    const e = entities.get(m.entityId);
    if (!e) p(`unknown entity ${m.entityId}`);
    else {
      if (!e.forms.includes(m.text)) p(`form not listed ${m.text}`);
      const v =
        VALIDATORS[
          {
            PESEL: "PESEL",
            NIP: "NIP",
            REGON9: "REGON",
            REGON14: "REGON",
            IBAN: "IBAN",
            IDCARD: "IDCARD",
            CARD: "CARD",
            KW: "KW",
            "DE-USTID": "DEVAT",
            "GB-VAT": "GBVAT",
          }[e.meta?.kind]
        ];
      const raw = m.text.replace(/\s/g, "");
      const arg = e.meta?.kind === "IBAN" && /^\d{26}$/.test(raw) ? "PL" + raw : m.text.replace(/^PL(?=\d{10}$)/, "");
      if (v && m.valid !== v(arg)) p(`validity flag wrong for ${m.text}: ${m.valid}`);
    }
  }
  for (const x of gt.decoys)
    if (x.start != null && gt.plainText.slice(x.start, x.end) !== x.text) p(`decoy offset mismatch ${x.text}`);
  // overlapping mentions are not allowed
  const sorted = [...gt.mentions].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i++)
    if (sorted[i].start < sorted[i - 1].end) p(`overlapping mentions ${sorted[i - 1].text} / ${sorted[i].text}`);

  const lh = lint(gt);
  if (lh.length) lintRows.push({ id: d.id, n: lh.length, examples: [...new Set(lh)].slice(0, 12) });
  // ---- 2. extraction coverage
  const buf = readFileSync(join(OUT, d.file));
  let full,
    pages = null;
  if (d.format === "pdf") {
    const r = await pdfText(buf);
    pages = r.pages.map((s) => norm(dehyph(s)) + " \u0000 " + norm(keephyph(s)));
    full = pages.join(" ") + " " + norm(r.meta);
    if (r.pages.length !== d.pages) p(`PDF has ${r.pages.length} pages, manifest says ${d.pages}`);
    const imgPages = new Set(gt.mentions.filter((m) => m.part === "image-only").map((m) => m.page));
    for (const ip of imgPages)
      if ((r.pages[ip - 1] ?? "").trim().length > 0) p(`image-only page ${ip} has a text layer`);
  } else full = norm(docxText(buf));
  const fullStrip = strip(full);
  let checked = 0,
    found = 0,
    foundStrip = 0,
    pageChecked = 0,
    pageFound = 0,
    img = 0;
  const missing = [];
  for (const m of gt.mentions) {
    if (m.part === "image-only") {
      img++;
      continue;
    }
    checked++;
    const t = norm(m.text);
    if (full.includes(t)) {
      found++;
      foundStrip++;
    } else if (fullStrip.includes(strip(m.text))) {
      foundStrip++;
      missing.push(`~${m.text}`);
    } else missing.push(m.text);
    if (pages && m.part !== "metadata") {
      pageChecked++;
      if (strip(pages[m.page - 1] ?? "").includes(strip(m.text))) pageFound++;
    }
  }
  tot.mentions += gt.mentions.length;
  tot.checked += checked;
  tot.found += found;
  tot.foundStrip += foundStrip;
  tot.pageChecked += pageChecked;
  tot.pageFound += pageFound;
  tot.imageOnly += img;
  rows.push({
    id: d.id,
    format: d.format,
    pages: d.pages,
    mentions: gt.mentions.length,
    checked,
    imageOnly: img,
    coverage: checked ? found / checked : 1,
    coverageNoWs: checked ? foundStrip / checked : 1,
    pageCoverage: pageChecked ? pageFound / pageChecked : null,
    missing: missing.slice(0, 8),
  });
}

if (!args.quiet) {
  console.log(
    "id".padEnd(42),
    "fmt ",
    "pages".padStart(5),
    "ment".padStart(6),
    "img".padStart(5),
    " cov(ws)",
    " cov(noWs)",
    " pageCov",
  );
  for (const r of rows) {
    console.log(
      r.id.padEnd(42),
      r.format.padEnd(4),
      String(r.pages).padStart(5),
      String(r.mentions).padStart(6),
      String(r.imageOnly).padStart(5),
      (100 * r.coverage).toFixed(1).padStart(8) + "%",
      (100 * r.coverageNoWs).toFixed(1).padStart(9) + "%",
      r.pageCoverage == null ? "      -" : (100 * r.pageCoverage).toFixed(1).padStart(7) + "%",
      r.missing.length ? " missing: " + r.missing.join(" | ") : "",
    );
  }
}
if (lintRows.length) {
  console.log(
    `\nGT lint – PII-looking text not covered by any mention/decoy (${lintRows.reduce((a, r) => a + r.n, 0)} hits):`,
  );
  for (const r of lintRows) console.log(` ${r.id} (${r.n}): ${r.examples.join(" | ")}`);
}
const summary = {
  lintHits: lintRows.reduce((a, r) => a + r.n, 0),
  documents: rows.length,
  mentions: tot.mentions,
  checked: tot.checked,
  imageOnly: tot.imageOnly,
  coverage: tot.found / tot.checked,
  coverageNoWs: tot.foundStrip / tot.checked,
  pdfPageCoverage: tot.pageFound / tot.pageChecked,
  problems: problems.length,
};
console.log("\nSUMMARY", JSON.stringify(summary));
if (problems.length) {
  console.log(`\n${problems.length} PROBLEMS:`);
  for (const x of problems.slice(0, 60)) console.log(" - " + x);
}
if (args.json) writeFileSync(args.json, JSON.stringify({ summary, rows, problems, lint: lintRows }, null, 1));
process.exitCode = problems.length || summary.coverageNoWs < 0.995 ? 1 : 0;
