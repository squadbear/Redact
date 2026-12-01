// Export: replacements over the ingest text -> anonymized PDF / DOCX / TXT, followed by a leak self-check on the
// re-extracted output text. Stateless (the worker keeps nothing between calls). PDFs go through the PDFium engine
// (src/core/pdf/pdfium), injected like at ingest.
//
// PDF styles:
//   box          true redaction (glyphs and picture pixels under the boxes removed from the content) + black boxes;
//                the output is a rebuilt document holding only the page contents (no metadata, attachments,
//                scripts, forms, annotations, earlier revisions or unreferenced objects)
//   replacement  true redaction + replacement text: custom placeholder text on white, bracketed labels on dark
//                boxes, block-character redactions as black boxes
//   raster       true redaction as in "replacement", then every page is rendered to JPEG and a new image-only PDF is
//                built (no text, fonts, metadata or hidden objects survive)
// In every style, area boxes (ExportRequest.pdf.areas) remove text, picture pixels and drawings under them and are
// drawn as black boxes; the self-check then counts text still extractable under a box as a leak.
import type { ExportReplacement, ExportRequest, ExportResult } from "../../services/contracts";
import { extractDocx, openDocx, rewriteDocx, validateDocxPackage } from "../docx";
import { AREA_TEXT_MARK, areaTextRanges, withAreaMasks } from "../pdf/areas";
import { normalizeRect, type PageGeometry, quadBounds, type Rect, rectToQuad, spanToQuads } from "../pdf/geometry";
import {
  applyRedactions,
  buildCleanDocument,
  buildRasterDocument,
  defaultReplacementFont,
  documentMetadata,
  extractPage,
  flattenDocument,
  hasUserUnit,
  type JpegEncoder,
  missingGlyphPages,
  needsReplacementFont,
  PdfDoc,
  PdfEngineError,
  type Pdfium,
  type RedactionItem,
  type RedactStyle,
  removalQuads,
  saveDirect,
  xmpPackets,
} from "../pdf/pdfium";
import { ExportError } from "./errors";
import { openPdf, pageList } from "./pdf";
import { reviewedPdfPages } from "./request-text";
import { checkAreaLeaks, checkLeaks, type OutputPage } from "./verify";

export type ExportProgress = (done: number, total: number) => void;

export const DEFAULT_RASTER_DPI = 150;
const JPEG_QUALITY = 82;

const now = () => performance.now();

/**
 * Sorted, in-range, non-overlapping replacements. Overlapping ranges are merged (the union is replaced with the first
 * range's text) so no part of either original survives; empty / whitespace-only ranges are dropped.
 */
