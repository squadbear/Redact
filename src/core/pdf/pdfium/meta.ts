// Hidden carriers of personal data that are not page text, read with PDFium: Info dictionary, XMP packet, attachment
// names, outline titles, form field names / values, annotation authors / contents / subjects. Values go to a sink with
// the same `add(field, value)` contract as FieldList (src/core/ingest/pdf-meta.ts, which caps count and length). All
// of it is removed on export by building the clean output document (output.ts). Also: annotation counting and flattening, which ingest and export
// must do identically (otherwise offsets and geometry disagree).
import { xmpValues } from "../../ingest/pdf-meta.ts";
import { PdfDoc } from "./document.ts";
import { flateStreams } from "./output.ts";
import { ANNOT, FLATTEN, PdfEngineError, type Pdfium } from "./runtime.ts";

export interface MetaSink {
  add(field: string, value: string | null | undefined): void;
}

/** Document-level facts for ingest warnings. */
export interface HiddenDataReport {
  /** Encrypted (opened without a password, so with an owner password at most). */
  encrypted: boolean;
  /** The cross-reference table was damaged and PDFium rebuilt it. */
  repaired: boolean;
  /** Document-level JavaScript actions (name tree). */
  javascript: number;
  /** Digital signatures. Exporting changes the file: they are removed. */
  signatures: number;
}

const DATE_KEY = /date$/i;
const MAX_OUTLINE_ITEMS = 2000;

/** Info dictionary values (every key except dates and Trapped). */
function infoValues(pdfium: Pdfium, doc: PdfDoc, sink: MetaSink): void {
  const m = pdfium.m;
  const n = m.EPDF_GetMetaKeyCount(doc.handle, false);
  for (let i = 0; i < n; i++) {
    const key = pdfium.readUtf8((b, l) => m.EPDF_GetMetaKeyName(doc.handle, i, false, b, l));
    if (!key || DATE_KEY.test(key) || key === "Trapped") continue;
    sink.add(
      `pdf.Info.${key}`,
      pdfium.readWide((b, l) => m.FPDF_GetMetaText(doc.handle, key, b, l)),
    );
  }
}

const XMP_START = /<x:xmpmeta[\s>]/;
const XMP_END = "</x:xmpmeta>";

/** XMP packet(s): PDFium has no getter, so the raw file and the Flate streams typed /Metadata are scanned. */
export function xmpPackets(bytes: Uint8Array): string[] {
  const out: string[] = [];
  const scan = (data: Uint8Array) => {
    const text = new TextDecoder("latin1").decode(data);
    for (let i = text.search(XMP_START); i >= 0; ) {
      const end = text.indexOf(XMP_END, i);
      if (end < 0) break;
      // the packet is UTF-8: decode those bytes again
      out.push(new TextDecoder().decode(data.subarray(i, end + XMP_END.length)));
      const next = text.slice(end).search(XMP_START);
      i = next < 0 ? -1 : end + next;
    }
  };
  scan(bytes);
  for (const s of flateStreams(bytes, /\/Type\s*\/Metadata/, 8 << 20)) scan(s);
  return out;
}

function attachmentNames(pdfium: Pdfium, doc: PdfDoc, sink: MetaSink): void {
  const x = pdfium.x;
  const n = x.FPDFDoc_GetAttachmentCount(doc.handle);
  for (let i = 0; i < n; i++) {
    const att = x.FPDFDoc_GetAttachment(doc.handle, i); // owned by the document, not closed
    if (att)
      sink.add(
        "pdf.attachment",
        pdfium.readWide((b, l) => x.FPDFAttachment_GetName(att, b, l)),
      );
  }
}

/** Outline titles, five levels deep; cycles and huge outlines are cut off. */
function outlineTitles(pdfium: Pdfium, doc: PdfDoc, sink: MetaSink): void {
  const x = pdfium.x;
  const seen = new Set<number>();
  const walk = (parent: number, depth: number) => {
    for (
      let bm = x.FPDFBookmark_GetFirstChild(doc.handle, parent);
      bm;
      bm = x.FPDFBookmark_GetNextSibling(doc.handle, bm)
    ) {
      if (seen.has(bm) || seen.size >= MAX_OUTLINE_ITEMS) return;
      seen.add(bm);
      sink.add(
        "pdf.outline",
        pdfium.readWide((b, l) => x.FPDFBookmark_GetTitle(bm, b, l)),
      );
      if (depth < 4) walk(bm, depth + 1);
    }
  };
  walk(0, 0);
}

