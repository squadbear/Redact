// PDF export (true redaction / replacement text / raster) on the corpus: every GT mention is replaced, the output is
// re-extracted (the PDFium engine in Node, independently poppler's pdftotext when installed) and no replaced original
// may remain.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, PDFName } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportPdf, ingestPdf, pdfOutputText, pdfRedactionItems, styleFor } from "../../src/core/ingest";
import { createPdfium, type Pdfium, pageLines, renderPageRgba, withDocument } from "../../src/core/pdf/pdfium";
import type { ExportReplacement, ExportRequest, IngestResult, PdfExportStyle } from "../../src/services/contracts";
import {
  contextKept,
  hasCorpus,
  independentLeaks,
  labelToken,
  loadGt,
  loadPdf,
  locateGtInPdfText,
  PDFTOTEXT,
  toReplacements,
} from "./ingest-helpers";
import { encryptedPdf, lit, RawPdf, simplePage, withFreeText } from "./pdfium-fixtures";
import { extractAll, pdfiumEngine, rawContent, WASM } from "./pdfium-helpers";

const OPTS = { maxPages: 500, maxChars: 1_600_000 };
let pdfium: Pdfium;
beforeAll(async () => {
  pdfium = await pdfiumEngine();
});

function prepare(id: string, make: (m: { label: string; entityId: string }) => string = labelToken as never) {
  const bytes = loadPdf(id);
  const ing = ingestPdf(pdfium, bytes, OPTS);
  const { spans, missing } = locateGtInPdfText(loadGt(id), ing.text);
  expect(missing).toEqual([]);
  const reps = toReplacements(spans, make as never);
  return { bytes, ing, reps };
}

function request(
  bytes: Uint8Array,
  ing: IngestResult,
  reps: ExportReplacement[],
  style: PdfExportStyle,
  extra: Partial<NonNullable<ExportRequest["pdf"]>> = {},
): ExportRequest {
  return {
    format: "pdf",
    bytes: bytes.slice().buffer,
    text: ing.text,
    replacements: reps,
    pdf: { style, pages: ing.pdf!.pages, redactFullPages: [], ...extra },
    scrubMetadata: true,
  };
}

const outDir = join(tmpdir(), `pseudoano-export-tests-${process.pid}`);
afterAll(() => rmSync(outDir, { recursive: true, force: true }));

