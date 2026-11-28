// Content a viewer does not show the way it is stored, with the PDFium engine: form fields with a value but no
// appearance stream, text outside the visible page area (CropBox), text in an optional-content layer that is off,
// and metadata attached to pictures or drawings inside the page resources. docs/privacy.md states what these tests
// pin down. Values are invented; 44051401359 is the published example PESEL.
import { beforeAll, describe, expect, it } from "vitest";
import { outputText, type Pdfium, redactPdfium } from "../../src/core/pdf/pdfium";
import { lit, RawPdf } from "./pdfium-fixtures";
import {
  extractAll,
  hasPdftotext,
  needleSpans,
  pdfiumEngine,
  pdftotext,
  rawContent,
  replacementFont,
  spanItems,
} from "./pdfium-helpers";

let pdfium: Pdfium;
beforeAll(async () => {
  pdfium = await pdfiumEngine();
});

/** A page whose only annotation is `widget` (a dictionary body without /P, /Rect and /Type). */
function onePage(content: string, annot: ((page: number) => string) | null, catalogExtra = "", pageExtra = "") {
  const pdf = new RawPdf();
  const cat = pdf.reserve();
  const pages = pdf.reserve();
  const page = pdf.reserve();
  const font = pdf.add(() => "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const c = pdf.add((h) => h.stream("", content));
  const a = annot ? pdf.add(() => annot(page)) : 0;
  pdf.set(
    page,
    () =>
      `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R /Helv ${font} 0 R >> >> /Contents ${c} 0 R ${a ? `/Annots [${a} 0 R]` : ""} ${pageExtra} >>`,
  );
  pdf.set(pages, () => `<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`);
  pdf.set(
    cat,
    () =>
      `<< /Type /Catalog /Pages ${pages} 0 R ${a ? `/AcroForm << /Fields [${a} 0 R] /NeedAppearances true /DA (/Helv 11 Tf 0 g) /DR << /Font << /Helv ${font} 0 R >> >> >>` : ""} ${catalogExtra} >>`,
  );
  return { pdf, font };
}

describe("form fields with a value but no appearance stream", { timeout: 30_000 }, () => {
  const cases = [
    ["text field", "/FT /Tx /T (pesel) /V (Jan Brakowy 44051401359)", "Jan Brakowy 44051401359"],
    ["choice field", "/FT /Ch /Ff 131072 /T (miasto) /V (Testowo Dolne) /Opt [(Testowo Dolne)]", "Testowo Dolne"],
  ] as const;
  for (const [label, dict, value] of cases) {
    it(`${label}: the value gets an appearance, is page text, is redactable, and is still reported`, async () => {
      const { pdf } = onePage(
        `BT /F1 12 Tf 72 760 Td ${lit("Wniosek")} Tj ET`,
        (page) =>
          `<< /Type /Annot /Subtype /Widget ${dict} /Rect [72 700 372 722] /P ${page} 0 R /F 4 /DA (/Helv 11 Tf 0 g) >>`,
      );
      const bytes = pdf.save();
      const ex = extractAll(pdfium, bytes);
      expect(ex.flattened).toBe(1);
      expect(ex.text).toContain(value);
      expect(ex.fields.map((f) => f.value)).toContain(value);
      // kept: the value is in the export as visible text
      expect(outputText(pdfium, await redactPdfium(pdfium, bytes, [], { style: "box" }))).toContain(value);
      // redacted: gone
      const out = await redactPdfium(pdfium, bytes, spanItems(ex, needleSpans(ex.text, [value]), "box"), {
        style: "box",
      });
      expect(outputText(pdfium, out)).not.toContain(value.split(" ")[0]);
      if (hasPdftotext) expect(pdftotext(out)).not.toContain(value.split(" ")[0]);
    });
  }

  it("a free-text box without appearance is drawn and extracted as well", () => {
    const { pdf } = onePage(
      `BT /F1 12 Tf 72 760 Td ${lit("Notatki")} Tj ET`,
      (page) =>
        `<< /Type /Annot /Subtype /FreeText /Rect [72 600 400 630] /P ${page} 0 R /Contents (Kontakt: anna.brakowa@example.com) /DA (/Helv 11 Tf 0 g) >>`,
    );
    expect(extractAll(pdfium, pdf.save()).text).toContain("anna.brakowa@example.com");
  });
});

describe("text the viewer does not show", { timeout: 30_000 }, () => {
  const content = [
    `BT /F1 12 Tf 100 700 Td ${lit("Widoczny tekst")} Tj ET`,
    `BT /F1 12 Tf 100 50 Td ${lit("Poza kadrem Kowalska 44051401359")} Tj ET`,
    `/OC /L1 BDC BT /F1 12 Tf 100 600 Td ${lit("Ukryta warstwa Nowakowska")} Tj ET EMC`,
  ].join(" ");
  const build = () => {
    const pdf = new RawPdf();
    const cat = pdf.reserve();
    const pages = pdf.reserve();
    const page = pdf.reserve();
    const font = pdf.add(() => "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    const ocg = pdf.add(() => "<< /Type /OCG /Name (Ukryta warstwa) >>");
    const c = pdf.add((h) => h.stream("", content));
    pdf.set(
      page,
      () =>
        `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 595 842] /CropBox [0 100 595 842] /Resources << /Font << /F1 ${font} 0 R >> /Properties << /L1 ${ocg} 0 R >> >> /Contents ${c} 0 R >>`,
    );
    pdf.set(pages, () => `<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`);
    pdf.set(
      cat,
      () =>
        `<< /Type /Catalog /Pages ${pages} 0 R /OCProperties << /OCGs [${ocg} 0 R] /D << /OFF [${ocg} 0 R] >> >> >>`,
    );
    return pdf.save();
  };

  it("text outside the CropBox and in a layer that is off is extracted, so it is detected and redactable", async () => {
    const bytes = build();
    const ex = extractAll(pdfium, bytes);
    expect(ex.text).toContain("Poza kadrem Kowalska 44051401359");
    expect(ex.text).toContain("Ukryta warstwa Nowakowska");
    const out = await redactPdfium(
      pdfium,
      bytes,
      spanItems(ex, needleSpans(ex.text, ["Kowalska 44051401359", "Nowakowska"]), "box"),
      { style: "box" },
    );
    const text = outputText(pdfium, out);
    expect(text).not.toMatch(/Kowalska|44051401359|Nowakowska/);
    expect(text).toContain("Widoczny tekst");
    if (hasPdftotext) expect(pdftotext(out)).not.toMatch(/Kowalska|44051401359|Nowakowska/);
  });

  it("not redacted, both stay in the file; the layer setting does not (the layer is visible in the export)", async () => {
    const out = await redactPdfium(pdfium, build(), [], { style: "box" });
    const raw = rawContent(out);
    expect(raw).toContain("Poza kadrem Kowalska");
    expect(raw).toContain("Ukryta warstwa Nowakowska");
    expect(raw).not.toMatch(/\/OCProperties/);
  });
});

describe("metadata attached to pictures and drawings in the page resources", { timeout: 30_000 }, () => {
  const build = () => {
    const pdf = new RawPdf();
    const cat = pdf.reserve();
    const pages = pdf.reserve();
    const page = pdf.reserve();
    const imgMeta = pdf.add((h) =>
      h.stream("/Type /Metadata /Subtype /XML", "<x:xmpmeta><dc:creator>MkImageXmpAuthor</dc:creator></x:xmpmeta>"),
    );
    const img = pdf.add((h) =>
      h.stream(
        `/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8 /Metadata ${imgMeta} 0 R`,
        Buffer.from([0, 255, 255, 0]),
      ),
    );
    const formMeta = pdf.add((h) =>
      h.stream("/Type /Metadata /Subtype /XML", "<x:xmpmeta><dc:creator>MkFormXmpAuthor</dc:creator></x:xmpmeta>"),
    );
    const form = pdf.add((h) =>
      h.stream(
        `/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Metadata ${formMeta} 0 R`,
        "0 0 1 rg 10 10 50 50 re f",
      ),
    );
    const c = pdf.add((h) => h.stream("", "q 100 0 0 100 100 600 cm /Im1 Do Q q 1 0 0 1 300 600 cm /Fx Do Q"));
    pdf.set(
      page,
      () =>
        `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 ${img} 0 R /Fx ${form} 0 R >> >> /Contents ${c} 0 R >>`,
    );
    pdf.set(pages, () => `<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`);
    pdf.set(cat, () => `<< /Type /Catalog /Pages ${pages} 0 R >>`);
    return pdf.save();
  };

  it("is listed at ingest, survives the box output when the object is untouched, and is gone once it is redacted", async () => {
    const bytes = build();
    const ex = extractAll(pdfium, bytes);
    expect(ex.fields.map((f) => f.value)).toEqual(expect.arrayContaining(["MkImageXmpAuthor", "MkFormXmpAuthor"]));
    const kept = rawContent(await redactPdfium(pdfium, bytes, [], { style: "box" }));
    // PDFium has no way to delete a key of an image or form dictionary: the export warns (export.ts) instead
    expect(kept).toContain("MkImageXmpAuthor");
    expect(kept).toContain("MkFormXmpAuthor");
    const box = (x0: number, y0: number, x1: number, y1: number) => [x0, y1, x1, y1, x0, y0, x1, y0] as never;
    const gone = rawContent(
      await redactPdfium(
        pdfium,
        bytes,
        [
          { page: 0, quads: [box(90, 590, 210, 710)], style: "box" },
          { page: 0, quads: [box(290, 590, 410, 710)], area: true },
        ],
        { style: "box", font: replacementFont() },
      ),
    );
    expect(gone).not.toMatch(/MkImageXmpAuthor|MkFormXmpAuthor/);
  });
});
