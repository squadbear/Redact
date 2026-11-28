// Public surface of the PDFium engine. The browser loader (browser.ts) is imported separately by the worker, so that
// Node code (tests, benchmarks) never touches Vite's `?url` imports.
//
//   const pdfium = await createPdfium(wasmBytes);
//   const { doc, flattened } = openFlattened(pdfium, bytes, { sink: fields, report: (r) => (hidden = r) });
//   try { const page = doc.withPage(0, (p) => extractPage(pdfium, p)); } finally { doc.close(); }
//   const out = await redactPdfium(pdfium, bytes, items, { style: "label", font, output: "clean" });
import type { PdfDoc } from "./document.ts";
import { openFlattened } from "./meta.ts";
import { buildCleanDocument, buildRasterDocument, type RasterOptions, saveDirect } from "./output.ts";
import { applyRedactions, type RedactionItem, type RedactOptions } from "./redact.ts";
import type { Pdfium } from "./runtime.ts";
import { extractPage } from "./text.ts";

export { assignParagraphs, DEFAULT_PARAGRAPH_RULE, type ParagraphRule } from "../paragraphs.ts";
export type { PageFrame } from "./document.ts";
export { openError, PdfDoc, pageBox, pageFrame, withDocument } from "./document.ts";
export { type FontMetrics, FontParseError, parseTrueType } from "./font.ts";
export {
  annotationMetadata,
  documentMetadata,
  flattenDocument,
  type HiddenDataReport,
  hiddenDataWarnings,
  type MetaSink,
  openFlattened,
  xmpPackets,
} from "./meta.ts";
export {
  buildCleanDocument,
  buildRasterDocument,
  flateStreams,
  hasUserUnit,
  type JpegEncoder,
  type RasterOptions,
  renderPageRgba,
  saveDirect,
} from "./output.ts";
export {
  AREA_COVER,
  applyRedactions,
  defaultReplacementFont,
  drawableText,
  fitText,
  loadReplacementFont,
  needsReplacementFont,
  REMOVAL_PAD_LINE,
  REMOVAL_PAD_MIN,
  type RedactionItem,
  type RedactOptions,
  type RedactStyle,
  type ReplacementFont,
  removalQuads,
  sanitizeQuad,
} from "./redact.ts";
export {
  type CreateOptions,
  createPdfium,
  FPDF_ERR,
  PAGEOBJ,
  PdfEngineError,
  type PdfEngineErrorKind,
  Pdfium,
} from "./runtime.ts";
export { type FontFallback, installFontFallback, missingGlyphPages } from "./sysfont.ts";
export {
  DEFAULT_LINE_RULE,
  type ExtractedPage,
  extractPage,
  imageCoverage,
  type LineRule,
  OCR_MIN_CHARS,
  OCR_MIN_IMAGE_COVERAGE,
  pageLines,
} from "./text.ts";

/** Page texts of every page of an open document, as the ingest extractor builds them. */
export function documentTexts(pdfium: Pdfium, doc: PdfDoc): string[] {
  const out: string[] = [];
  for (let i = 0; i < doc.pageCount; i++) out.push(doc.withPage(i, (p) => extractPage(pdfium, p).geom.text));
  return out;
}

/**
 * Text of every page of a PDF as the ingest extractor sees it, plus the metadata values left in it, joined with
 * "\f": the input of the export's leak self-check.
 */
export function outputText(pdfium: Pdfium, bytes: Uint8Array): string {
  const values: string[] = [];
  const { doc } = openFlattened(pdfium, bytes, { sink: { add: (_f, v) => v && values.push(v) }, report: () => {} });
  try {
    return [...documentTexts(pdfium, doc), ...values].join("\f");
  } finally {
    doc.close();
  }
}

export type PdfOutput = "clean" | "direct" | { raster: RasterOptions };

/**
 * Open (flattening annotations like ingest), redact, build the output, close. `output`: "clean" (default; the
 * scrubbed rebuild), "direct" (the edited source saved without encryption, metadata kept), or a raster document.
 */
export async function redactPdfium(
  pdfium: Pdfium,
  bytes: Uint8Array,
  items: readonly RedactionItem[],
  opts: RedactOptions & { output?: PdfOutput } = {},
): Promise<Uint8Array> {
  const { doc } = openFlattened(pdfium, bytes);
  try {
    applyRedactions(pdfium, doc, items, opts);
    const output = opts.output ?? "clean";
    if (output === "clean") return buildCleanDocument(pdfium, doc);
    if (output === "direct") return saveDirect(pdfium, doc);
    return await buildRasterDocument(pdfium, doc, output.raster);
  } catch (e) {
    throw pdfium.crashed(e);
  } finally {
    doc.close();
  }
}

/** Synchronous variant for the clean and direct outputs (benchmarks, Node tools). */
export function redactPdfiumSync(
  pdfium: Pdfium,
  bytes: Uint8Array,
  items: readonly RedactionItem[],
  opts: RedactOptions & { output?: "clean" | "direct" } = {},
): Uint8Array {
  const { doc } = openFlattened(pdfium, bytes);
  try {
    applyRedactions(pdfium, doc, items, opts);
    return (opts.output ?? "clean") === "clean" ? buildCleanDocument(pdfium, doc) : saveDirect(pdfium, doc);
  } catch (e) {
    throw pdfium.crashed(e);
  } finally {
    doc.close();
  }
}
