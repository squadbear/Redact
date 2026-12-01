// PDFium engine units: TrueType reader, label fitting, removal quads, error mapping, page geometry (inherited and
// offset boxes, rotation) through the clean output, replacement text, and no WASM heap growth over 200 documents.
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFNumber, StandardFonts } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { spanToQuads } from "../../src/core/pdf/geometry";
import {
  drawableText,
  type FontMetrics,
  FontParseError,
  fitText,
  hasUserUnit,
  needsReplacementFont,
  outputText,
  PdfDoc,
  type PdfEngineError,
  type Pdfium,
  pageBox,
  pageFrame,
  parseTrueType,
  redactPdfium,
  redactPdfiumSync,
  removalQuads,
  renderPageRgba,
  sanitizeQuad,
  withDocument,
} from "../../src/core/pdf/pdfium";
import { lit, RawPdf } from "./pdfium-fixtures";
import { extractAll, FONT, needleSpans, pdfiumEngine, rawContent, replacementFont, spanItems } from "./pdfium-helpers";

let pdfium: Pdfium;
beforeAll(async () => {
  pdfium = await pdfiumEngine();
});

describe("TrueType reader (bundled Liberation Sans)", () => {
  const m = parseTrueType(new Uint8Array(readFileSync(FONT)));
  it("reads metrics and coverage", () => {
    expect(m.unitsPerEm).toBe(2048);
    for (const ch of "AaĄąŁłŻżЖжΩω€…") expect(m.hasGlyph(ch.codePointAt(0)!), ch).toBe(true);
    expect(m.hasGlyph(0x4e2d)).toBe(false); // 中
    expect(m.advance("M".codePointAt(0)!)).toBeCloseTo(0.833, 2); // Arial-compatible widths
    expect(m.advance(" ".codePointAt(0)!)).toBeCloseTo(0.278, 2);
  });
  it("rejects a file that is not a font", () => {
    expect(() => parseTrueType(new TextEncoder().encode("not a font at all, sorry"))).toThrow(FontParseError);
  });
});

describe("replacement text", () => {
  const fake: FontMetrics = { unitsPerEm: 1000, advance: () => 0.5, hasGlyph: (cp) => cp < 0x80 };
  it("replaces characters without a glyph: accents dropped when the base letter exists, otherwise '?'", () => {
    expect(drawableText(fake, "Zażółć 中文")).toBe("Zazolc ??");
  });
  it("fits by size, truncates with an ellipsis below the minimum, gives up when not even that fits", () => {
    const real = replacementFont().metrics;
    expect(fitText(real, "[PERSON_NAME]", 200, 12)?.text).toBe("[PERSON_NAME]");
    const cut = fitText(real, "[PERSON_NAME]", 30, 12, 6);
    expect(cut?.text.endsWith("…")).toBe(true);
    expect(cut?.size).toBe(6);
    expect(fitText(real, "[PERSON_NAME]", 1, 12, 6)).toBeNull();
  });
  it("needs the font only for labels and plain text", () => {
    expect(needsReplacementFont([{ page: 0, quads: [], label: "[X]", style: "box" }])).toBe(false);
    expect(needsReplacementFont([{ page: 0, quads: [], label: "[X]", style: "label" }])).toBe(true);
    expect(needsReplacementFont([{ page: 0, quads: [], label: "[X]", area: true, style: "label" }])).toBe(false);
  });
});

describe("removal quads", () => {
  it("never hand PDFium an empty box (one would make the whole page's redaction fail)", () => {
    const flat = sanitizeQuad([10, 20, 10, 20, 10, 20, 10, 20])!;
    expect(Math.max(flat[0], flat[2], flat[4], flat[6]) - Math.min(flat[0], flat[2], flat[4], flat[6])).toBeGreaterThan(
      0.04,
    );
    expect(sanitizeQuad([Number.NaN, 0, 1, 0, 0, 1, 1, 1])).toBeNull();
  });
  it("shrink along the baseline by about 0.13 em at both ends, at least 0.5 pt", async () => {
    const d = await PDFDocument.create();
    d.addPage([300, 200]).drawText("Ala ma kota", {
      x: 20,
      y: 100,
      size: 20,
      font: await d.embedFont(StandardFonts.Helvetica),
    });
    const g = extractAll(pdfium, await d.save()).pages[0].geom;
    const draw = spanToQuads(g, 4, 6)[0],
      rem = removalQuads(g, 4, 6)[0];
    const h = Math.hypot(draw[0] - draw[4], draw[1] - draw[5]);
    expect(rem[4] - draw[4]).toBeCloseTo(0.113 * h, 3);
    expect(draw[6] - rem[6]).toBeCloseTo(0.113 * h, 3);
  });
});

