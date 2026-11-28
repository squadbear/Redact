// Capability probes against the PDFium engine only, each a small synthetic PDF for a case the
// generated corpus does not cover. Every probe runs the export flow (flatten, extract, redact every occurrence of the
// needles, build the clean output) and checks the output with independent readers: raw bytes with inflated streams,
// PDFium's own extraction of the output, poppler's pdftotext when installed, rendered pixels.
// Values are synthetic: 44051401359 and PL61109010140000071219812874 are published examples, names are invented.
import {
  concatTransformationMatrix,
  degrees,
  drawObject,
  PDFDocument,
  PDFName,
  PDFString,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  StandardFonts,
} from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { rectToQuad } from "../../src/core/pdf/geometry";
import {
  outputText,
  PdfDoc,
  type Pdfium,
  pageFrame,
  type RedactionItem,
  redactPdfium,
  renderPageRgba,
  withDocument,
} from "../../src/core/pdf/pdfium";
import { lit, RawPdf, redBlockPng, simplePage } from "./pdfium-fixtures";
import {
  extractAll,
  hasPdftotext,
  needleSpans,
  pdfiumEngine,
  pdftotext,
  rawContent,
  rawHas,
  redPixelPairs,
  replacementFont,
  spanItems,
  stripWhitespace,
} from "./pdfium-helpers";

const PESEL = "44051401359";
const NAME = "Marianna Probowna";
const MAIL = "marianna.probowna@example.com";
const SCAN = redBlockPng(200, 100, [50, 25, 50, 25]); // 1250 red pixels

let pdfium: Pdfium;
beforeAll(async () => {
  pdfium = await pdfiumEngine();
});

/** The export flow for `needles` (+ extra items); returns the output and what each reader still finds. */
async function exportNeedles(
  bytes: Uint8Array,
  needles: string[],
  extra: RedactionItem[] = [],
  opts: { drawBoxes?: boolean } = {},
) {
  const ex = extractAll(pdfium, bytes);
  const spans = needleSpans(ex.text, needles);
  const items = [...spanItems(ex, spans, "box"), ...extra];
  const out = await redactPdfium(pdfium, bytes, items, { style: "box", font: replacementFont(), ...opts });
  const own = outputText(pdfium, out);
  const texts = [stripWhitespace(own), ...(hasPdftotext ? [stripWhitespace(pdftotext(out))] : [])];
  const raw = rawContent(out);
  return {
    ex,
    located: spans.length,
    out,
    own,
    readable: needles.filter((n) => texts.some((t) => t.includes(stripWhitespace(n)))),
    inRaw: needles.filter((n) => rawHas(raw, n)),
  };
}

const kept = (text: string, words: string[]) =>
  words.filter((w) => !stripWhitespace(text).includes(stripWhitespace(w)));

