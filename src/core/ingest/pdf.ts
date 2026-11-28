// PDF ingest with the PDFium engine (src/core/pdf/pdfium): page text + per-character geometry, OCR flags, hidden
// metadata. Stateless: opens the bytes, extracts, closes every handle. The engine instance is injected (worker:
// loadPdfium() in src/core/pdf/pdfium/browser.ts; Node tests: createPdfium with the WASM from node_modules).
import type { IngestOptions, IngestResult, PdfPageInfo } from "../../services/contracts";
import { joinPages } from "../pdf/pagetext";
import {
  documentMetadata,
  type ExtractedPage,
  extractPage,
  flattenDocument,
  type HiddenDataReport,
  hiddenDataWarnings,
  PdfDoc,
  PdfEngineError,
  type Pdfium,
} from "../pdf/pdfium";
import { IngestError, LimitError } from "./errors";
import { FieldList } from "./pdf-meta";

export type { Pdfium } from "../pdf/pdfium";

export interface PdfIngestOptions extends IngestOptions {
  /** Called after every page (done, total). */
  onProgress?: (done: number, total: number) => void;
}

const now = () => performance.now();
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** "1, 3–5, 9" for 0-based page indices. */
export function pageList(indices: number[], max = 12): string {
  const parts: string[] = [];
  for (let i = 0; i < indices.length && parts.length < max; i++) {
    let j = i;
    while (j + 1 < indices.length && indices[j + 1] === indices[j] + 1) j++;
    parts.push(j > i ? `${indices[i] + 1}–${indices[j] + 1}` : `${indices[i] + 1}`);
    i = j;
  }
  return parts.join(", ") + (parts.length >= max ? ", …" : "");
}

/**
 * Opens a PDF for reading or redaction. Throws IngestError for unreadable / password-protected files. `check` runs
 * on the page count before anything is flattened (limits). With `fields`, the hidden-data report is collected
 * (before flattening: flattening removes the widgets that carry form fields). Visible annotations and form fields
 * are then flattened into the page content (in memory only) so their text is extracted, detected and redacted like
 * any other page text; ingest and export must both open PDFs through this.
 */
export function openPdf(
  pdfium: Pdfium,
  bytes: Uint8Array,
  opts: { fields?: FieldList; check?: (pageCount: number) => void } = {},
): { doc: PdfDoc; flattened: number; report: HiddenDataReport | null } {
  let doc: PdfDoc;
  try {
    doc = PdfDoc.open(pdfium, bytes);
  } catch (e) {
    if (e instanceof PdfEngineError && e.kind !== "memory" && e.kind !== "crashed") throw new IngestError(e.message);
    throw e;
  }
  try {
    opts.check?.(doc.pageCount);
    const report = opts.fields ? documentMetadata(pdfium, doc, bytes, opts.fields) : null;
    const flattened = flattenDocument(pdfium, doc, opts.fields ?? null);
    return { doc, flattened, report };
  } catch (e) {
    doc.close();
    throw pdfium.crashed(e);
  }
}

export function ingestPdf(pdfium: Pdfium, bytes: Uint8Array, opts: PdfIngestOptions): IngestResult {
  const t0 = now();
  const fields = new FieldList();
  const { doc, flattened, report } = openPdf(pdfium, bytes, {
    fields,
    check: (n) => {
      if (n === 0) throw new IngestError("The PDF has no pages.");
      if (n > opts.maxPages) {
        throw new LimitError(
          `This PDF has ${n} pages; the limit is ${opts.maxPages} pages per document. Split it into smaller files and add them separately.`,
        );
      }
    },
  });
  try {
    const n = doc.pageCount;
    const hidden = report as HiddenDataReport;
    const tOpen = now();

    const pages: PdfPageInfo[] = [];
    const texts: { text: string }[] = [];
    const unreadable: number[] = [];
    let chars = 0;
    for (let i = 0; i < n; i++) {
      let ex: ExtractedPage | null = null;
      try {
        ex = doc.withPage(i, (page) => extractPage(pdfium, page));
      } catch (e) {
        if (pdfium.dead) throw e; // the engine stopped: no page can be read any more
        unreadable.push(i);
      }
      const text = ex?.geom.text ?? "";
      chars += text.length + (i ? 1 : 0);
      if (chars > opts.maxChars) {
        throw new LimitError(
          `This PDF has more than ${opts.maxChars.toLocaleString("en")} characters of text (limit per document; reached on page ${i + 1} of ${n}). Split it into smaller files.`,
        );
      }
      texts.push({ text });
      pages.push({
        index: i,
        start: 0,
        end: 0,
        box: ex?.box ?? [0, 0, 0, 0],
        rotate: ex?.rotate ?? 0,
        needsOcr: ex ? ex.needsOcr : true,
        imageCoverage: r3(ex?.imageCoverage ?? 0),
        geom: ex
          ? { charLine: ex.geom.charLine, charU: ex.geom.charU, lines: ex.geom.lines }
          : { charLine: new Int32Array(0), charU: new Float32Array(0), lines: new Float32Array(0) },
      });
      opts.onProgress?.(i + 1, n);
    }
    const tExtract = now();

    const { text, pageStart } = joinPages(texts);
    pages.forEach((p, i) => {
      p.start = pageStart[i];
      p.end = pageStart[i] + texts[i].text.length;
    });
    const segments = pages.map((p, i) => ({
      index: i,
      start: p.start,
      end: i + 1 < n ? pages[i + 1].start : text.length,
    }));
    const needsOcrPages = pages.filter((p) => p.needsOcr).map((p) => p.index);

    const warnings: string[] = [];
    if (unreadable.length)
      warnings.push(
        `Page(s) ${pageList(unreadable)} could not be read and are treated as images. Black them out on export.`,
      );
    const scanned = needsOcrPages.filter((i) => !unreadable.includes(i));
    if (scanned.length) {
      warnings.push(
        `${scanned.length === n ? "The whole document is" : `Page(s) ${pageList(scanned)} are`} scanned images without a text layer: personal data on them cannot be detected. Black these pages out on export or run OCR on the file first.`,
      );
    }
    const imageText = pages.filter((p) => !p.needsOcr && p.imageCoverage >= 0.6).map((p) => p.index);
    if (imageText.length)
      warnings.push(
        `Page(s) ${pageList(imageText)} have text over a large image (for example a scan with OCR). Only the text layer is analysed; check the image content after export.`,
      );
    // encrypted, repaired, flattened annotations, digital signatures, JavaScript
    warnings.push(...hiddenDataWarnings(hidden, flattened));

    return {
      format: "pdf",
      text,
      pageCount: n,
      segments,
      pdf: { pages, encrypted: hidden.encrypted },
      metadata: fields.list,
      needsOcrPages,
      warnings,
      timings: { totalMs: now() - t0, openMs: tOpen - t0, extractMs: tExtract - tOpen },
    };
  } catch (e) {
    throw pdfium.crashed(e);
  } finally {
    doc.close();
  }
}