describe("errors", () => {
  it("maps unreadable input to readable messages", async () => {
    const bad = (bytes: Uint8Array) => {
      try {
        PdfDoc.open(pdfium, bytes).close();
        return null;
      } catch (e) {
        return e as PdfEngineError;
      }
    };
    expect(bad(new TextEncoder().encode("hello"))?.kind).toBe("format");
    const d = await PDFDocument.create();
    d.addPage();
    const ok = await d.save();
    expect(bad(ok.slice(0, 40))?.message).toMatch(/not a readable PDF/);
    expect(bad(ok)).toBeNull();
    expect(pdfium.dead).toBe(false);
  });
  it("refuses an item on a page that does not exist", async () => {
    const d = await PDFDocument.create();
    d.addPage();
    await expect(
      redactPdfium(pdfium, await d.save(), [{ page: 3, quads: [[0, 1, 1, 1, 0, 0, 1, 0]] }]),
    ).rejects.toThrow(/page 4, but the PDF has 1 pages/);
  });
});

describe("page geometry through the clean output", () => {
  /** MediaBox inherited from the page tree, CropBox with an offset origin, rotation 90. */
  function oddPage(): Uint8Array {
    const pdf = new RawPdf();
    const catalog = pdf.reserve();
    const pages = pdf.reserve();
    const font = pdf.add(() => "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    const c = pdf.add((h) => h.stream("", `BT /F1 12 Tf 120 500 Td ${lit("Tekst na stronie obroconej")} Tj ET`));
    const page = pdf.add(
      () =>
        `<< /Type /Page /Parent ${pages} 0 R /CropBox [100 50 500 700] /Rotate 90 /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${c} 0 R >>`,
    );
    pdf.set(catalog, () => `<< /Type /Catalog /Pages ${pages} 0 R >>`);
    pdf.set(pages, () => `<< /Type /Pages /Kids [${page} 0 R] /Count 1 /MediaBox [0 0 600 800] >>`);
    return pdf.save();
  }

  it("reads inherited and offset boxes like PDFium's renderer", () => {
    withDocument(pdfium, oddPage(), (doc) => {
      const f = pageFrame(pdfium, doc.handle, 0);
      expect(f.mediaBox).toEqual([0, 0, 600, 800]);
      expect(f.cropBox).toEqual([100, 50, 500, 700]);
      expect(doc.withPage(0, (p) => pageBox(pdfium, p)).box).toEqual(f.box);
      expect(f.box).toEqual([100, 50, 500, 700]);
      expect(f.rotate).toBe(90);
    });
  });

  it("keeps MediaBox, CropBox, rotation, text and positions", async () => {
    const input = oddPage();
    const before = extractAll(pdfium, input);
    const out = redactPdfiumSync(pdfium, input, []);
    withDocument(pdfium, out, (doc) => {
      const f = pageFrame(pdfium, doc.handle, 0);
      expect(f.mediaBox).toEqual([0, 0, 600, 800]);
      expect(f.cropBox).toEqual([100, 50, 500, 700]);
      expect(f.rotate).toBe(90);
    });
    const after = extractAll(pdfium, out);
    expect(after.text).toBe(before.text);
    expect(Array.from(after.pages[0].geom.lines)).toEqual(Array.from(before.pages[0].geom.lines));
    expect(Array.from(after.pages[0].geom.charU)).toEqual(Array.from(before.pages[0].geom.charU));
  });
});

describe("page geometry: MediaBox not at the origin, mixed page sizes", () => {
  it("renders every page the same before and after the clean rebuild", async () => {
    const pdf = new RawPdf();
    const catalog = pdf.reserve();
    const pages = pdf.reserve();
    const font = pdf.add(() => "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    const kids: number[] = [];
    for (const [box, rot] of [
      ["[100 100 700 900]", 0],
      ["[0 0 842 595]", 90],
      ["[-50 -50 250 350]", 180],
    ] as const) {
      const [x0, y0] = box.slice(1, -1).split(" ").map(Number);
      const c = pdf.add((h) =>
        h.stream(
          "",
          `0 0 1 rg ${x0 + 20} ${y0 + 20} 100 40 re f BT /F1 14 Tf ${x0 + 30} ${y0 + 120} Td ${lit("Strona testowa")} Tj ET`,
        ),
      );
      kids.push(
        pdf.add(
          () =>
            `<< /Type /Page /Parent ${pages} 0 R /MediaBox ${box} /Rotate ${rot} /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${c} 0 R >>`,
        ),
      );
    }
    pdf.set(catalog, () => `<< /Type /Catalog /Pages ${pages} 0 R >>`);
    pdf.set(pages, () => `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count 3 >>`);
    const input = pdf.save();
    const out = redactPdfiumSync(pdfium, input, []);
    const render = (bytes: Uint8Array) =>
      withDocument(pdfium, bytes, (doc) => [0, 1, 2].map((i) => renderPageRgba(pdfium, doc, i, 1)));
    const a = render(input),
      b = render(out);
    for (let i = 0; i < 3; i++) {
      expect([b[i].width, b[i].height]).toEqual([a[i].width, a[i].height]);
      let differ = 0;
      for (let k = 0; k < a[i].rgba.length; k += 4) if (Math.abs(a[i].rgba[k] - b[i].rgba[k]) > 40) differ++;
      expect(differ, `page ${i + 1}`).toBe(0);
    }
    expect(extractAll(pdfium, out).text).toBe(extractAll(pdfium, input).text);
  });
});

describe("hasUserUnit", () => {
  it("finds /UserUnit in plain objects and in Flate object streams", async () => {
    const plain = new RawPdf();
    plain.add(() => "<< /Type /Catalog /Pages 2 0 R >>");
    plain.add(() => "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
    plain.add(() => "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /UserUnit 10 >>");
    expect(hasUserUnit(plain.save())).toBe(true);
    const d = await PDFDocument.create();
    d.addPage().node.set(PDFName.of("UserUnit"), PDFNumber.of(10));
    expect(hasUserUnit(await d.save({ useObjectStreams: true }))).toBe(true);
    const e = await PDFDocument.create();
    e.addPage();
    expect(hasUserUnit(await e.save())).toBe(false);
  });
});

describe("replacement text and output", () => {
  it("uses spare box height for a complete review token and keeps it inside the original name's position", async () => {
    const pdf = await PDFDocument.create();
    const name = "Casey Samson Fisher";
    const token = "[CRIMINAL_OFFENCE_DATA_12]";
    pdf.addPage().drawText(`Filed by ${name}, per agreement.`, { x: 50, y: 600, size: 12 });
    const bytes = await pdf.save();
    const input = extractAll(pdfium, bytes);
    const items = spanItems(
      input,
      needleSpans(input.text, [name]).map((s) => ({ ...s, label: token })),
      "label",
    );
    const original = items[0].draw![0];
    function tokenBox(minFontSize: number) {
      const result = redactPdfiumSync(pdfium, bytes, items, { minFontSize });
      const { text, pages } = extractAll(pdfium, result);
      expect(text).toContain(token);
      expect(text).toContain(", per agreement.");
      expect(text).not.toContain(name);
      const start = text.indexOf(token);
      return spanToQuads(pages[0].geom, start, start + token.length)[0];
    }
    const normal = tokenBox(4);
    const reviewed = tokenBox(0);
    expect(reviewed[1] - reviewed[5]).toBeGreaterThan(1.3 * (normal[1] - normal[5]));
    expect(reviewed[0]).toBeGreaterThanOrEqual(original[0]);
    expect(reviewed[2]).toBeLessThanOrEqual(original[2]);
    expect(reviewed[1]).toBeLessThanOrEqual(original[1]);
    expect(reviewed[5]).toBeGreaterThanOrEqual(original[5]);
  });

  it("draws labels and plain text with the embedded font; the text is extractable; the font is embedded once", async () => {
    const d = await PDFDocument.create();
    const f = await d.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < 2; i++)
      d.addPage([400, 300]).drawText("Powod Jan Testowy, PESEL 44051401359.", { x: 20, y: 200, size: 12, font: f });
    const bytes = await d.save();
    const ex = extractAll(pdfium, bytes);
    const name = needleSpans(ex.text, ["Jan Testowy"]).map((s) => ({ ...s, label: "Osoba Łąkowa" }));
    const pesel = needleSpans(ex.text, ["44051401359"]).map((s) => ({ ...s, label: "[PERSON_IDENTIFIER]" }));
    const items = [...spanItems(ex, name, "text"), ...spanItems(ex, pesel, "label")];
    const out = await redactPdfium(pdfium, bytes, items, { style: "label", font: replacementFont() });
    const text = outputText(pdfium, out);
    expect(text.match(/Osoba Łąkowa/g)?.length).toBe(2);
    expect(text.match(/\[PERSON_IDENTIFIER\]/g)?.length).toBe(2);
    expect(text).not.toMatch(/Testowy|44051401359/);
    expect(rawContent(out).match(/\/FontFile2/g)?.length).toBe(1);
  });
});

describe("WASM heap", () => {
  it("does not grow over 200 documents (open, extract, redact, clean output, close)", async () => {
    const d = await PDFDocument.create();
    const f = await d.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < 3; i++)
      d.addPage().drawText(`Strona ${i} Jan Testowy 44051401359 koniec`, { x: 50, y: 700, size: 12, font: f });
    const bytes = await d.save();
    const once = () => {
      const ex = extractAll(pdfium, bytes);
      const items = spanItems(ex, needleSpans(ex.text, ["Jan Testowy", "44051401359"]), "label").map((it) => ({
        ...it,
        label: "[X]",
      }));
      redactPdfiumSync(pdfium, bytes, items, { style: "label", font: replacementFont() });
    };
    for (let i = 0; i < 20; i++) once(); // warm-up: caches, first growth
    const heap0 = pdfium.heapBytes();
    const probe0 = pdfium.malloc(1 << 20);
    pdfium.free(probe0);
    for (let i = 0; i < 200; i++) once();
    expect(pdfium.heapBytes()).toBe(heap0);
    // a large block lands at the same address: nothing was left allocated in between
    const probe1 = pdfium.malloc(1 << 20);
    pdfium.free(probe1);
    expect(probe1).toBe(probe0);
  }, 60_000);
});