describe.skipIf(!hasCorpus)("exportPdf (corpus)", { timeout: 60_000 }, () => {
  for (const id of ["ck-08-wyrok-z-uzasadnieniem", "edge-01-uklad-dwukolumnowy-pl"]) {
    for (const style of ["box", "replacement", "raster"] as const) {
      it(`${id} / ${style}: 0 leaked mentions, context and metadata handled`, async () => {
        const { bytes, ing, reps } = prepare(id);
        const res = await exportPdf(pdfium, request(bytes, ing, reps, style));
        expect(res.mime).toBe("application/pdf");
        expect(res.verify.checked).toBeGreaterThan(20);
        expect(res.verify.leaked).toBe(0);
        expect(res.verify.leakedSamples).toEqual([]);
        const out = pdfOutputText(pdfium, res.bytes);
        const leaks = independentLeaks(ing.text, reps, out);
        expect(leaks.leaked).toEqual([]);
        expect(leaks.checked).toBe(res.verify.checked);
        const back = extractAll(pdfium, res.bytes);
        expect(back.pages.length).toBe(ing.pageCount);
        expect(back.fields.some((f) => f.field === "pdf.Info.Author")).toBe(false);
        const pdf = await PDFDocument.load(res.bytes, { updateMetadata: false });
        expect(pdf.catalog.has(PDFName.of("Metadata"))).toBe(false);
        if (style === "raster") {
          expect(out.replace(/\s/g, "")).toBe("");
        } else {
          const ctx = contextKept(ing.text, reps, out);
          expect(ctx.chunks).toBeGreaterThan(30);
          expect(ctx.rate).toBeGreaterThanOrEqual(0.97);
        }
        if (style === "replacement") expect(out).toContain("[PERSON_NAME]");
        if (style === "box") expect(out).not.toContain("[PERSON_NAME]");
      });
    }
  }

  it.skipIf(!existsSync(PDFTOTEXT))(
    "poppler pdftotext finds no replaced original (ck-08, inv25-02; replacement style)",
    async () => {
      mkdirSync(outDir, { recursive: true });
      for (const id of ["ck-08-wyrok-z-uzasadnieniem", "inv25-02-bursztyn-mazbud"]) {
        const { bytes, ing, reps } = prepare(id);
        const res = await exportPdf(pdfium, request(bytes, ing, reps, "replacement"));
        const file = join(outDir, `${id}.pdf`);
        writeFileSync(file, res.bytes);
        const text = execFileSync(PDFTOTEXT, ["-enc", "UTF-8", file, "-"], { encoding: "utf8" });
        expect(independentLeaks(ing.text, reps, text).leaked).toEqual([]);
        expect(contextKept(ing.text, reps, text).rate).toBeGreaterThanOrEqual(0.95);
        const info = execFileSync(PDFTOTEXT.replace(/pdftotext$/, "pdfinfo"), [file], { encoding: "utf8" });
        expect(info).not.toMatch(/^Author:/m);
      }
    },
  );

  it("custom placeholders are drawn as readable text, labels on dark boxes, block redactions as boxes", async () => {
    expect(styleFor("Person 1")).toBe("text");
    expect(styleFor("[PERSON_NAME_3]")).toBe("label");
    expect(styleFor("██████")).toBe("box");
    expect(styleFor("")).toBe("box");
    const { bytes, ing, reps } = prepare("ck-08-wyrok-z-uzasadnieniem", (m) =>
      m.label === "PERSON_NAME" ? `Osoba ${m.entityId}` : `[${m.label}]`,
    );
    const res = await exportPdf(pdfium, request(bytes, ing, reps, "replacement"));
    expect(res.verify.leaked).toBe(0);
    expect(pdfOutputText(pdfium, res.bytes)).toMatch(/Osoba P\d{3}/);
  });

  it("keeps originals the user did not replace and does not count them as leaks", async () => {
    const { bytes, ing, reps } = prepare("ck-08-wyrok-z-uzasadnieniem");
    const firstPerson = reps.find((r) => r.label === "PERSON_NAME")!;
    const original = ing.text.slice(firstPerson.start, firstPerson.end);
    const rejected = reps.filter((r) => ing.text.slice(r.start, r.end) === original);
    const kept = reps.filter((r) => !rejected.includes(r)).concat(rejected.slice(1)); // one mention left unreplaced
    const res = await exportPdf(pdfium, request(bytes, ing, kept, "box"));
    expect(res.verify.leaked).toBe(0);
    expect(pdfOutputText(pdfium, res.bytes).replace(/\s+/g, " ")).toContain(original.replace(/\s+/g, " "));
  });

  it("verify reports leaks when a replacement is not applied to the page", async () => {
    const { bytes, ing, reps } = prepare("inv25-02-bursztyn-mazbud");
    const req = request(bytes, ing, reps, "box");
    // a layout with no characters located: nothing is removed, but the request claims the ranges were replaced
    req.pdf!.pages = ing.pdf!.pages.map((p) => ({
      ...p,
      geom: { ...p.geom, charLine: new Int32Array(p.geom.charLine.length).fill(-1) },
    }));
    const res = await exportPdf(pdfium, req);
    expect(res.verify.leaked).toBeGreaterThan(0);
    expect(res.warnings.join(" ")).toMatch(/could not be located/);
  });

  it("splits a replacement spanning a page break into one item per page", () => {
    const { ing } = prepare("inv25-13-bursztyn-mazbud-2p");
    const p0 = ing.pdf!.pages[0],
      p1 = ing.pdf!.pages[1];
    const rep: ExportReplacement = { start: p0.end - 5, end: p1.start + 5, replacement: "[X]", label: "PERSON_NAME" };
    const { items } = pdfRedactionItems(ing.text, ing.pdf!.pages, [rep], "replacement");
    expect(items.map((i) => i.page)).toEqual([0, 1]);
    expect(items[0].label).toBe("[X]");
    expect(items[1].label).toBeUndefined();
  });

  it("full-page redaction removes the scanned image (edge-02 page 2)", async () => {
    const { bytes, ing, reps } = prepare("edge-02-zeskanowana-strona-pl");
    for (const style of ["box", "raster"] as const) {
      const res = await exportPdf(pdfium, request(bytes, ing, reps, style, { redactFullPages: [1] }));
      expect(res.warnings.join(" ")).toMatch(/Page\(s\) 2 were blacked out/);
      withDocument(pdfium, res.bytes, (doc) => {
        if (style === "box") expect(doc.withPage(1, (page) => pageLines(pdfium, page).images)).toBe(0);
        // the rendered page is uniformly dark (no scan content left)
        const { rgba } = renderPageRgba(pdfium, doc, 1, 0.3);
        let max = 0;
        for (let i = 0; i < rgba.length; i += 4) max = Math.max(max, rgba[i], rgba[i + 1], rgba[i + 2]);
        expect(max).toBeLessThan(60);
      });
    }
  });

  it("rejects a request whose layout does not match the text", async () => {
    const { bytes, ing, reps } = prepare("inv25-02-bursztyn-mazbud");
    const req = request(bytes, ing, reps, "box");
    req.text = req.text + " ";
    req.pdf!.pages = ing.pdf!.pages.map((p) => ({ ...p, end: p.end + 1 }));
    await expect(exportPdf(pdfium, req)).rejects.toThrowError(/does not match the analysed text/);
  });

  it("an owner-password (restrictions only) PDF is exported without encryption", async () => {
    const bytes = encryptedPdf({ owner: "xyz" }, 30, "Odbiorca: Zenon Szyfrowany, PESEL 44051401359");
    const ing = ingestPdf(pdfium, bytes, OPTS);
    expect(ing.pdf!.encrypted).toBe(true);
    const reps: ExportReplacement[] = ["Zenon Szyfrowany", "44051401359"].map((t) => {
      const s = ing.text.indexOf(t);
      return { start: s, end: s + t.length, replacement: "[X]", label: "PERSON_NAME" };
    });
    const res = await exportPdf(pdfium, request(bytes, ing, reps, "replacement"));
    expect(res.verify.leaked).toBe(0);
    expect(res.verify.checked).toBe(2);
    expect(rawContent(res.bytes)).not.toMatch(/\/Encrypt\b/);
    expect(pdfOutputText(pdfium, res.bytes)).not.toMatch(/Szyfrowany|44051401359/);
  });

  it("flattened annotation text is redacted, annotation authors are scrubbed", async () => {
    const bytes = await withFreeText(loadPdf("inv25-02-bursztyn-mazbud"), "Zenon Adnotacyjny", "Recenzent Testowy");
    const ing = ingestPdf(pdfium, bytes, OPTS);
    const s = ing.text.indexOf("Zenon Adnotacyjny");
    expect(s).toBeGreaterThanOrEqual(0);
    const reps: ExportReplacement[] = [{ start: s, end: s + 17, replacement: "[PERSON_NAME]", label: "PERSON_NAME" }];
    const res = await exportPdf(pdfium, request(bytes, ing, reps, "replacement"));
    const out = pdfOutputText(pdfium, res.bytes);
    expect(out).not.toContain("Zenon");
    expect(out).not.toContain("Recenzent");
    expect(res.verify.leaked).toBe(0);
  });
});