export function normalizeReplacements(
  reps: readonly ExportReplacement[],
  text: string,
  warnings: string[],
): ExportReplacement[] {
  const sorted = reps
    .filter((r) => r.end > r.start)
    .map((r) => ({ ...r }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const out: ExportReplacement[] = [];
  let merged = 0;
  for (const r of sorted) {
    if (r.start < 0 || r.end > text.length)
      throw new ExportError(
        `A replacement (${r.start}–${r.end}) lies outside the document text. Re-process the document and export again.`,
      );
    if (!text.slice(r.start, r.end).trim()) continue;
    const prev = out[out.length - 1];
    if (prev && r.start < prev.end) {
      prev.end = Math.max(prev.end, r.end);
      merged++;
      continue;
    }
    out.push(r);
  }
  if (merged) warnings.push(`${merged} overlapping replacement(s) were merged.`);
  return out;
}

export function applyReplacements(text: string, reps: readonly ExportReplacement[]): string {
  let out = "";
  let pos = 0;
  for (const r of reps) {
    out += text.slice(pos, r.start) + r.replacement;
    pos = r.end;
  }
  return out + text.slice(pos);
}

/** How a replacement is drawn in the "replacement"/"raster" PDF styles. */
export function styleFor(replacement: string): RedactStyle {
  const t = replacement.trim();
  if (!t || /^[█▇■▮▉\s]+$/.test(t)) return "box";
  if (/^\[[^\]]*\]$/.test(t)) return "label";
  return "text";
}

// ------------------------------------------------------------------------------------------------- TXT ----------

/** Only complete assigned tokens present in a delivered file can be used to restore a reply. */
function issuedTokens(req: Pick<ExportRequest, "reviewedCopy" | "replacements">, ...outputs: string[]) {
  if (!req.reviewedCopy) return {};
  const candidates = new Set(req.replacements.map((r) => r.replacement));
  const found = new Set<string>();
  for (const output of outputs)
    for (const m of output.matchAll(/\[[A-Z][A-Z0-9_]*_\d+\]/g)) {
      if (candidates.has(m[0])) found.add(m[0]);
    }
  return { issuedTokens: [...found] };
}

export function exportText(req: Pick<ExportRequest, "text" | "replacements" | "reviewedCopy">): ExportResult {
  const t0 = now();
  const warnings: string[] = [];
  const reps = normalizeReplacements(req.replacements, req.text, warnings);
  // form feeds (PDF page breaks) become blank lines: most editors show \f as a control character
  const output = applyReplacements(req.text, reps).replace(/\f/g, "\n\n");
  const verify = checkLeaks(req.text, reps, output);
  return {
    bytes: new TextEncoder().encode(output),
    mime: "text/plain;charset=utf-8",
    ...issuedTokens(req, output),
    verify,
    warnings,
    ms: now() - t0,
  };
}

// ------------------------------------------------------------------------------------------------ DOCX ----------

export async function exportDocx(req: ExportRequest, onProgress?: ExportProgress): Promise<ExportResult> {
  const t0 = now();
  const warnings: string[] = [];
  const reps = normalizeReplacements(req.replacements, req.text, warnings);
  const doc = await openDocx(new Uint8Array(req.bytes));
  if (req.reviewedCopy) {
    const entries = doc.zip.entries;
    if (entries.some(({ name }) => /(?:^|\/)(?:embeddings\/|activeX\/|vbaProject\.bin$)/i.test(name)))
      throw new ExportError("Remove embedded objects or macros in Word before downloading a reviewed copy.");
    if (doc.extraction.warnings.some((warning) => warning.includes("w:altChunk")))
      throw new ExportError(
        "This Word document contains imported content that cannot be reviewed. Expand or remove it in Word.",
      );
    if (doc.extraction.stats.hasImages)
      warnings.push("Embedded images are included. Check their contents in the original.");
  }
  if (doc.extraction.text !== req.text) {
    throw new ExportError(
      "The Word document's text differs from the analysed text (the file or the extractor changed). Re-process the document and export again.",
    );
  }
  onProgress?.(1, 3);
  const res = await rewriteDocx(
    doc,
    reps.map((r) => ({ start: r.start, end: r.end, text: r.replacement })),
    {
      acceptRevisions: req.docx?.acceptRevisions ?? false,
      removeComments: req.docx?.removeComments ?? false,
      scrubMetadata: req.scrubMetadata,
    },
  );
  onProgress?.(2, 3);
  if (res.skipped.length)
    warnings.push(`${res.skipped.length} replacement(s) covered only layout characters and changed nothing.`);
  const problems = await validateDocxPackage(res.bytes);
  if (req.reviewedCopy && problems.length)
    throw new ExportError("The exported Word file failed its structure check. Re-save the original in Word and retry.");
  if (problems.length)
    warnings.push(
      `The exported DOCX failed a structure check (${problems.slice(0, 3).join("; ")}). Word may report a problem when opening it.`,
    );
  const out = await extractDocx(res.bytes);
  const verify = checkLeaks(req.text, reps, out.text);
  onProgress?.(3, 3);
  return {
    bytes: res.bytes,
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ...issuedTokens(req, out.text),
    verify,
    warnings,
    ms: now() - t0,
  };
}

// ------------------------------------------------------------------------------------------------- PDF ----------

type ExportPage = NonNullable<ExportRequest["pdf"]>["pages"][number];

/** Redaction items (user space) for replacements; ranges spanning pages are split per page. */
export function pdfRedactionItems(
  text: string,
  pages: readonly ExportPage[],
  reps: readonly ExportReplacement[],
  style: "box" | "replacement" | "raster",
) {
  const sorted = [...pages].sort((a, b) => a.start - b.start);
  for (const p of sorted) {
    if (p.geom.charLine.length !== p.end - p.start) {
      throw new ExportError(
        `The layout of page ${p.index + 1} does not match the analysed text. Re-process the document and export again.`,
      );
    }
  }
  const geoms = new Map<number, PageGeometry>();
  const geomOf = (p: ExportPage) => {
    let g = geoms.get(p.index);
    if (!g) geoms.set(p.index, (g = { text: text.slice(p.start, p.end), ...p.geom }));
    return g;
  };
  const firstPage = (offset: number) => {
    let lo = 0,
      hi = sorted.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (sorted[mid].start <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const items: RedactionItem[] = [];
  const labelItems = new Map<number, RedactionItem>();
  let unlocated = 0;
  for (const r of reps) {
    let labelled = false,
      located = false;
    for (let pi = firstPage(r.start); pi < sorted.length && sorted[pi].start < r.end; pi++) {
      const p = sorted[pi];
      const s = Math.max(r.start, p.start) - p.start,
        e = Math.min(r.end, p.end) - p.start;
      if (e <= s) continue;
      const g = geomOf(p);
      // removal quads are shrunk along the baseline (about 0.13 em, removalQuads); the drawn box is not
      const quads = removalQuads(g, s, e);
      if (!quads.length) continue;
      located = true;
      const itemStyle: RedactStyle = style === "box" ? "box" : styleFor(r.replacement);
      const item: RedactionItem = {
        page: p.index,
        quads,
        draw: spanToQuads(g, s, e),
        label: itemStyle !== "box" && !labelled ? r.replacement : undefined,
        style: itemStyle,
      };
      items.push(item);
      if (item.label) labelItems.set(r.start, item);
      labelled = true;
    }
    if (!located && /[\p{L}\p{N}]/u.test(text.slice(r.start, r.end))) unlocated++;
  }
  return { items, labelItems, unlocated };
}

// ---- area redaction: engine-independent.

/**
 * Items for the user's area boxes (ExportRequest.pdf.areas): one removal quad = the box, drawn as a black box in
 * every PDF style. Boxes on pages that do not exist or without area are skipped (counted in `skipped`).
 */
export function pdfAreaItems(
  areas: ReadonlyArray<{ page: number; rect: Rect }>,
  pageCount: number,
): { items: RedactionItem[]; skipped: number } {
  const items: RedactionItem[] = [];
  let skipped = 0;
  for (const a of areas) {
    const r = normalizeRect(a.rect);
    if (!Number.isInteger(a.page) || a.page < 0 || a.page >= pageCount || !r.every(Number.isFinite)) skipped++;
    else if (r[2] <= r[0] || r[3] <= r[1]) skipped++;
    else items.push({ page: a.page, quads: [rectToQuad(r)], style: "box", area: true });
  }
  return { items, skipped };
}

/**
 * A replacement drawn under an area box would put its replacement text back under the box: such items lose
 * their label and become plain black boxes. Returns how many were changed.
 */
export function dropLabelsUnderAreas(items: RedactionItem[], areaItems: readonly RedactionItem[]): number {
  const rects = new Map<number, Rect[]>();
  for (const a of areaItems) {
    const list = rects.get(a.page) ?? [];
    list.push(...a.quads.map(quadBounds));
    rects.set(a.page, list);
  }
  let changed = 0;
  for (const it of items) {
    const rs = rects.get(it.page);
    if (!rs || !it.label || it.style === "box") continue;
    const touched = (it.draw ?? it.quads).some((q) => {
      const b = quadBounds(q);
      return rs.some((r) => Math.min(b[2], r[2]) > Math.max(b[0], r[0]) && Math.min(b[3], r[3]) > Math.max(b[1], r[1]));
    });
    if (!touched) continue;
    it.label = undefined;
    it.style = "box";
    changed++;
  }
  return changed;
}
// ---- end area redaction

export type { JpegEncoder };

export interface ExportEnv {
  /**
   * JPEG encoder for raster export (the worker passes an OffscreenCanvas one). Without it the page images are stored
   * losslessly (Flate), which is larger but needs no browser API (Node tests).
   */
  encodeJpeg?: JpegEncoder;
}

/** Text of every page of a PDF as the ingest extractor sees it (+ remaining metadata values), for the leak check. */
export function pdfOutputText(pdfium: Pdfium, bytes: Uint8Array): string {
  return pdfOutput(pdfium, bytes).text;
}

function reviewedPdfMarkdown(
  pdfium: Pdfium,
  req: ExportRequest,
  opts: NonNullable<ExportRequest["pdf"]>,
  replacements: ExportReplacement[],
  labelItems: ReadonlyMap<number, RedactionItem>,
): string {
  // A token may occur several times. A box can suppress just one occurrence of it in the PDF.
  const marked = replacements.map(({ start, end }) => ({
    start,
    end,
    replacement: labelItems.get(start)?.label ?? AREA_TEXT_MARK,
  }));
  const areas = areaTextRanges(req.text, opts.pages, opts.areas ?? [], "touch");
  const edits = withAreaMasks(marked, areas);
  const pages = reviewedPdfPages(
    pdfium,
    new Uint8Array(req.bytes),
    { maxPages: opts.pages.length, maxChars: req.text.length },
    { nativeText: req.text, excludedPages: opts.redactFullPages },
  );
  const sections: string[] = [];
  let firstEdit = 0;
  for (const page of pages) {
    const heading = `### Page ${page.index + 1}`;
    if (page.reason) {
      sections.push(`${heading}\n\nText omitted (${page.reason}).`);
      continue;
    }
    const pageEnd = page.start + page.text.length;
    let pos = 0;
    const pieces: string[] = [];
    while (firstEdit < edits.length && edits[firstEdit].end <= page.start) firstEdit++;
    for (let i = firstEdit; i < edits.length && edits[i].start < pageEnd; i++) {
      const edit = edits[i];
      pieces.push(page.text.slice(pos, Math.max(pos, edit.start - page.start)));
      pieces.push(edit.start >= page.start && edit.end <= pageEnd ? edit.replacement : AREA_TEXT_MARK);
      pos = Math.min(edit.end, pageEnd) - page.start;
    }
    pieces.push(page.text.slice(pos));
    // An indented Markdown block preserves the PDF's lines and keeps literal links and markup as ordinary text.
    sections.push(`${heading}\n\n${pieces.join("").replace(/^/gm, "    ")}`);
    if (page.images) sections.push("See the PDF for images on this page.");
  }
  return sections.join("\n\n");
}

/**
 * pdfOutputText, plus the layout (visible box, rotation, geometry) of the pages in `layoutOf` for the area check.
 * Opened the way ingest opens files (annotations flattened) and every metadata value collected, uncapped.
 */
function pdfOutput(
  pdfium: Pdfium,
  bytes: Uint8Array,
  layoutOf: ReadonlySet<number> = new Set(),
): { text: string; pages: Map<number, OutputPage> } {
  const values: string[] = [];
  const sink = { add: (_field: string, value: string | null | undefined) => void (value && values.push(value)) };
  const doc = PdfDoc.open(pdfium, bytes);
  try {
    documentMetadata(pdfium, doc, bytes, sink);
    flattenDocument(pdfium, doc, sink);
    const parts: string[] = [];
    const pages = new Map<number, OutputPage>();
    for (let i = 0; i < doc.pageCount; i++) {
      const ex = doc.withPage(i, (page) => extractPage(pdfium, page));
      parts.push(ex.geom.text);
      if (layoutOf.has(i)) pages.set(i, { box: ex.box, rotate: ex.rotate, geom: ex.geom });
    }
    return { text: [...parts, ...values].join("\f"), pages };
  } finally {
    doc.close();
  }
}

export async function exportPdf(
  pdfium: Pdfium,
  req: ExportRequest,
  onProgress?: ExportProgress,
  env: ExportEnv = {},
): Promise<ExportResult> {
  const t0 = now();
  const warnings: string[] = [];
  const opts = req.pdf;
  if (!opts)
    throw new ExportError(
      "The PDF layout is missing from the export request. Re-process the document and export again.",
    );
  const reps = normalizeReplacements(req.replacements, req.text, warnings);
  const { items, labelItems, unlocated } = pdfRedactionItems(req.text, opts.pages, reps, opts.style);
  if (unlocated && req.reviewedCopy)
    throw new ExportError("Some marked text has no usable page position. Supply a text copy of this document.");
  if (unlocated) warnings.push(`${unlocated} replacement(s) could not be located on the page and were not redacted.`);
  const input = new Uint8Array(req.bytes);
  const { doc } = openPdf(pdfium, input);
  let bytes: Uint8Array;
  let areaItems: RedactionItem[] = [];
  const raster = opts.style === "raster";
  try {
    const n = doc.pageCount;
    // Area boxes: their black boxes are drawn after the replacements (the engine draws area items last).
    const areas = pdfAreaItems(opts.areas ?? [], n);
    areaItems = areas.items;
    if (areas.skipped && req.reviewedCopy)
      throw new ExportError("A marked area could not be applied. Check the area in the document viewer.");
    if (areas.skipped)
      warnings.push(`${areas.skipped} area box(es) lie outside the document's pages and were skipped.`);
    dropLabelsUnderAreas(items, areaItems);
    items.push(...areaItems);
    const full = [...new Set(opts.redactFullPages)].filter((i) => i >= 0 && i < n).sort((a, b) => a - b);
    for (const page of full)
      items.push({ page, quads: [], fullPage: true, style: opts.style === "box" ? "box" : "label" });
    const baseStyle: RedactStyle = opts.style === "box" ? "box" : "label";
    const pagesWithWork = new Set(items.map((i) => i.page)).size;
    const total = pagesWithWork + n + 1;
    const font = needsReplacementFont(items, baseStyle) ? defaultReplacementFont(pdfium) : undefined;
    if (font === null) throw new ExportError("The replacement font is not available. Reload the page and try again.");
    applyRedactions(pdfium, doc, items, {
      style: baseStyle,
      font,
      ...(req.reviewedCopy ? { minFontSize: 0 } : {}),
      onPage: (d) => onProgress?.(d, total),
    });
    const progress = (d: number) => onProgress?.(pagesWithWork + d, total);
    if (raster) {
      const missing = missingGlyphPages(pdfium, doc);
      if (missing.pages.length)
        warnings.push(
          `Page(s) ${pageList(missing.pages)} use fonts that are not embedded and contain characters the fallback font cannot draw: those characters are missing from the page images. Check those pages, or use another style.`,
        );
      bytes = await buildRasterDocument(pdfium, doc, {
        dpi: opts.rasterDpi ?? DEFAULT_RASTER_DPI,
        encodeJpeg: env.encodeJpeg,
        quality: JPEG_QUALITY,
        onPage: progress,
      });
    } else if (req.scrubMetadata) {
      bytes = buildCleanDocument(pdfium, doc, progress);
    } else {
      warnings.push("Document metadata, bookmarks and attachments were kept (metadata scrubbing is off).");
      bytes = saveDirect(pdfium, doc);
    }
    if (full.length) warnings.push(`Page(s) ${pageList(full)} were blacked out entirely.`);
  } catch (e) {
    if (e instanceof PdfEngineError && e.kind !== "crashed" && e.kind !== "memory") throw new ExportError(e.message);
    throw e;
  } finally {
    doc.close();
  }
  if (!raster && hasUserUnit(input))
    warnings.push(
      "The PDF sets its own page unit (/UserUnit), which the exported copy cannot keep: viewers may show its pages smaller. The content is unchanged.",
    );
  if (!raster && req.scrubMetadata) {
    const left = xmpPackets(bytes).length;
    if (left && req.reviewedCopy)
      throw new ExportError("This PDF contains embedded image metadata that the writer could not remove.");
    if (left)
      warnings.push(
        `${left} metadata packet(s) attached to pictures or drawings stay in the exported file (they cannot be removed in this style; the leak self-check reads them). The raster style drops them.`,
      );
  }
  const areaRects = areaItems.map((it) => ({ page: it.page, rect: quadBounds(it.quads[0]) }));
  const out = pdfOutput(pdfium, bytes, new Set(areaRects.map((a) => a.page)));
  const verify = checkLeaks(req.text, reps, out.text);
  if (areaRects.length) {
    // Text still readable under a box is a leak like a replaced original found again.
    const ac = checkAreaLeaks(areaRects, opts.pages, out.pages);
    verify.checked += ac.checked;
    verify.leaked += ac.leaked;
    verify.leakedSamples.push(...ac.leakedSamples);
    if (ac.leaked)
      warnings.push(`Text can still be extracted under ${ac.leaked} area box(es) on page(s) ${pageList(ac.pages)}.`);
  }
  onProgress?.(1, 1);
  const reviewedMarkdown =
    req.reviewedCopy && !verify.leaked ? reviewedPdfMarkdown(pdfium, req, opts, reps, labelItems) : undefined;
  const tokens = issuedTokens(req, out.text, reviewedMarkdown ?? "");
  return { bytes, mime: "application/pdf", ...tokens, reviewedMarkdown, verify, warnings, ms: now() - t0 };
}

/** Dispatches on req.format. `loadPdfium` is only called for PDFs. */
export async function exportDocument(
  loadPdfium: () => Promise<Pdfium>,
  req: ExportRequest,
  onProgress?: ExportProgress,
  env: ExportEnv = {},
): Promise<ExportResult> {
  switch (req.format) {
    case "pdf":
      return exportPdf(await loadPdfium(), req, onProgress, env);
    case "docx":
      return exportDocx(req, onProgress);
    case "txt":
      return exportText(req);
    default:
      throw new ExportError(`Unsupported export format: ${String(req.format)}`);
  }
}