describe("capability probes", { timeout: 30_000 }, () => {
  it("picture under a box: the covered pixels are blanked in the image data", async () => {
    const d = await PDFDocument.create();
    const p = d.addPage([595, 842]);
    p.drawImage(await d.embedPng(SCAN), { x: 100, y: 500, width: 400, height: 200 });
    const bytes = await d.save();
    expect(redPixelPairs(bytes)).toBeGreaterThan(500); // the input has the red block
    // red block: image x 50..100, y 25..50 of 200x100 -> page x 200..300, y 600..650
    const box = rectToQuad([195, 595, 305, 655]);
    const { out } = await exportNeedles(bytes, [], [{ page: 0, quads: [box], style: "box" }], { drawBoxes: false });
    expect(redPixelPairs(out)).toBe(0);
    withDocument(pdfium, out, (doc) => {
      const { rgba, width, height } = renderPageRgba(pdfium, doc, 0, 1);
      let red = 0,
        grey = 0;
      for (let k = 0; k < width * height * 4; k += 4) {
        if (rgba[k] > 200 && rgba[k + 1] < 60) red++;
        if (Math.abs(rgba[k] - 200) < 8 && Math.abs(rgba[k + 1] - 200) < 8) grey++;
      }
      expect(red).toBe(0);
      expect(grey).toBeGreaterThan(50_000); // the rest of the picture is still there
    });
  });

  it("whole-page blackout: picture and text are gone from the file, the page is dark", async () => {
    const d = await PDFDocument.create();
    const p = d.addPage([595, 842]);
    p.drawImage(await d.embedPng(SCAN), { x: 0, y: 0, width: 595, height: 842 });
    p.drawText(`PESEL ${PESEL}`, { x: 50, y: 400, size: 12, font: await d.embedFont(StandardFonts.Helvetica) });
    const bytes = await d.save();
    const r = await exportNeedles(bytes, [], [{ page: 0, quads: [], fullPage: true, style: "box" }]);
    expect(redPixelPairs(r.out)).toBe(0);
    expect(rawHas(rawContent(r.out), PESEL)).toBe(false);
    expect(r.own.replace(/\s/g, "")).toBe("");
    withDocument(pdfium, r.out, (doc) => {
      const { rgba } = renderPageRgba(pdfium, doc, 0, 0.3);
      let max = 0;
      for (let k = 0; k < rgba.length; k += 4) max = Math.max(max, rgba[k], rgba[k + 1], rgba[k + 2]);
      expect(max).toBeLessThan(60);
    });
  });

  it("invisible text (OCR layer, render mode 3) is found and removed, its neighbours stay", async () => {
    const { pdf } = simplePage(`BT /F1 12 Tf 3 Tr 72 700 Td ${lit(`Skan: PESEL ${PESEL} ${NAME} koniec`)} Tj ET`);
    const r = await exportNeedles(pdf.save(), [PESEL, NAME]);
    expect(r.located).toBe(2);
    expect(r.readable).toEqual([]);
    expect(r.inRaw).toEqual([]);
    expect(kept(r.own, ["Skan:", "koniec"])).toEqual([]);
  });

  for (const rot of [90, 180, 270]) {
    it(`page rotated ${rot}: found, removed, neighbours kept, rotation and boxes preserved`, async () => {
      const d = await PDFDocument.create();
      const p = d.addPage([595, 842]);
      p.setRotation(degrees(rot));
      const f = await d.embedFont(StandardFonts.Helvetica);
      p.drawText(`Wnioskodawca ${NAME} PESEL ${PESEL} zamieszkaly w Warszawie`, { x: 50, y: 700, size: 12, font: f });
      p.drawText("Linia ponizej zostaje bez zmian", { x: 50, y: 684, size: 12, font: f });
      const bytes = await d.save();
      const r = await exportNeedles(bytes, [PESEL, NAME]);
      expect(r.located).toBe(2);
      expect(r.readable).toEqual([]);
      expect(r.inRaw).toEqual([]);
      expect(kept(r.own, ["Wnioskodawca", "zamieszkaly w Warszawie", "Linia ponizej zostaje bez zmian"])).toEqual([]);
      const frame = withDocument(pdfium, r.out, (doc) => pageFrame(pdfium, doc.handle, 0));
      expect(frame.rotate).toBe(rot);
      expect(frame.mediaBox).toEqual([0, 0, 595, 842]);
      // word positions in user space are unchanged
      const before = r.ex.pages[0].geom.lines.slice(0, 2);
      const after = extractAll(pdfium, r.out).pages[0].geom.lines.slice(0, 2);
      expect(Math.abs(after[0] - before[0]) + Math.abs(after[1] - before[1])).toBeLessThan(0.01);
    });
  }

  it("slanted and vertical text: found and removed; vertical neighbours kept (35° neighbours: see limitation)", async () => {
    const d = await PDFDocument.create();
    const p = d.addPage([595, 842]);
    const f = await d.embedFont(StandardFonts.Helvetica);
    p.drawText(`Znak wodny ${NAME} ${PESEL} poufne`, { x: 120, y: 200, size: 14, font: f, rotate: degrees(35) });
    p.drawText(`Margines ${MAIL} koniec`, { x: 40, y: 300, size: 10, font: f, rotate: degrees(90) });
    p.drawText("Zwykla linia tekstu obok", { x: 150, y: 600, size: 12, font: f });
    const r = await exportNeedles(await d.save(), [PESEL, NAME, MAIL]);
    expect(r.located).toBe(3);
    expect(r.readable).toEqual([]);
    expect(r.inRaw).toEqual([]);
    expect(kept(r.own, ["Margines", "koniec", "Zwykla linia tekstu obok", "Znak wod", "oufne"])).toEqual([]);
    // Limitation of @embedpdf/pdfium 2.15.1 (the previous engine behaved the same): a glyph is tested against the
    // bounding box of a rotated quad, so on a 35° line the glyph next to a mention can go too ("wodny" -> "wodn").
  });

  it("form field, note, text box and link: their text is found and removed everywhere", async () => {
    const d = await PDFDocument.create();
    const p = d.addPage([595, 842]);
    const f = await d.embedFont(StandardFonts.Helvetica);
    p.drawText("Formularz zgloszeniowy", { x: 50, y: 780, size: 14, font: f });
    const tf = d.getForm().createTextField("wnioskodawca.pesel");
    tf.setText(`${NAME} ${PESEL}`);
    tf.addToPage(p, { x: 50, y: 700, width: 300, height: 22, font: f });
    const ctx = d.context;
    const fontRef = f.ref;
    const apFree = ctx.register(
      ctx.stream(`BT /F1 11 Tf 2 8 Td (Kontakt: ${MAIL}) Tj ET`, {
        Type: "XObject",
        Subtype: "Form",
        BBox: [0, 0, 350, 30],
        Resources: { Font: { F1: fontRef } },
      }),
    );
    const freeText = ctx.obj({
      Type: "Annot",
      Subtype: "FreeText",
      Rect: [50, 200, 400, 230],
      Contents: PDFString.of(`Kontakt: ${MAIL}`),
      DA: PDFString.of("/F1 11 Tf 0 g"),
      AP: { N: apFree },
    });
    const note = ctx.obj({
      Type: "Annot",
      Subtype: "Text",
      Rect: [420, 200, 440, 220],
      Contents: PDFString.of(`Zadzwonic do ${NAME}`),
      T: PDFString.of(`Recenzent ${NAME}`),
    });
    const link = ctx.obj({
      Type: "Annot",
      Subtype: "Link",
      Rect: [50, 300, 250, 320],
      A: { S: "URI", URI: PDFString.of(`mailto:${MAIL}`) },
    });
    const annots = p.node.Annots() ?? ctx.obj([]);
    for (const a of [freeText, note, link]) annots.push(ctx.register(a));
    p.node.set(PDFName.of("Annots"), annots);
    const r = await exportNeedles(await d.save(), [PESEL, NAME, MAIL]);
    expect(r.ex.flattened).toBe(3); // widget, FreeText, note (the link is not counted)
    expect(r.located).toBeGreaterThanOrEqual(3); // field value (NAME, PESEL) and text box (MAIL) are page text now
    expect(r.readable).toEqual([]);
    expect(r.inRaw).toEqual([]);
    expect(r.own).toContain("Formularz zgloszeniowy");
  });

  it("an earlier revision of the file is dropped", async () => {
    const { pdf, contents } = simplePage(`BT /F1 12 Tf 72 700 Td ${lit(`Wersja pierwsza ${PESEL}`)} Tj ET`);
    pdf.revise(
      new Map([[contents, (h) => h.stream("", `BT /F1 12 Tf 72 700 Td ${lit("Wersja druga, bez danych")} Tj ET`)]]),
    );
    const bytes = pdf.save();
    expect(rawHas(rawContent(bytes), PESEL)).toBe(true);
    const r = await exportNeedles(bytes, [PESEL]);
    expect(r.located).toBe(0);
    expect(r.inRaw).toEqual([]);
    expect(r.own).toContain("Wersja druga");
  });

  for (const [label, encrypt] of [
    ["owner password only (RC4 128)", { owner: "wlasciciel" }],
    ["owner password only, cross-reference stream", { owner: "wlasciciel", xrefStream: true }],
  ] as const) {
    it(`encrypted, ${label}: opened, redacted, saved without encryption`, async () => {
      const { pdf } = simplePage(`BT /F1 12 Tf 72 700 Td ${lit(`Poufne ${PESEL} koniec`)} Tj ET`);
      const bytes = pdf.save({ encrypt: { owner: encrypt.owner }, xrefStream: "xrefStream" in encrypt });
      expect(rawHas(rawContent(bytes), PESEL)).toBe(false); // encrypted on disk
      const r = await exportNeedles(bytes, [PESEL]);
      expect(r.ex.report.encrypted).toBe(true);
      expect(r.located).toBe(1);
      expect(r.readable).toEqual([]);
      expect(r.inRaw).toEqual([]);
      expect(Buffer.from(r.out).toString("latin1")).not.toMatch(/\/Encrypt\b/);
      expect(r.own).toContain("koniec");
    });
  }

  for (const [label, damage] of [
    ["cross-reference table cut off", (b: Buffer) => b.subarray(0, b.lastIndexOf("xref"))],
    [
      "wrong cross-reference offset",
      (b: Buffer) => {
        const c = Buffer.from(b);
        c.write("startxref\n9999999", c.lastIndexOf("startxref"), "latin1");
        return c;
      },
    ],
    [
      "800 bytes of junk before the header",
      (b: Buffer) => Buffer.concat([Buffer.from("junk before header\n".repeat(40)), b]),
    ],
  ] as const) {
    it(`damaged file (${label}): opened, all pages read, redacted`, async () => {
      const d = await PDFDocument.create();
      const f = await d.embedFont(StandardFonts.Helvetica);
      for (let i = 0; i < 3; i++)
        d.addPage([595, 842]).drawText(`Strona ${i + 1} PESEL ${PESEL} koniec`, { x: 50, y: 700, size: 12, font: f });
      const good = Buffer.from(await d.save({ useObjectStreams: false }));
      const r = await exportNeedles(new Uint8Array(damage(good)), [PESEL]);
      expect((r.ex.text.match(/Strona/g) ?? []).length).toBe(3);
      expect(r.located).toBe(3);
      expect(r.readable).toEqual([]);
      expect(r.inRaw).toEqual([]);
      if (label !== "800 bytes of junk before the header") expect(r.ex.report.repaired).toBe(true);
    });
  }

  it("boxed (comb) field with digits drawn out of order: read as one number, removed, neighbours kept", async () => {
    const d = await PDFDocument.create();
    const p = d.addPage([595, 842]);
    const f = await d.embedFont(StandardFonts.Helvetica);
    p.drawText("Numer PESEL", { x: 50, y: 720, size: 10, font: f });
    for (const i of [5, 0, 9, 2, 7, 1, 10, 4, 3, 8, 6])
      p.drawText(PESEL[i], { x: 50 + i * 14.9, y: 700, size: 12, font: f });
    p.drawText("Imie i nazwisko", { x: 300, y: 700, size: 12, font: f });
    const r = await exportNeedles(await d.save(), [PESEL]);
    expect(r.ex.text).toContain(PESEL);
    expect(r.readable).toEqual([]);
    expect(r.inRaw).toEqual([]);
    expect(kept(r.own, ["Numer PESEL", "Imie i nazwisko"])).toEqual([]);
    expect(r.own.replace(/\D/g, "")).toBe("");
  });

  it("text inside a form XObject used on two pages is removed from both", async () => {
    const pdf = new RawPdf();
    const catalog = pdf.reserve();
    const pages = pdf.reserve();
    const font = pdf.add(() => "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    const form = pdf.add((h) =>
      h.stream(
        `/Type /XObject /Subtype /Form /BBox [0 0 400 40] /Matrix [1 0 0 1 0 0] /Resources << /Font << /F1 ${font} 0 R >> >>`,
        `BT /F1 11 Tf 5 15 Td ${lit(`Naglowek ${NAME} stopka`)} Tj ET`,
      ),
    );
    const kids: number[] = [];
    for (let i = 0; i < 2; i++) {
      const c = pdf.add((h) =>
        h.stream("", `q 1 0 0 1 50 760 cm /Fx Do Q BT /F1 12 Tf 72 700 Td ${lit(`Strona ${i + 1}`)} Tj ET`),
      );
      kids.push(
        pdf.add(
          () =>
            `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> /XObject << /Fx ${form} 0 R >> >> /Contents ${c} 0 R >>`,
        ),
      );
    }
    pdf.set(catalog, () => `<< /Type /Catalog /Pages ${pages} 0 R >>`);
    pdf.set(pages, () => `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count 2 >>`);
    const r = await exportNeedles(pdf.save(), [NAME]);
    expect(r.located).toBe(2);
    expect(r.readable).toEqual([]);
    expect(r.inRaw).toEqual([]);
    expect(kept(r.own, ["Naglowek", "stopka", "Strona 1", "Strona 2"])).toEqual([]);
  });

  it("area item over text, a picture and a drawing: the region renders blank without boxes; touched drawings stay", async () => {
    const d = await PDFDocument.create();
    const p = d.addPage([595, 842]);
    const f = await d.embedFont(StandardFonts.Helvetica);
    p.drawText(`Podpis ${NAME}`, { x: 110, y: 610, size: 12, font: f });
    p.drawImage(await d.embedPng(SCAN), { x: 300, y: 590, width: 80, height: 40 });
    p.drawCircle({ x: 220, y: 660, size: 15, color: rgb(0, 0, 0.8) }); // a "stamp", fully inside the area
    p.drawLine({ start: { x: 0, y: 600 }, end: { x: 595, y: 600 }, thickness: 1, color: rgb(0, 0, 0) }); // 42% under the area
    p.drawText("Tekst poza ramka", { x: 110, y: 500, size: 12, font: f });
    const area: [number, number, number, number] = [100, 580, 350, 690];
    const r = await exportNeedles(await d.save(), [], [{ page: 0, quads: [rectToQuad(area)], area: true }], {
      drawBoxes: false,
    });
    expect(stripWhitespace(r.own)).toBe("Tekstpozaramka");
    expect(redPixelPairs(r.out)).toBe(0);
    withDocument(pdfium, r.out, (doc) => {
      const { rgba, width } = renderPageRgba(pdfium, doc, 0, 1);
      const px = (x: number, y: number) => 4 * ((842 - y) * width + x);
      let ink = 0;
      for (let y = area[1] + 2; y < area[3] - 2; y++) {
        for (let x = area[0] + 2; x < area[2] - 2; x++) {
          if (y >= 598 && y <= 602) continue; // the long line stays where it crosses the area
          const k = px(x, y);
          if (rgba[k] < 245 || rgba[k + 1] < 245 || rgba[k + 2] < 245) ink++;
        }
      }
      expect(ink).toBe(0);
      // the line outside the area is still drawn
      expect(rgba[px(50, 600)]).toBeLessThan(128);
      expect(rgba[px(500, 600)]).toBeLessThan(128);
      // the part of the picture outside the area is still there
      expect(Math.abs(rgba[px(370, 615)] - 200)).toBeLessThan(10);
    });
    // with boxes (the export always draws them) the region is black
    const boxed = await redactPdfium(pdfium, await d.save(), [{ page: 0, quads: [rectToQuad(area)], area: true }], {
      style: "label",
    });
    withDocument(pdfium, boxed, (doc) => {
      const { rgba, width } = renderPageRgba(pdfium, doc, 0, 1);
      expect(rgba[4 * ((842 - 640) * width + 250)]).toBeLessThan(20);
    });
  });

  it("area item over a drawing and a picture inside a form XObject: removed from the saved file", async () => {
    const d = await PDFDocument.create();
    const p = d.addPage([595, 842]);
    const img = await d.embedPng(SCAN);
    const ctx = d.context;
    // the "stamp": a filled square and the picture, drawn inside a form XObject placed with a cm translation
    const form = ctx.register(
      ctx.stream("0 0 0.8 rg 10 10 60 60 re f q 80 0 0 40 80 20 cm /Im0 Do Q", {
        Type: "XObject",
        Subtype: "Form",
        BBox: [0, 0, 200, 100],
        Resources: { XObject: { Im0: img.ref } },
      }),
    );
    const name = p.node.newXObject("Stamp", form);
    p.pushOperators(
      pushGraphicsState(),
      concatTransformationMatrix(1, 0, 0, 1, 100, 500),
      drawObject(name),
      popGraphicsState(),
    );
    p.drawText("Tekst poza ramka", { x: 100, y: 300, size: 12, font: await d.embedFont(StandardFonts.Helvetica) });
    const bytes = await d.save();
    expect(redPixelPairs(bytes)).toBeGreaterThan(500);
    // the whole form box (removed whole), and only its contents (form 56% covered: entered, the square removed)
    for (const area of [
      [95, 495, 300, 600],
      [105, 505, 265, 575],
    ] as [number, number, number, number][]) {
      const r = await exportNeedles(bytes, [], [{ page: 0, quads: [rectToQuad(area)], area: true }], {
        drawBoxes: false,
      });
      expect(redPixelPairs(r.out)).toBe(0);
      expect(r.own).toContain("Tekst poza ramka");
      withDocument(pdfium, r.out, (doc) => {
        const { rgba, width } = renderPageRgba(pdfium, doc, 0, 1);
        let ink = 0;
        for (let y = 842 - area[3] + 2; y < 842 - area[1] - 2; y++)
          for (let x = area[0] + 2; x < area[2] - 2; x++) if (rgba[4 * (y * width + x)] < 245) ink++;
        expect(ink).toBe(0);
      });
    }
  });

  it("documents with several pages keep their order and count; the blank helper pages leave the source again", async () => {
    const d = await PDFDocument.create();
    const f = await d.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < 5; i++)
      d.addPage([595, 842]).drawText(`Strona numer ${i + 1}`, { x: 50, y: 700, size: 12, font: f });
    const bytes = await d.save();
    const out = await redactPdfium(pdfium, bytes, [], { style: "box" });
    expect(extractAll(pdfium, out).pages.map((p) => p.geom.text)).toEqual(
      [1, 2, 3, 4, 5].map((i) => `Strona numer ${i}`),
    );
    const doc = PdfDoc.open(pdfium, bytes);
    try {
      const { buildCleanDocument } = await import("../../src/core/pdf/pdfium");
      buildCleanDocument(pdfium, doc);
      expect(doc.pageCount).toBe(5);
    } finally {
      doc.close();
    }
  });
});
