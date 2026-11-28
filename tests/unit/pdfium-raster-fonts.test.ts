// Raster export and fonts. PDFium in WebAssembly has no system fonts; its built-in substitutes for the
// standard fonts lack most Central European letters, so a non-embedded Helvetica naming "aogonek" through
// /Differences rendered nothing for ą, ę, ś ... (verified on @embedpdf/pdfium 2.15.1). The engine installs the bundled
// Liberation Sans as the fallback (sysfont.ts); this test proves every letter now renders and that the detector
// still finds the case on an instance without the fallback. Plus: the raster output itself.
import { readFileSync } from "node:fs";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import {
  buildRasterDocument,
  createPdfium,
  missingGlyphPages,
  openFlattened,
  outputText,
  type Pdfium,
  renderPageRgba,
  withDocument,
} from "../../src/core/pdf/pdfium";
import { RawPdf } from "./pdfium-fixtures";
import { pdfiumEngine, rawContent, WASM } from "./pdfium-helpers";

const NAMES = [
  "aogonek",
  "cacute",
  "eogonek",
  "lslash",
  "nacute",
  "oacute",
  "sacute",
  "zacute",
  "zdotaccent",
  "Aogonek",
  "Lslash",
  "Zdotaccent",
];

/** Non-embedded `baseFont`, codes 128.. mapped to the Polish glyph names above, drawn 24 pt, one glyph per 30 pt. */
function polishPage(baseFont: string): Uint8Array {
  const pdf = new RawPdf();
  const catalog = pdf.reserve();
  const pages = pdf.reserve();
  const font = pdf.add(
    () =>
      `<< /Type /Font /Subtype /Type1 /BaseFont /${baseFont} /Encoding << /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [128 ${NAMES.map((n) => `/${n}`).join(" ")}] >> >>`,
  );
  const ops = NAMES.map((_, i) => `BT /F1 24 Tf ${20 + 30 * i} 140 Td <${(128 + i).toString(16)}> Tj ET`).join(" ");
  const c = pdf.add((h) => h.stream("", ops));
  const page = pdf.add(
    () =>
      `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${c} 0 R >>`,
  );
  pdf.set(catalog, () => `<< /Type /Catalog /Pages ${pages} 0 R >>`);
  pdf.set(pages, () => `<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`);
  return pdf.save();
}

/** Dark pixels in each glyph's 30 pt cell (2 px per pt). */
function inkPerGlyph(pdfium: Pdfium, bytes: Uint8Array): number[] {
  return withDocument(pdfium, bytes, (doc) => {
    const { rgba, width } = renderPageRgba(pdfium, doc, 0, 2);
    return NAMES.map((_, i) => {
      let ink = 0;
      for (let y = (200 - 170) * 2; y < (200 - 132) * 2; y++)
        for (let x = (20 + 30 * i) * 2; x < (48 + 30 * i) * 2; x++) if (rgba[4 * (y * width + x)] < 128) ink++;
      return ink;
    });
  });
}

let pdfium: Pdfium;
beforeAll(async () => {
  pdfium = await pdfiumEngine();
});

describe("non-embedded fonts with Polish letters", { timeout: 30_000 }, () => {
  for (const base of ["Helvetica", "Times-Roman", "Calibri"]) {
    it(`${base}: every letter renders with the fallback; text extraction is right`, () => {
      const bytes = polishPage(base);
      const ink = inkPerGlyph(pdfium, bytes);
      expect(ink.map((v, i) => (v < 40 ? NAMES[i] : null)).filter(Boolean)).toEqual([]);
      withDocument(pdfium, bytes, (doc) => expect(missingGlyphPages(pdfium, doc)).toEqual({ pages: [], samples: [] }));
      expect(outputText(pdfium, bytes).replace(/\s/g, "")).toBe("ąćęłńóśźżĄŁŻ");
    });
  }

  it("without the fallback the letters are missing, and missingGlyphPages reports it", async () => {
    const bare = await createPdfium(readFileSync(WASM)); // no fallbackFont
    const bytes = polishPage("Helvetica");
    const missing = inkPerGlyph(bare, bytes)
      .map((v, i) => (v < 40 ? NAMES[i] : null))
      .filter(Boolean);
    expect(missing).toEqual(expect.arrayContaining(["aogonek", "eogonek", "sacute", "zdotaccent"]));
    withDocument(bare, bytes, (doc) => {
      const r = missingGlyphPages(bare, doc);
      expect(r.pages).toEqual([0]);
      expect(r.samples).toContain("ą");
    });
  });
});

describe("raster output", { timeout: 30_000 }, () => {
  it("one image per page, no text, page size as displayed (rotation applied), no Info", async () => {
    const d = await PDFDocument.create();
    const f = await d.embedFont(StandardFonts.Helvetica);
    d.addPage([595, 842]).drawText("Strona pierwsza 44051401359", { x: 50, y: 700, size: 12, font: f });
    const p2 = d.addPage([595, 842]);
    p2.drawText("Strona druga", { x: 50, y: 700, size: 12, font: f });
    p2.setRotation({ type: "degrees", angle: 90 } as never);
    d.setAuthor("Autor Testowy");
    const bytes = await d.save();
    const { doc } = openFlattened(pdfium, bytes);
    let out: Uint8Array;
    try {
      out = await buildRasterDocument(pdfium, doc, { dpi: 50 });
    } finally {
      doc.close();
    }
    expect(outputText(pdfium, out).replace(/\s/g, "")).toBe("");
    const raw = rawContent(out);
    expect(raw).not.toMatch(/44051401359|Autor Testowy/);
    expect(raw.match(/\/Subtype\s*\/Image/g)?.length).toBe(2);
    const sizes = withDocument(pdfium, out, (o) =>
      [0, 1].map((i) =>
        o.withPage(i, (p) => [pdfium.x.FPDF_GetPageWidthF(p), pdfium.x.FPDF_GetPageHeightF(p)].map(Math.round)),
      ),
    );
    expect(sizes).toEqual([
      [595, 842],
      [842, 595],
    ]);
  });
});
