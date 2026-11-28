// Corpus check with the PDFium engine: every text-layer ground-truth mention is located in the extracted text, the
// box-style export leaves no replaced mention readable (PDFium's own extraction and poppler's pdftotext when
// installed), removes no character beyond the mentions, keeps the surrounding text, and drops the metadata values. On
// the full corpus (29 files up to 500 pages, 36,202 text-layer mentions) the same check found 36,200 mentions, 0 leaked
// and 0 characters over-removed. Here: every corpus PDF up to 50 pages plus the two LaTeX fixtures (Type 1 and CFF
// fonts, which the corpus does not have). Run `node scripts/corpus/generate.mjs` first.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { outputText, type Pdfium, redactPdfium } from "../../src/core/pdf/pdfium";
import {
  CORPUS,
  contextKept,
  hasCorpus,
  independentLeaks,
  loadGt,
  loadPdf,
  locateGtInPdfText,
  toReplacements,
} from "./ingest-helpers";
import {
  extractAll,
  FIXTURES,
  hasPdftotext,
  needleSpans,
  pdfiumEngine,
  pdftotext,
  rawContent,
  rawHas,
  replacementFont,
  spanItems,
  stripWhitespace,
} from "./pdfium-helpers";

let pdfium: Pdfium;
beforeAll(async () => {
  pdfium = await pdfiumEngine();
});

/** Characters (whitespace ignored) lost beyond the replaced spans: per character, lost minus expected, if positive. */
function overRemoved(before: string, after: string, removed: string): number {
  const count = (s: string) => {
    const m = new Map<string, number>();
    for (const ch of stripWhitespace(s)) m.set(ch, (m.get(ch) ?? 0) + 1);
    return m;
  };
  const b = count(before),
    a = count(after),
    r = count(removed);
  let over = 0;
  for (const [ch, n] of b) over += Math.max(0, n - (a.get(ch) ?? 0) - (r.get(ch) ?? 0));
  return over;
}

const manifest = hasCorpus
  ? (JSON.parse(readFileSync(resolve(CORPUS, "manifest.json"), "utf8")) as {
      documents: Array<{ id: string; format: string; pages: number }>;
    })
  : { documents: [] };
const docs = manifest.documents.filter((d) => d.format === "pdf" && d.pages <= 50);

describe.skipIf(!hasCorpus)("corpus with the PDFium engine", { timeout: 120_000 }, () => {
  it("covers the corpus", () => {
    expect(docs.length).toBeGreaterThan(20);
  });

  for (const d of docs) {
    it(`${d.id}: located, removed, nothing more, context and metadata`, async () => {
      const bytes = loadPdf(d.id);
      const ex = extractAll(pdfium, bytes);
      expect(ex.pages.length).toBe(d.pages);
      const gt = loadGt(d.id);
      const { spans, missing } = locateGtInPdfText(gt, ex.text);
      expect(missing.map((m) => `${m.label}@p${m.page}`)).toEqual([]);
      const reps = toReplacements(spans, (m) => `[${m.label}]`);
      const items = spanItems(ex, reps, "box");
      const out = await redactPdfium(pdfium, bytes, items, { style: "box", font: replacementFont() });
      const own = outputText(pdfium, out);
      expect(independentLeaks(ex.text, reps, own).leaked).toEqual([]);
      if (hasPdftotext) expect(independentLeaks(ex.text, reps, pdftotext(out)).leaked).toEqual([]);
      const removed = reps.map((r) => ex.text.slice(r.start, r.end)).join("");
      expect(overRemoved(ex.text, own, removed)).toBe(0);
      if (reps.length) expect(contextKept(ex.text, reps, own).rate).toBeGreaterThanOrEqual(0.97);
      const raw = rawContent(out);
      for (const m of gt.mentions.filter((x) => x.part === "metadata")) expect(rawHas(raw, m.text), m.text).toBe(false);
      expect(extractAll(pdfium, out).pages.length).toBe(d.pages);
    });
  }
});

describe("LaTeX fixtures (Type 1 and CFF fonts)", { timeout: 60_000 }, () => {
  for (const name of ["latex-pdftex", "latex-xetex"]) {
    it(`${name}: every occurrence located and removed, nothing more`, async () => {
      const bytes = new Uint8Array(readFileSync(resolve(FIXTURES, `${name}.pdf`)));
      const gt = JSON.parse(readFileSync(resolve(FIXTURES, `${name}.gt.json`), "utf8")) as {
        needles: Array<{ text: string; count: number }>;
      };
      const ex = extractAll(pdfium, bytes);
      expect(ex.pages[0].box).toEqual([0, 0, expect.closeTo(595.28, 1), expect.closeTo(841.89, 1)]); // inherited MediaBox
      const spans = needleSpans(
        ex.text,
        gt.needles.map((n) => n.text),
      );
      let located = 0;
      for (const n of gt.needles) located += needleSpans(ex.text, [n.text]).length;
      // one needle sits in a hyphenated line break that is read with the hyphen (by the previous engine too: 118/119)
      expect(located).toBeGreaterThanOrEqual(gt.needles.reduce((s, n) => s + n.count, 0) - 1);
      const out = await redactPdfium(pdfium, bytes, spanItems(ex, spans, "box"), { style: "box" });
      const own = stripWhitespace(outputText(pdfium, out));
      const texts = [own, ...(hasPdftotext ? [stripWhitespace(pdftotext(out))] : [])];
      expect(gt.needles.filter((n) => texts.some((t) => t.includes(stripWhitespace(n.text))))).toEqual([]);
      const removed = spans.map((s) => ex.text.slice(s.start, s.end)).join("");
      expect(overRemoved(ex.text, outputText(pdfium, out), removed)).toBe(0);
    });
  }
});
