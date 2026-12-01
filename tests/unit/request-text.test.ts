import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { strToU8, unzipSync, zipSync } from "fflate";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { openDocx } from "../../src/core/docx";
import { ingestPdf } from "../../src/core/ingest/pdf";
import { projectRequestText, requestPageExclusion } from "../../src/core/ingest/request-text";
import { withDocument } from "../../src/core/pdf/pdfium/document";
import { buildPrefixedDocx, buildTortureDocx } from "./docx-fixtures";
import { redBlockPng, simplePage } from "./pdfium-fixtures";
import { pdfiumEngine } from "./pdfium-helpers";

const limits = { maxPages: 500, maxChars: 1_600_000 };
const body = "BT /F1 12 Tf 50 760 Td (Reviewed draft) Tj ET";
const wns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function wordFile(xml: string, style?: { type: string; xml: string }) {
  const entries = unzipSync(buildPrefixedDocx());
  entries["word/document.xml"] = strToU8(`<w:document xmlns:w="${wns}"><w:body>${xml}</w:body></w:document>`);
  if (style) {
    entries["word/custom-styles.xml"] = strToU8(style.xml);
    entries["word/_rels/document.xml.rels"] = strToU8(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="s" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${style.type}" Target="custom-styles.xml"/></Relationships>`,
    );
  }
  return zipSync(entries);
}
const para = (s: string) => `<w:p><w:r><w:t>${s}</w:t></w:r></w:p>`;