/** Form field names and values (widgets of every page), through a form-fill environment opened only for this. */
function formFields(pdfium: Pdfium, doc: PdfDoc, sink: MetaSink): void {
  const x = pdfium.x;
  if (!x.FPDF_GetFormType(doc.handle)) return;
  const info = x.PDFiumExt_OpenFormFillInfo();
  if (!info) return;
  let form = 0;
  try {
    form = x.PDFiumExt_InitFormFillEnvironment(doc.handle, info);
    if (!form) return;
    const n = doc.pageCount;
    for (let i = 0; i < n; i++) {
      doc.withPage(i, (page) => {
        const count = x.FPDFPage_GetAnnotCount(page);
        for (let k = 0; k < count; k++) {
          const annot = x.FPDFPage_GetAnnot(page, k);
          if (!annot) continue;
          try {
            if (x.FPDFAnnot_GetSubtype(annot) !== ANNOT.WIDGET) continue;
            const name = pdfium.readWide((b, l) => x.FPDFAnnot_GetFormFieldName(form, annot, b, l)) || "field";
            sink.add(
              `pdf.form.${name}`,
              pdfium.readWide((b, l) => x.FPDFAnnot_GetFormFieldValue(form, annot, b, l)),
            );
          } finally {
            x.FPDFPage_CloseAnnot(annot);
          }
        }
      });
    }
  } finally {
    if (form) x.PDFiumExt_ExitFormFillEnvironment(form);
    x.PDFiumExt_CloseFormFillInfo(info);
  }
}

/**
 * Document-level hidden data of an open document (call before flattening: flattening removes the widgets that carry
 * the form fields). `bytes` is the file, scanned for XMP.
 */
export function documentMetadata(pdfium: Pdfium, doc: PdfDoc, bytes: Uint8Array, sink: MetaSink): HiddenDataReport {
  const m = pdfium.m;
  const x = pdfium.x;
  infoValues(pdfium, doc, sink);
  try {
    for (const xml of xmpPackets(bytes))
      for (const { field, value } of xmpValues(xml)) sink.add(`pdf.XMP.${field}`, value);
  } catch {
    sink.add("pdf.XMP", "(unreadable XMP packet)");
  }
  attachmentNames(pdfium, doc, sink);
  outlineTitles(pdfium, doc, sink);
  formFields(pdfium, doc, sink);
  return {
    encrypted: !!m.EPDF_IsEncrypted(doc.handle),
    repaired: !m.FPDF_DocumentHasValidCrossReferenceTable(doc.handle),
    javascript: Math.max(0, x.FPDFDoc_GetJavaScriptActionCount(doc.handle)),
    signatures: Math.max(0, x.FPDF_GetSignatureCount(doc.handle)),
  };
}

/**
 * Annotation authors / contents / subjects of an open page. Returns how many annotations have a visible
 * appearance that needs flattening: everything except Link and Popup (widgets included).
 */
export function annotationMetadata(pdfium: Pdfium, page: number, sink: MetaSink | null): number {
  const x = pdfium.x;
  const m = pdfium.m;
  const n = x.FPDFPage_GetAnnotCount(page);
  let count = 0;
  for (let i = 0; i < n; i++) {
    const annot = x.FPDFPage_GetAnnot(page, i);
    if (!annot) continue;
    try {
      const type = x.FPDFAnnot_GetSubtype(annot);
      if (type === ANNOT.LINK || type === ANNOT.POPUP) continue;
      count++;
      if (type === ANNOT.WIDGET || !sink) continue; // field values are reported by formFields()
      for (const [key, field] of [
        ["T", "pdf.annot.author"],
        ["Contents", "pdf.annot.contents"],
        ["Subj", "pdf.annot.subject"],
      ] as const) {
        sink.add(
          field,
          pdfium.readWide((b, l) => m.FPDFAnnot_GetStringValue(annot, key, b, l)),
        );
      }
    } finally {
      x.FPDFPage_CloseAnnot(annot);
    }
  }
  return count;
}