describe("export warnings for what the output cannot keep", { timeout: 30_000 }, () => {
  const TEXT = `BT /F1 12 Tf 72 760 Td ${lit("Umowa najmu lokalu")} Tj ET`;
  const warningsOf = async (engine: Pdfium, bytes: Uint8Array, style: PdfExportStyle) =>
    (await exportPdf(engine, request(bytes, ingestPdf(engine, bytes, OPTS), [], style))).warnings.join("\n");

  it("/UserUnit: the box and replacement-text styles warn that the unit is not kept, the raster style does not", async () => {
    const bytes = simplePage(TEXT, { pageExtra: "/UserUnit 2" }).pdf.save();
    expect(await warningsOf(pdfium, bytes, "box")).toContain("/UserUnit");
    expect(await warningsOf(pdfium, bytes, "replacement")).toContain("/UserUnit");
    expect(await warningsOf(pdfium, bytes, "raster")).not.toContain("/UserUnit");
    expect(await warningsOf(pdfium, simplePage(TEXT).pdf.save(), "box")).not.toContain("/UserUnit");
  });

  it("metadata of an untouched picture: the box style warns that it stays, the raster style drops it", async () => {
    const pdf = new RawPdf();
    const cat = pdf.reserve();
    const pages = pdf.reserve();
    const page = pdf.reserve();
    const font = pdf.add(() => "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    const meta = pdf.add((h) =>
      h.stream("/Type /Metadata /Subtype /XML", "<x:xmpmeta><dc:creator>ExportXmpAuthor</dc:creator></x:xmpmeta>"),
    );
    const img = pdf.add((h) =>
      h.stream(
        `/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8 /Metadata ${meta} 0 R`,
        Buffer.from([0, 255, 255, 0]),
      ),
    );
    const c = pdf.add((h) => h.stream("", `${TEXT} q 100 0 0 100 100 500 cm /Im1 Do Q`));
    pdf.set(
      page,
      () =>
        `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> /XObject << /Im1 ${img} 0 R >> >> /Contents ${c} 0 R >>`,
    );
    pdf.set(pages, () => `<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`);
    pdf.set(cat, () => `<< /Type /Catalog /Pages ${pages} 0 R >>`);
    const bytes = pdf.save();
    expect(await warningsOf(pdfium, bytes, "box")).toContain("1 metadata packet(s) attached to pictures or drawings");
    expect(await warningsOf(pdfium, bytes, "raster")).not.toContain("metadata packet");
    expect(await warningsOf(pdfium, simplePage(TEXT).pdf.save(), "box")).not.toContain("metadata packet");
  });

  it("raster style: characters no font can draw are named by page (engine without the fallback font)", async () => {
    const bare = await createPdfium(readFileSync(WASM)); // no fallbackFont: the Polish letters below cannot be drawn
    const { pdf, font } = simplePage(`${TEXT} BT /F1 24 Tf 72 700 Td <808182> Tj ET`);
    pdf.set(
      font,
      () =>
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [128 /aogonek /sacute /eogonek] >> >>",
    );
    const bytes = pdf.save();
    expect(await warningsOf(bare, bytes, "raster")).toMatch(/Page\(s\) 1 use fonts that are not embedded/);
    expect(await warningsOf(bare, bytes, "box")).not.toContain("not embedded");
    expect(await warningsOf(pdfium, bytes, "raster")).not.toContain("not embedded");
  });
});
