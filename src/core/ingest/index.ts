// Document ingest + export as plain functions (no worker plumbing): used by src/workers/document.worker.ts and by
// Node tests / scripts, with the PDFium engine instance injected.
import type { IngestOptions, IngestResult } from "../../services/contracts";
import { ingestDocx } from "./docx";
import { IngestError, readableError } from "./errors";
import { detectFormatFromBytes } from "./format";
import { ingestPdf, type Pdfium } from "./pdf";
import { ingestText } from "./text";

export { docxMetadataFields, ingestDocx } from "./docx";
export { ExportError, IngestError, LimitError, readableError } from "./errors";
export {
  applyReplacements,
  DEFAULT_RASTER_DPI,
  dropLabelsUnderAreas,
  type ExportEnv,
  type ExportProgress,
  exportDocument,
  exportDocx,
  exportPdf,
  exportText,
  type JpegEncoder,
  normalizeReplacements,
  pdfAreaItems,
  pdfOutputText,
  pdfRedactionItems,
  styleFor,
} from "./export";
export {
  detectFormatFromBytes,
  type FormatCheck,
  isPdfHeader,
  markdownExtension,
  sniffFormat,
  zipEntryNames,
} from "./format";
export { ingestPdf, openPdf, type PdfIngestOptions, type Pdfium, pageList } from "./pdf";
export { xmpValues } from "./pdf-meta";
export { chunkText, DEFAULT_SEGMENT_CHARS, type TextSegment } from "./segments";
export { decodeText, ingestText } from "./text";
export { boundedIncludes, checkAreaLeaks, checkLeaks, type LeakReport, normalizeForMatch } from "./verify";

/** Detects the format from the bytes and ingests. Errors are converted to readable messages. */
export async function ingestDocument(
  loadPdfium: () => Promise<Pdfium>,
  bytes: Uint8Array,
  name: string,
  opts: IngestOptions,
  onProgress?: (done: number, total: number) => void,
): Promise<IngestResult> {
  const fmt = detectFormatFromBytes(bytes, name);
  if (!fmt.format) throw new IngestError(fmt.reason);
  try {
    switch (fmt.format) {
      case "pdf":
        return ingestPdf(await loadPdfium(), bytes, { ...opts, onProgress });
      case "docx":
        return await ingestDocx(bytes, opts);
      case "txt":
        return ingestText(bytes, opts);
    }
  } catch (e) {
    throw readableError(e, `Could not read “${name}”`);
  }
}
