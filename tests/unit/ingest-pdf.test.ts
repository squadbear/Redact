// PDF ingest on the generated corpus (the PDFium engine runs in Node). Run `node scripts/corpus/generate.mjs` first.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ingestDocument, ingestPdf, pageList } from "../../src/core/ingest";
import type { Pdfium } from "../../src/core/pdf/pdfium";
import type { IngestResult } from "../../src/services/contracts";
import { CORPUS, hasCorpus, loadGt, loadPdf, locateGtInPdfText } from "./ingest-helpers";
import { encryptedPdf, withFreeText } from "./pdfium-fixtures";
import { pdfiumEngine } from "./pdfium-helpers";

const OPTS = { maxPages: 500, maxChars: 1_600_000 };
let pdfium: Pdfium;
beforeAll(async () => {
  pdfium = await pdfiumEngine();
});
const load = async () => pdfium;

function checkShape(r: IngestResult) {
  expect(r.format).toBe("pdf");
  const pages = r.pdf!.pages;
  expect(pages.length).toBe(r.pageCount);
  expect(r.text.split("\f").length).toBe(r.pageCount);
  // segments: contiguous, non-overlapping, cover the whole text, one per page
  expect(r.segments.length).toBe(r.pageCount);
  expect(r.segments[0].start).toBe(0);
  expect(r.segments[r.segments.length - 1].end).toBe(r.text.length);
  for (let i = 1; i < r.segments.length; i++) expect(r.segments[i].start).toBe(r.segments[i - 1].end);
  for (const p of pages) {
    expect(r.text.slice(p.start, p.end)).not.toContain("\f");
    expect(p.geom.charLine.length).toBe(p.end - p.start);
    expect(p.geom.charU.length).toBe(2 * (p.end - p.start));
    expect(p.geom.lines.length % 6).toBe(0);
    expect(p.geom.charLine).toBeInstanceOf(Int32Array);
    expect(p.box[2]).toBeGreaterThan(p.box[0]);
  }
}

function coverage(id: string, r: IngestResult) {
  const gt = loadGt(id);
  const { spans, missing } = locateGtInPdfText(gt, r.text);
  return {
    found: spans.length,
    missing: missing.map((m) => `${m.label}@p${m.page}`),
    total: spans.length + missing.length,
  };
}