/** Annotation flag Hidden (bit 2): PDFium does not flatten hidden annotations, so they get no appearance either. */
const ANNOT_FLAG_HIDDEN = 2;

/**
 * Form fields (and free-text boxes) with a value but no appearance stream: a viewer draws them from the value
 * (/NeedAppearances), PDFium's flattening skips them, so the value was invisible at ingest and gone from the export
 * (only the hidden-data report listed it). Generating the appearance first makes it page text like any other field.
 * Verified for text and choice fields and free-text boxes (tests/unit/pdfium-hidden-content.test.ts).
 */
function generateMissingAppearances(pdfium: Pdfium, page: number): void {
  const x = pdfium.x;
  const n = x.FPDFPage_GetAnnotCount(page);
  for (let i = 0; i < n; i++) {
    const annot = x.FPDFPage_GetAnnot(page, i);
    if (!annot) continue;
    try {
      const type = x.FPDFAnnot_GetSubtype(annot);
      if (type !== ANNOT.WIDGET && type !== ANNOT.FREETEXT) continue;
      if (x.FPDFAnnot_GetFlags(annot) & ANNOT_FLAG_HIDDEN || x.EPDFAnnot_HasAppearanceStream(annot, 0)) continue;
      // a failure leaves the field as it was (listed in the hidden-data report, removed on export)
      if (type === ANNOT.WIDGET) x.EPDFAnnot_GenerateFormFieldAP(annot);
      else x.EPDFAnnot_GenerateAppearance(annot);
    } finally {
      x.FPDFPage_CloseAnnot(annot);
    }
  }
}

/**
 * Flattens visible annotations and form fields into the page content of every page that has any (in memory only),
 * so their text is extracted, detected and redacted like page text; fields without an appearance get one first.
 * Returns the number of such annotations. Ingest and export must both open documents through this (openFlattened).
 */
export function flattenDocument(pdfium: Pdfium, doc: PdfDoc, sink: MetaSink | null = null): number {
  const x = pdfium.x;
  const n = doc.pageCount;
  let flattened = 0;
  for (let i = 0; i < n; i++) {
    const count = doc.withPage(i, (page) => {
      const c = annotationMetadata(pdfium, page, sink);
      if (c > 0) generateMissingAppearances(pdfium, page);
      if (c > 0 && x.FPDFPage_Flatten(page, FLATTEN.NORMAL_DISPLAY) === FLATTEN.FAIL)
        throw new PdfEngineError("failed", `The annotations of page ${i + 1} could not be flattened.`);
      return c;
    });
    flattened += count; // the page is closed and reloaded by the next withPage: PDFium requires that after flattening
  }
  return flattened;
}

/** Opens a PDF for reading or redaction and flattens its annotations (see flattenDocument). */
export function openFlattened(
  pdfium: Pdfium,
  bytes: Uint8Array,
  opts: { sink?: MetaSink; report?: (r: HiddenDataReport) => void } = {},
): { doc: PdfDoc; flattened: number } {
  const doc = PdfDoc.open(pdfium, bytes);
  try {
    if (opts.report) opts.report(documentMetadata(pdfium, doc, bytes, opts.sink ?? { add() {} }));
    const flattened = flattenDocument(pdfium, doc, opts.sink ?? null);
    return { doc, flattened };
  } catch (e) {
    doc.close();
    throw pdfium.crashed(e);
  }
}

/** Ingest warnings for the report. */
export function hiddenDataWarnings(report: HiddenDataReport, flattened: number): string[] {
  const w: string[] = [];
  if (report.encrypted)
    w.push(
      "The PDF is encrypted with an owner password (usage restrictions). The exported copy is saved without encryption.",
    );
  if (report.repaired)
    w.push("The PDF was damaged and has been repaired while reading. Check the exported result carefully.");
  if (flattened)
    w.push(
      `The PDF has ${flattened} annotation(s) or form field(s). Their visible text is analysed and they are flattened into the page on export.`,
    );
  if (report.signatures)
    w.push(
      `The PDF has ${report.signatures} digital signature(s). The exported copy is a new file, so the signatures are removed.`,
    );
  if (report.javascript)
    w.push(`The PDF contains ${report.javascript} JavaScript action(s). They are removed on export.`);
  return w;
}