describe("plain-text request sources", () => {
  it("retains Markdown, tables and final Word text without private stories", async () => {
    const md = await projectRequestText(
      new TextEncoder().encode("# Draft\r\n\r\n**Ready**"),
      "txt",
      limits,
      pdfiumEngine,
    );
    expect(md.text).toBe("# Draft\n\n**Ready**");
    const word = await projectRequestText(buildTortureDocx().bytes, "docx", limits, pdfiumEngine);
    expect(word.text).toContain("Tomasz Lewandowski");
    expect(word.text).toContain("Strona\tRachunek\nMaria Zielińska\tIBAN PL61");
    expect(word.text).toContain("PL61 1090");
    expect(word.text).not.toMatch(
      /Ewa Malinowska|90090912345|Notatka bieżąca|Sprawdzić adres|mailto:|Katarzyna Wójcik/,
    );
  });
  it("omits direct hidden run properties and suppressed table content, keeping visible cell order", async () => {
    const xml =
      '<w:p><w:r><w:rPr><w:specVanish/><w:vanish w:val="off"/></w:rPr><w:t>Hidden one</w:t></w:r>' +
      "<w:r><w:rPr><w:webHidden/></w:rPr><w:t>Hidden two</w:t></w:r>" +
      '<w:r><w:rPr><w:specVanish w:val="false"/></w:rPr><w:t>Visible body</w:t></w:r></w:p>' +
      `<w:tbl><w:tr><w:trPr><w:hidden/></w:trPr><w:tc>${para("Hidden row")}</w:tc></w:tr>` +
      `<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr>${para("Continued cell")}</w:tc><w:tc>${para("Visible cell")}</w:tc></w:tr></w:tbl>`;
    const result = await projectRequestText(wordFile(xml), "docx", limits, pdfiumEngine);
    expect(result.text).toBe("Visible body\n\n\tVisible cell");
  });
  it.each(["styles", "stylesWithEffects"])("refuses inherited hidden styles in %s", async (type) => {
    const style = {
      type,
      xml: `<word-format:styles xmlns:word-format="${wns}"><word-format:docDefaults><word-format:rPrDefault><word-format:rPr><word-format:specVanish/></word-format:rPr></word-format:rPrDefault></word-format:docDefaults></word-format:styles>`,
    };
    await expect(
      projectRequestText(wordFile(para("Hidden body"), style), "docx", limits, pdfiumEngine),
    ).rejects.toThrow("hidden-text styles");
    const disabled = {
      ...style,
      xml: style.xml.replace("<word-format:specVanish/>", '<word-format:specVanish word-format:val="0"/>'),
    };
    expect((await projectRequestText(wordFile(para("Visible"), disabled), "docx", limits, pdfiumEngine)).text).toBe(
      "Visible",
    );
  });
  it("requires a final Word copy when accepting a tracked cell deletion would change the table structure", async () => {
    const xml = `<w:tbl><w:tr><w:tc><w:tcPr><w:cellDel w:id="1"/></w:tcPr>${para("Removed cell")}</w:tc></w:tr></w:tbl>`;
    await expect(projectRequestText(wordFile(xml), "docx", limits, pdfiumEngine)).rejects.toThrow(
      "tracked cell changes",
    );
  });
  it("emits page numbers and plain PDF text", async () => {
    const { pdf } = simplePage(body);
    const result = await projectRequestText(pdf.save(), "pdf", limits, pdfiumEngine);
    expect(result.text).toBe("Page 1\nReviewed draft");
  });
  it("maps visible Word text to native offsets even around deleted rows, hidden runs and repeated words", async () => {
    const row = `<w:tbl><w:tr><w:trPr><w:del w:id="1"/></w:trPr><w:tc>${para("deleted row")}</w:tc></w:tr></w:tbl>`;
    const input = wordFile(
      para("Repeated") +
        row +
        "<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>Repeated</w:t></w:r><w:r><w:t>Repeated visible</w:t></w:r></w:p>",
    );
    const nativeText = (await openDocx(input)).extraction.text;
    const out = await projectRequestText(input, "docx", limits, pdfiumEngine, { nativeText });
    expect(out.text).not.toContain("deleted row");
    expect(out.text.match(/Repeated/g)).toHaveLength(2);
    for (const { start, end, outputStart } of out.ranges) {
      expect(out.text.slice(outputStart, outputStart + end - start)).toBe(nativeText.slice(start, end));
    }
    expect(out.ranges.at(-1)?.start).toBe(nativeText.lastIndexOf("Repeated visible"));
  });
  it("accepts contrasting cell fills and rectangular clips around ordinary text", async () => {
    const { pdf } = simplePage("1 g 40 735 215 55 re f 0 g 40 735 215 55 re W n " + body);
    const bytes = pdf.save();
    const { text: nativeText } = ingestPdf(await pdfiumEngine(), bytes, limits);
    const result = await projectRequestText(bytes, "pdf", limits, pdfiumEngine, { nativeText });
    expect(result.text).toBe("Page 1\nReviewed draft");
    expect(result.ranges).toEqual([{ start: 0, end: nativeText.length, outputStart: 7, page: 0 }]);
  });
  it("continues to omit genuinely clipped glyphs and catches native offset mismatches", async () => {
    const { pdf } = simplePage("55 735 200 60 re W n " + body);
    await expect(projectRequestText(pdf.save(), "pdf", limits, pdfiumEngine)).rejects.toThrow("clipped");
    await expect(
      projectRequestText(simplePage(body).pdf.save(), "pdf", limits, pdfiumEngine, { nativeText: "Changed" }),
    ).rejects.toThrow("differs from the reviewed source");
  });
  it("returns a single private omission notice for a scan, including pages already excluded in review", async () => {
    const doc = await PDFDocument.create();
    const image = await doc.embedPng(redBlockPng(2, 2, [0, 0, 1, 1]));
    for (let i = 0; i < 2; i++) doc.addPage([120, 140]).drawImage(image, { width: 120, height: 100 });
    const bytes = await doc.save();
    const { text: nativeText } = ingestPdf(await pdfiumEngine(), bytes, limits);
    const notice = { imageOnly: true, text: "", ranges: [], warnings: ["Image-only PDF. Skipped in the text copy."] };
    for (const excludedPages of [[], [0, 1]]) {
      expect(await projectRequestText(bytes, "pdf", limits, pdfiumEngine, { nativeText, excludedPages })).toEqual(
        notice,
      );
    }
    await expect(projectRequestText(bytes, "pdf", limits, pdfiumEngine, { nativeText: "\fChanged" })).rejects.toThrow(
      "differs from the reviewed source",
    );

    // A mostly scanned page can contain native text; even an excluded caption prevents image-only classification.
    const captioned = await PDFDocument.load(bytes);
    captioned.getPage(1).drawText("Caption", { x: 10, y: 118, size: 10 });
    const withCaption = await captioned.save();
    expect(ingestPdf(await pdfiumEngine(), withCaption, limits).text).toContain("Caption");
    await expect(projectRequestText(withCaption, "pdf", limits, pdfiumEngine)).rejects.toThrow("No reviewable text");
    await expect(projectRequestText(withCaption, "pdf", limits, pdfiumEngine, { excludedPages: [1] })).rejects.toThrow(
      "excluded in review",
    );
  });
  const scanned = resolve("tests/corpus/out/pdf/edge-03-pdf-tylko-obraz-pl.pdf");
  it.runIf(existsSync(scanned))(
    "skips the two-page image-only corpus PDF without producing outgoing text",
    async () => {
      const bytes = readFileSync(scanned);
      const { text: nativeText } = ingestPdf(await pdfiumEngine(), bytes, limits);
      const result = await projectRequestText(bytes, "pdf", limits, pdfiumEngine, { nativeText });
      expect(result).toEqual({
        imageOnly: true,
        text: "",
        ranges: [],
        warnings: ["Image-only PDF. Skipped in the text copy."],
      });
    },
  );
  const reportedFiles = [
    ["ck-02-faktura-fv-2023-05-012", 1],
    ["ck-05-wezwanie-do-zaplaty", 1],
    ["ck-07-odpowiedz-na-pozew", 2],
    ["ck-08-wyrok-z-uzasadnieniem", 4],
    ["edge-01-uklad-dwukolumnowy-pl", 5],
  ] as const;
  for (const [name, count] of reportedFiles) {
    const path = resolve("tests/corpus/out/pdf", name + ".pdf");
    it.runIf(existsSync(path))(`keeps every readable native page of ${name}`, async () => {
      const bytes = readFileSync(path),
        engine = await pdfiumEngine();
      const { text: nativeText, pdf } = ingestPdf(engine, bytes, limits);
      const result = await projectRequestText(bytes, "pdf", limits, pdfiumEngine, { nativeText });
      expect(result.ranges).toHaveLength(count);
      expect(result.warnings).toEqual([]);
      for (const [i, { start, end, outputStart, page }] of result.ranges.entries()) {
        expect(page).toBe(i);
        expect([start, end]).toEqual([pdf!.pages[i].start, pdf!.pages[i].end]);
        expect(result.text.slice(outputStart, outputStart + end - start)).toBe(nativeText.slice(start, end));
      }
      if (name === "ck-07-odpowiedz-na-pozew") {
        const subset = await projectRequestText(bytes, "pdf", limits, pdfiumEngine, { nativeText, excludedPages: [0] });
        expect(subset.text).toBe("Page 2\n" + nativeText.slice(pdf!.pages[1].start));
        expect(subset.warnings).toEqual(["Page 1 omitted (excluded in review)."]);
      }
    });
  }
  it("omits a page when its text object is inactive", async () => {
    const engine = await pdfiumEngine();
    const { pdf } = simplePage(body);
    withDocument(engine, pdf.save(), (doc) =>
      doc.withPage(0, (page) => {
        expect(requestPageExclusion(engine, page)).toBeUndefined();
        const text = engine.x.FPDFPage_GetObject(page, 0);
        expect(engine.x.FPDFPageObj_SetIsActive(text, 0)).toBeTruthy();
        expect(requestPageExclusion(engine, page)).toMatch(/inactive/);
      }),
    );
  });
  it.each([
    [body + " 0 g 40 746 180 40 re f", {}, "covering text"],
    ["0 g 40 746 180 40 re f " + body, {}, "covering text"],
    [body + " BT /F1 12 Tf 50 760 Td (Overprinted) Tj ET", {}, "overlapping text"],
    ["/Span << /ActualText (Private replacement) >> BDC " + body + " EMC", {}, "alternative extraction text"],
    ["1 1 0 rg " + body, {}, "very light text"],
    [body, { pageExtra: "/CropBox [0 0 300 200]" }, "outside the page"],
    ["BT /F1 12 Tf 3 Tr 50 760 Td (Invisible details) Tj ET", {}, "rendering"],
    ["", {}, "no readable text"],
  ] as const)("rejects a fully omitted PDF (%s)", async (content, opts, reason) => {
    const { pdf } = simplePage(content, opts);
    await expect(projectRequestText(pdf.save(), "pdf", limits, pdfiumEngine)).rejects.toThrow(reason);
  });
  it("omits text in optional-content layers", async () => {
    const { pdf, catalog, pages, page, font } = simplePage("");
    const ocg = pdf.add(() => "<< /Type /OCG /Name (Private) >>");
    const stream = pdf.add((h) => h.stream("", "/OC /Private BDC " + body + " EMC"));
    pdf.set(
      catalog,
      () =>
        `<< /Type /Catalog /Pages ${pages} 0 R /OCProperties << /OCGs [${ocg} 0 R] /D << /OFF [${ocg} 0 R] >> >> >>`,
    );
    pdf.set(
      page,
      () =>
        `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> /Properties << /Private ${ocg} 0 R >> >> /Contents ${stream} 0 R >>`,
    );
    await expect(projectRequestText(pdf.save(), "pdf", limits, pdfiumEngine)).rejects.toThrow("layers");
  });
  it("omits a link annotation with a supplied appearance layer", async () => {
    const { pdf, page, contents, pages, font } = simplePage(body);
    const appearance = pdf.add((h) =>
      h.stream("/Type /XObject /Subtype /Form /BBox [0 0 200 40]", "0 g 0 0 200 40 re f"),
    );
    const annot = pdf.add(
      () => `<< /Type /Annot /Subtype /Link /Rect [40 745 240 785] /AP << /N ${appearance} 0 R >> >>`,
    );
    pdf.set(
      page,
      () =>
        `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${contents} 0 R /Annots [${annot} 0 R] >>`,
    );
    await expect(projectRequestText(pdf.save(), "pdf", limits, pdfiumEngine)).rejects.toThrow("annotations");
  });
});