describe.skipIf(!hasCorpus)("ingestPdf (corpus)", { timeout: 60_000 }, () => {
  it("ck-08: 4 pages, all GT mentions in the text, Info author reported as metadata", () => {
    const r = ingestPdf(pdfium, loadPdf("ck-08-wyrok-z-uzasadnieniem"), OPTS);
    checkShape(r);
    expect(r.pageCount).toBe(4);
    const c = coverage("ck-08-wyrok-z-uzasadnieniem", r);
    expect(c.missing).toEqual([]);
    expect(c.found).toBeGreaterThan(100);
    const author = loadGt("ck-08-wyrok-z-uzasadnieniem").mentions.find((m) => m.part === "metadata")!.text;
    expect(r.metadata).toContainEqual({ field: "pdf.Info.Author", value: author });
    expect(r.metadata.some((f) => f.field === "pdf.Info.Producer")).toBe(true);
    expect(r.needsOcrPages).toEqual([]);
    expect(r.timings.totalMs).toBeGreaterThan(0);
  });

  it("edge-01: two columns, header/footer on every page, hyphenated PII, rotated page", () => {
    const id = "edge-01-uklad-dwukolumnowy-pl";
    const r = ingestPdf(pdfium, loadPdf(id), OPTS);
    checkShape(r);
    expect(coverage(id, r).missing).toEqual([]);
    const gt = loadGt(id);
    for (const m of gt.mentions.filter((x) => x.hyphenatedInPdf)) expect(r.text).toContain(m.text); // de-hyphenated
    expect(r.pdf!.pages.map((p) => p.rotate)).toContain(90);
    // header/footer PII is repeated on every page
    const footer = gt.mentions.find((m) => m.part === "footer");
    if (footer)
      for (const page of r.text.split("\f"))
        expect(page.replace(/\s+/g, "")).toContain(footer.text.replace(/\s+/g, ""));
  });

  it("edge-02: the scanned page is flagged for OCR and reported in warnings", () => {
    const r = ingestPdf(pdfium, loadPdf("edge-02-zeskanowana-strona-pl"), OPTS);
    checkShape(r);
    expect(r.needsOcrPages).toEqual([1]);
    expect(r.pdf!.pages[1].needsOcr).toBe(true);
    expect(r.pdf!.pages[1].imageCoverage).toBeGreaterThan(0.25);
    expect(r.warnings.join(" ")).toMatch(/Page\(s\) 2 are scanned/);
    expect(coverage("edge-02-zeskanowana-strona-pl", r).missing).toEqual([]);
  });

  it("edge-03: a fully image-only PDF has every page flagged", () => {
    const r = ingestPdf(pdfium, loadPdf("edge-03-pdf-tylko-obraz-pl"), OPTS);
    expect(r.needsOcrPages).toEqual(r.pdf!.pages.map((p) => p.index));
    expect(r.warnings.join(" ")).toMatch(/whole document is scanned/);
  });

  it("edge-04: XMP values are reported as metadata", () => {
    const r = ingestPdf(pdfium, loadPdf("edge-04-service-agreement-pdfkit-en"), OPTS);
    expect(r.metadata.some((f) => f.field.startsWith("pdf.XMP."))).toBe(true);
    expect(r.metadata.some((f) => f.field === "pdf.Info.Author")).toBe(true);
  });

  it("scale-050p: 50 pages, full GT coverage", () => {
    const id = "scale-050p-pdf";
    const r = ingestPdf(pdfium, loadPdf(id), OPTS);
    checkShape(r);
    expect(r.pageCount).toBe(50);
    const c = coverage(id, r);
    expect(c.missing).toEqual([]);
    expect(c.found).toBeGreaterThan(1000);
  });

  it("every corpus PDF up to 50 pages: page count matches, all text-layer GT mentions found", () => {
    const manifest = JSON.parse(readFileSync(resolve(CORPUS, "manifest.json"), "utf8")) as {
      documents: Array<{ id: string; format: string; pages: number }>;
    };
    const docs = manifest.documents.filter((d) => d.format === "pdf" && d.pages <= 50);
    expect(docs.length).toBeGreaterThan(20);
    const problems: string[] = [];
    for (const d of docs) {
      const r = ingestPdf(pdfium, loadPdf(d.id), OPTS);
      if (r.pageCount !== d.pages) problems.push(`${d.id}: ${r.pageCount} pages`);
      const c = coverage(d.id, r);
      if (c.missing.length) problems.push(`${d.id}: missing ${c.missing.join(", ")}`);
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it("enforces the page limit before extracting and the char limit while extracting", () => {
    const bytes = loadPdf("scale-050p-pdf");
    const t0 = performance.now();
    expect(() => ingestPdf(pdfium, bytes, { maxPages: 10, maxChars: 1e9 })).toThrowError(/50 pages; the limit is 10/);
    expect(performance.now() - t0).toBeLessThan(150); // no page was extracted
    try {
      ingestPdf(pdfium, bytes, { maxPages: 500, maxChars: 20_000 });
      expect.unreachable();
    } catch (e) {
      expect((e as Error).name).toBe("LimitError");
      expect((e as Error).message).toMatch(/more than 20,000 characters/);
    }
  });

  it("reports progress per page", () => {
    const seen: number[] = [];
    ingestPdf(pdfium, loadPdf("edge-01-uklad-dwukolumnowy-pl"), { ...OPTS, onProgress: (d) => seen.push(d) });
    expect(seen).toEqual([1, 2, 3, 4, 5]);
  });
});

describe.skipIf(!hasCorpus)("ingestPdf: encryption, annotations, bad input", { timeout: 60_000 }, () => {
  const source = () => loadPdf("inv25-02-bursztyn-mazbud");

  it("rejects a PDF that needs a password with a readable error", async () => {
    const enc = encryptedPdf({ owner: "bardziej", user: "tajne" });
    await expect(ingestDocument(load, enc, "secret.pdf", OPTS)).rejects.toThrowError(/Password-protected PDF/);
    await expect(ingestDocument(load, enc, "secret.pdf", OPTS)).rejects.toHaveProperty("name", "IngestError");
  });

  it("reads an owner-password (restrictions only) PDF and flags it as encrypted", () => {
    const r = ingestPdf(pdfium, encryptedPdf({ owner: "xyz" }), OPTS);
    expect(r.pdf!.encrypted).toBe(true);
    expect(r.text.length).toBeGreaterThan(500);
    expect(r.warnings.join(" ")).toMatch(/owner password/);
  });

  it("flattens visible annotations into the text and reports their authors", async () => {
    const bytes = await withFreeText(source(), "Zenon Adnotacyjny", "Recenzent Testowy");
    const r = ingestPdf(pdfium, bytes, OPTS);
    expect(r.text).toContain("Zenon Adnotacyjny");
    expect(r.metadata).toContainEqual({ field: "pdf.annot.author", value: "Recenzent Testowy" });
    expect(r.warnings.join(" ")).toMatch(/1 annotation/);
  });

  it("detects non-PDF input by content, not by extension", async () => {
    await expect(ingestDocument(load, new TextEncoder().encode("hello"), "x.pdf", OPTS)).rejects.toThrowError(
      /not a PDF/,
    );
    const broken = source().slice(0, 2000);
    await expect(ingestDocument(load, broken, "broken.pdf", OPTS)).rejects.toThrow();
  });
});

describe("pageList", () => {
  it("compresses ranges, 1-based", () => {
    expect(pageList([0, 1, 2, 4, 7, 8])).toBe("1–3, 5, 8–9");
    expect(pageList([3])).toBe("4");
  });
});
