// Hidden data: a file carrying every hidden carrier of personal data is exported, and none of the
// marker values may appear in the output: not in the raw bytes, not in any inflated stream, not in poppler's text;
// an independent reader (pdf-lib) must find none of the carrier keys. Two variants: cross-reference stream with an
// earlier revision, and owner-password RC4 encryption with an earlier revision. The ingest side must report the
// carriers (hidden-data report). All values are invented.
import { PDFArray, PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { openFlattened, PdfDoc, PdfEngineError, type Pdfium, redactPdfium } from "../../src/core/pdf/pdfium";
import { lit, RawPdf } from "./pdfium-fixtures";
import {
  extractAll,
  hasPdftotext,
  pdfiumEngine,
  pdftotext,
  rawContent,
  rawHas,
  replacementFont,
} from "./pdfium-helpers";

/** One marker per carrier, so a failure names the carrier that survived. */
const M = {
  infoAuthor: "MkInfoAuthorQx",
  infoTitle: "Żaneta Markerowska-Tytuł",
  infoCustom: "MkInfoCustomZv",
  xmp: "MkXmpCreatorRw",
  outline: "MkOutlineTitleBp",
  efName: "MkAttachNameTree.txt",
  efDesc: "MkAttachDescKj",
  efData: "MkAttachDataNt",
  afName: "MkAttachViaAF.txt",
  afData: "MkAttachAfDataLq",
  js: "MkJavaScriptDocWy",
  openAction: "MkOpenActionJsHf",
  fieldName: "MkFieldNameGs",
  fieldValue: "MkFieldValueTc",
  fieldTooltip: "MkFieldTooltipYd",
  linkUri: "https://mk-link-uri.example.com/x",
  noteContents: "MkNoteContentsPe",
  noteAuthor: "MkNoteAuthorUa",
  thumb: "MkThumbnailDataOi",
  pieceInfo: "MkPieceInfoPrivateEr",
  pageXmp: "MkPageXmpCreatorAs",
  pageAA: "MkPageAdditionalJsDf",
  oldRevision: "MkOldRevisionText 44051401359",
  pageLabel: "MkPageLabelPrefix",
  structAlt: "MkStructAltTextGh",
  namedDest: "MkNamedDestinationJk",
};

const xmp = (value: string) =>
  `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator><rdf:Seq><rdf:li>${value}</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;

/** The carrier file. `variant`: "xref-stream" or "encrypted" (classic table, RC4 owner password). */
function carrierFile(variant: "xref-stream" | "encrypted"): Uint8Array {
  const pdf = new RawPdf();
  const catalog = pdf.reserve();
  const pages = pdf.reserve();
  const page = pdf.reserve();
  const font = pdf.add(() => "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const contents = pdf.add((h) =>
    h.stream(
      "",
      `BT /F1 12 Tf 72 720 Td ${lit("Visible page text, nothing personal.")} Tj ET BT /F1 12 Tf 72 690 Td ${lit(M.oldRevision)} Tj ET`,
    ),
  );
  // widget with an appearance that does not show the value (the value is hidden data, not page text)
  const fieldAp = pdf.add((h) =>
    h.stream(
      "/Type /XObject /Subtype /Form /BBox [0 0 200 20] /Resources << /Font << /F1 " + font + " 0 R >> >>",
      `0.9 g 0 0 200 20 re f BT /F1 10 Tf 2 6 Td ${lit("Field")} Tj ET`,
    ),
  );
  const field = pdf.add(
    (h) =>
      `<< /Type /Annot /Subtype /Widget /FT /Tx /T ${h.str(M.fieldName)} /TU ${h.str(M.fieldTooltip)} /V ${h.str(M.fieldValue)} /Rect [72 600 272 620] /P ${page} 0 R /F 4 /AP << /N ${fieldAp} 0 R >> /DA (/F1 10 Tf 0 g) >>`,
  );
  const link = pdf.add(
    (h) =>
      `<< /Type /Annot /Subtype /Link /Rect [72 560 272 580] /Border [0 0 0] /A << /S /URI /URI ${h.str(M.linkUri)} >> >>`,
  );
  const popup = pdf.reserve();
  const note = pdf.add(
    (h) =>
      `<< /Type /Annot /Subtype /Text /Rect [300 600 320 620] /Contents ${h.str(M.noteContents)} /T ${h.str(M.noteAuthor)} /Popup ${popup} 0 R >>`,
  );
  pdf.set(popup, () => `<< /Type /Annot /Subtype /Popup /Rect [320 600 420 660] /Parent ${note} 0 R >>`);
  const thumb = pdf.add((h) => h.stream("/Width 17 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8", M.thumb));
  const pageMeta = pdf.add((h) => h.stream("/Type /Metadata /Subtype /XML", xmp(M.pageXmp)));
  const pageJs = pdf.add((h) => `<< /S /JavaScript /JS ${h.str(`app.alert("${M.pageAA}")`)} >>`);
  pdf.set(
    page,
    (h) =>
      `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${contents} 0 R /Annots [${field} 0 R ${link} 0 R ${note} 0 R ${popup} 0 R] /Thumb ${thumb} 0 R /Metadata ${pageMeta} 0 R /PieceInfo << /MkApp << /LastModified (D:20240101000000Z) /Private ${h.str(M.pieceInfo)} >> >> /AA << /O ${pageJs} 0 R >> /StructParents 0 >>`,
  );
  pdf.set(pages, () => `<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`);
  const docMeta = pdf.add((h) => h.stream("/Type /Metadata /Subtype /XML", xmp(M.xmp)));
  const outlineItem = pdf.reserve();
  const outlines = pdf.add(() => `<< /Type /Outlines /First ${outlineItem} 0 R /Last ${outlineItem} 0 R /Count 1 >>`);
  pdf.set(outlineItem, (h) => `<< /Title ${h.str(M.outline)} /Parent ${outlines} 0 R /Dest [${page} 0 R /Fit] >>`);
  const efStream = pdf.add((h) => h.stream("/Type /EmbeddedFile /Subtype /text#2Fplain", `zalacznik ${M.efData}`));
  const efSpec = pdf.add(
    (h) =>
      `<< /Type /Filespec /F ${h.str(M.efName)} /UF ${h.str(M.efName)} /Desc ${h.str(M.efDesc)} /EF << /F ${efStream} 0 R >> >>`,
  );
  const afStream = pdf.add((h) => h.stream("/Type /EmbeddedFile", `af ${M.afData}`));
  const afSpec = pdf.add(
    (h) =>
      `<< /Type /Filespec /F ${h.str(M.afName)} /UF ${h.str(M.afName)} /AFRelationship /Data /EF << /F ${afStream} 0 R >> >>`,
  );
  const jsAction = pdf.add((h) => `<< /S /JavaScript /JS ${h.str(`app.alert("${M.js}")`)} >>`);
  const openAction = pdf.add((h) => `<< /S /JavaScript /JS ${h.str(`console.println("${M.openAction}")`)} >>`);
  const structElem = pdf.reserve();
  const structRoot = pdf.add(
    () => `<< /Type /StructTreeRoot /K [${structElem} 0 R] /ParentTree << /Nums [0 [${structElem} 0 R]] >> >>`,
  );
  pdf.set(
    structElem,
    (h) => `<< /Type /StructElem /S /P /P ${structRoot} 0 R /Pg ${page} 0 R /Alt ${h.str(M.structAlt)} /K 0 >>`,
  );
  const acroForm = pdf.add(
    () => `<< /Fields [${field} 0 R] /DA (/F1 10 Tf 0 g) /DR << /Font << /F1 ${font} 0 R >> >> >>`,
  );
  pdf.set(
    catalog,
    (h) =>
      `<< /Type /Catalog /Pages ${pages} 0 R /Metadata ${docMeta} 0 R /Outlines ${outlines} 0 R /PageMode /UseOutlines /Names << /EmbeddedFiles << /Names [${h.str(M.efName)} ${efSpec} 0 R] >> /JavaScript << /Names [${h.str("doc-js")} ${jsAction} 0 R] >> /Dests << /Names [${h.str(M.namedDest)} [${page} 0 R /Fit]] >> >> /AF [${afSpec} 0 R] /OpenAction ${openAction} 0 R /AcroForm ${acroForm} 0 R /StructTreeRoot ${structRoot} 0 R /MarkInfo << /Marked true >> /PageLabels << /Nums [0 << /S /D /P ${h.str(M.pageLabel)} >>] >> /ViewerPreferences << /DisplayDocTitle true >> /Lang (pl-PL) >>`,
  );
  const info = pdf.add(
    (h) =>
      `<< /Author ${h.str(M.infoAuthor)} /Title ${h.str(M.infoTitle)} /Subject ${h.str("Umowa")} /Keywords ${h.str("k1, k2")} /Creator ${h.str("Writer")} /Producer ${h.str("Producer")} /MkCustom ${h.str(M.infoCustom)} /CreationDate (D:20240101000000Z) >>`,
  );
  // earlier revision: the second revision replaces the page content (the old text stays in the file's history)
  pdf.revise(
    new Map([
      [contents, (h) => h.stream("", `BT /F1 12 Tf 72 720 Td ${lit("Visible page text, nothing personal.")} Tj ET`)],
    ]),
  );
  return pdf.save(
    variant === "encrypted" ? { encrypt: { owner: "wlasciciel-tajne" }, info } : { xrefStream: true, info },
  );
}

const CATALOG_KEYS = [
  "Metadata",
  "Outlines",
  "Names",
  "AF",
  "OpenAction",
  "AA",
  "AcroForm",
  "StructTreeRoot",
  "MarkInfo",
  "PageLabels",
  "ViewerPreferences",
  "Dests",
  "PieceInfo",
  "Threads",
  "Perms",
  "Legal",
  "URI",
  "SpiderInfo",
];
const PAGE_KEYS = ["Annots", "Thumb", "PieceInfo", "Metadata", "AA", "B", "StructParents", "Tabs", "SeparationInfo"];

let pdfium: Pdfium;
beforeAll(async () => {
  pdfium = await pdfiumEngine();
});

describe.each(["xref-stream", "encrypted"] as const)("hidden data: %s variant", (variant) => {
  const input = carrierFile(variant);

  it("the input really carries the markers (the fixture is not broken)", () => {
    const ex = extractAll(pdfium, input);
    expect(ex.text).toContain("Visible page text");
    expect(ex.text).not.toContain("MkOldRevisionText"); // only in the earlier revision
    if (variant === "xref-stream") {
      const raw = rawContent(input);
      for (const v of Object.values(M)) expect(rawHas(raw, v), v).toBe(true);
    }
  });

  it("ingest reports the carriers", () => {
    const ex = extractAll(pdfium, input);
    const values = ex.fields.map((f) => `${f.field}=${f.value}`);
    expect(values).toContain(`pdf.Info.Author=${M.infoAuthor}`);
    expect(values).toContain(`pdf.Info.Title=${M.infoTitle}`);
    expect(values).toContain(`pdf.Info.MkCustom=${M.infoCustom}`);
    expect(values.some((v) => v.startsWith("pdf.Info.CreationDate"))).toBe(false); // dates are skipped
    expect(values).toContain(`pdf.outline=${M.outline}`);
    expect(values).toContain(`pdf.attachment=${M.efName}`);
    expect(values).toContain(`pdf.form.${M.fieldName}=${M.fieldValue}`);
    expect(values).toContain(`pdf.annot.contents=${M.noteContents}`);
    expect(values).toContain(`pdf.annot.author=${M.noteAuthor}`);
    if (variant === "xref-stream") expect(values).toContain(`pdf.XMP.dc:creator=${M.xmp}`); // XMP is encrypted otherwise
    expect(ex.report.javascript).toBeGreaterThanOrEqual(1);
    expect(ex.report.encrypted).toBe(variant === "encrypted");
    expect(ex.report.repaired).toBe(false);
    expect(ex.flattened).toBe(2); // widget and note; link and popup are not counted
  });

  it("the exported file holds none of the markers and none of the carrier keys", async () => {
    const out = await redactPdfium(pdfium, input, [], { style: "box", font: replacementFont() });
    const raw = rawContent(out);
    const left = Object.entries(M).filter(([, v]) => rawHas(raw, v));
    expect(left.map(([k]) => k)).toEqual([]);
    expect(raw).not.toMatch(/\/Encrypt\b/);
    // independent structural reader
    const doc = await PDFDocument.load(out, { updateMetadata: false });
    expect(doc.context.trailerInfo.Encrypt).toBeUndefined();
    const info = doc.context.trailerInfo.Info ? doc.context.lookup(doc.context.trailerInfo.Info, PDFDict) : null;
    expect(info ? info.keys().map(String) : []).toEqual([]);
    const cat = doc.catalog;
    expect(CATALOG_KEYS.filter((k) => cat.has(PDFName.of(k)))).toEqual([]);
    const pages = doc.getPages();
    expect(pages.length).toBe(1);
    for (const p of pages) expect(PAGE_KEYS.filter((k) => p.node.has(PDFName.of(k)))).toEqual([]);
    expect(pages[0].node.lookupMaybe(PDFName.of("Annots"), PDFArray)).toBeUndefined();
    // no earlier revision: one cross-reference section, one %%EOF
    expect(Buffer.from(out).toString("latin1").match(/%%EOF/g)?.length).toBe(1);
    // the page text stays
    expect(extractAll(pdfium, out).text).toContain("Visible page text");
    if (hasPdftotext) {
      const t = pdftotext(out);
      expect(Object.values(M).filter((v) => t.includes(v))).toEqual([]);
    }
  });

  it("the checker is sensitive: the rejected FPDF_ImportPages route keeps page-level carriers", () => {
    const { doc } = openFlattened(pdfium, input);
    const copy = PdfDoc.create(pdfium);
    try {
      expect(pdfium.m.FPDF_ImportPages(copy.handle, doc.handle, "", 0)).toBe(true);
      const raw = rawContent(copy.save());
      const left = Object.entries(M)
        .filter(([, v]) => rawHas(raw, v))
        .map(([k]) => k);
      // page dictionary keys are cloned: thumbnail, PieceInfo, page XMP, page actions
      if (variant === "xref-stream")
        expect(left).toEqual(expect.arrayContaining(["thumb", "pieceInfo", "pageXmp", "pageAA"]));
      else expect(left.length).toBeGreaterThan(0);
    } finally {
      copy.close();
      doc.close();
    }
  });

  it("with metadata scrubbing off, the edited file is saved unencrypted and keeps its Info (documented trade-off)", async () => {
    const out = await redactPdfium(pdfium, input, [], { style: "box", output: "direct" });
    expect(rawContent(out)).not.toMatch(/\/Encrypt\b/);
    expect(extractAll(pdfium, out).fields.map((f) => f.value)).toContain(M.infoAuthor);
  });
});

describe("password needed to open", () => {
  it("is refused with the password message", async () => {
    const pdf = new RawPdf();
    pdf.add(() => "<< /Type /Catalog /Pages 2 0 R >>");
    pdf.add(() => "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
    pdf.add(() => "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>");
    const bytes = pdf.save({ encrypt: { owner: "o", user: "tajne" } });
    const pdfium = await pdfiumEngine();
    try {
      extractAll(pdfium, bytes);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(PdfEngineError);
      expect((e as PdfEngineError).kind).toBe("password");
      expect((e as Error).message).toMatch(/Password-protected PDF/);
    }
  });
});
