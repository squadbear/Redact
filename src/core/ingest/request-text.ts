import type { IngestOptions } from "../../services/contracts.ts";
import { type DocxBlock, F_DEL, F_HIDDEN, openDocx } from "../docx/index.ts";
import { localName, TOK_EOF, TOK_OPEN, XmlScanner } from "../docx/xml.ts";
import { PdfDoc } from "../pdf/pdfium/document.ts";
import { PAGEOBJ, type Pdfium } from "../pdf/pdfium/runtime.ts";
import { extractPage } from "../pdf/pdfium/text.ts";
import type { DocFormat } from "../types.ts";
import { requestPageExclusion } from "./request-pdf-page.ts";
import { ingestText } from "./text.ts";

export { requestPageExclusion };

export interface RequestProjectionOptions {
  nativeText?: string;
  excludedPages?: number[];
}

export interface ReviewText {
  text: string;
  warnings: string[];
  /** Every page is an image with no extractable text. This source can stay in the review. */
  imageOnly?: true;
  /** Native document offsets and their position in the outgoing text, in UTF-16 code units. */
  ranges: Array<{ start: number; end: number; outputStart: number; page?: number }>;
}

function append(result: ReviewText, native: string, start: number, end: number) {
  if (end <= start) return;
  const last = result.ranges.at(-1);
  if (last && last.end === start && last.outputStart + last.end - last.start === result.text.length) last.end = end;
  else result.ranges.push({ start, end, outputStart: result.text.length });
  result.text += native.slice(start, end);
}

const hiddenProperties = new Set(["vanish", "specVanish", "webHidden", "hidden"]);

function hiddenStyle(xml: string): boolean {
  const scanner = new XmlScanner(xml);
  for (let t = scanner.next(); t !== TOK_EOF; t = scanner.next()) {
    if (t !== TOK_OPEN || !hiddenProperties.has(localName(scanner.name))) continue;
    const value = scanner.attrs().find((a) => localName(a.name) === "val")?.value;
    if (value !== "false" && value !== "off" && value !== "0") return true;
  }
  return false;
}

async function wordBody(bytes: Uint8Array, limits: IngestOptions, opts: RequestProjectionOptions): Promise<ReviewText> {
  const doc = await openDocx(bytes, { maxXmlBytes: 192 * 1024 * 1024 });
  const { text, paragraphs, stories, segments } = doc.extraction;
  if (doc.extraction.stats.estimatedPages > limits.maxPages || text.length > limits.maxChars)
    throw new Error("This Word file exceeds the document limit. Select a smaller excerpt.");
  if (opts.nativeText !== undefined && opts.nativeText !== text) throw new Error("The reviewed Word source changed.");
  if (doc.parts.some((p) => p.kind === "styles" && hiddenStyle(p.xml)))
    throw new Error("This Word file uses hidden-text styles. Copy the visible passages into a text file for review.");
  const main = doc.parts.findIndex((p) => p.name === doc.mainPart);
  if (main >= 0 && /<(?:[^\s/>:]+:)?(?:cellDel|cellMerge)(?=[\s/>])/.test(doc.parts[main].xml))
    throw new Error("This Word table has tracked cell changes. Accept them in Word or supply the visible excerpt.");

  // A deleted *row* can contain ordinary runs. Use the rewriter's XML deletion ranges on the original
  // extraction so marks made in the native viewer still address exactly the same text.
  const deleted = new Uint8Array(text.length);
  const removals = doc.structure.revRemove.filter((r) => r.part === main).sort((a, b) => a.start - b.start);
  if (removals.length) {
    const bodySegments = segments.filter((s) => s.part === main).sort((a, b) => a.xs - b.xs);
    let i = 0;
    let removedUntil = -1;
    for (const seg of bodySegments) {
      while (i < removals.length && removals[i].start <= seg.xs) {
        removedUntil = Math.max(removedUntil, removals[i++].end);
      }
      if (seg.xs < removedUntil) deleted.fill(1, seg.start, seg.end);
    }
  }
  const result: ReviewText = {
    text: "",
    ranges: [],
    warnings: ["Includes final body and table text. Comments, headers, footnotes, text boxes and images are omitted."],
  };
  function blocksText(blocks: DocxBlock[]) {
    let lines = 0;
    for (const block of blocks) {
      if (block.kind === "table") {
        for (const row of block.rows) {
          if (lines++) result.text += "\n";
          row.forEach((cell, index) => {
            if (index) result.text += "\t";
            blocksText(cell);
          });
        }
      } else if (block.kind === "p") {
        const p = paragraphs[block.p];
        if (p.textbox) continue;
        if (lines++) result.text += "\n";
        for (const run of p.runs) {
          if (run.f & (F_DEL | F_HIDDEN)) continue;
          let start = run.start;
          for (let i = start; i < run.end; i++)
            if (deleted[i]) {
              append(result, text, start, i);
              start = i + 1;
            }
          append(result, text, start, run.end);
        }
      }
    }
  }
  blocksText(stories.find((s) => s.kind === "body")?.blocks ?? []);
  return result;
}

/** A font without a usable character map can yield an empty extraction despite painting visible text. */
function hasTextObject(engine: Pdfium, page: number): boolean {
  const x = engine.x;
  const count = x.FPDFPage_CountObjects(page);
  for (let i = 0; i < count; i++) {
    if (x.FPDFPageObj_GetType(x.FPDFPage_GetObject(page, i)) === PAGEOBJ.TEXT) return true;
  }
  return false;
}

/** Project original page text only when it matches the reviewed offsets and is safe to expose as text. */
export function* reviewedPdfPages(
  engine: Pdfium,
  bytes: Uint8Array,
  limits: IngestOptions,
  opts: RequestProjectionOptions,
) {
  const doc = PdfDoc.open(engine, bytes);
  const excluded = new Set(opts.excludedPages);
  // The workspace may flatten annotation appearances on import. Its zero-based page boundaries remain authoritative.
  const nativePages = opts.nativeText?.split("\f");
  let start = 0;
  try {
    if (doc.pageCount > limits.maxPages) throw new Error("This PDF exceeds the page limit. Select a smaller excerpt.");
    if (nativePages && nativePages.length !== doc.pageCount) throw new Error("The reviewed PDF source changed.");
    for (let i = 0; i < doc.pageCount; i++) {
      yield doc.withPage(i, (page) => {
        const part = extractPage(engine, page);
        const nativePage = nativePages?.[i] ?? part.geom.text;
        const pageStart = start;
        start += nativePage.length + 1;
        if (start > limits.maxChars + 1) throw new Error("This PDF exceeds the text limit. Select a smaller excerpt.");
        const text = part.geom.text;
        const skipped = excluded.has(i);
        // The OCR hint also covers images with short captions. Only an actual absence of text,
        // matching the reviewed page, can make the whole document an image-only source.
        const scan = part.images > 0 && !text.trim() && nativePage === text && !hasTextObject(engine, page);
        const unsafe = skipped && !scan ? undefined : requestPageExclusion(engine, page);
        const reason = skipped
          ? "excluded in review"
          : (unsafe ??
            (nativePage !== text ? "the page text differs from the reviewed source" : undefined) ??
            (part.needsOcr || !text.trim() ? "no readable text" : undefined));
        return {
          index: i,
          start: pageStart,
          text: reason ? "" : nativePage,
          reason,
          images: part.images,
          scan: scan && !unsafe,
        };
      });
    }
  } finally {
    doc.close();
  }
}

function pdfPages(
  engine: Pdfium,
  bytes: Uint8Array,
  limits: IngestOptions,
  opts: RequestProjectionOptions,
): ReviewText {
  const result: ReviewText = { text: "", ranges: [], warnings: [] };
  let allScans = true;
  for (const page of reviewedPdfPages(engine, bytes, limits, opts)) {
    allScans &&= page.scan;
    if (page.reason) {
      result.warnings.push(`Page ${page.index + 1} omitted (${page.reason}).`);
      continue;
    }
    if (page.images) result.warnings.push(`Page ${page.index + 1} includes images. Only the text is included.`);
    if (result.ranges.length) result.text += "\n\n";
    result.text += `Page ${page.index + 1}\n`;
    result.ranges.push({
      start: page.start,
      end: page.start + page.text.length,
      outputStart: result.text.length,
      page: page.index,
    });
    result.text += page.text;
  }
  if (allScans && result.warnings.length)
    return { text: "", ranges: [], warnings: ["Image-only PDF. Skipped in the text copy."], imageOnly: true };
  return result;
}

export async function projectRequestText(
  bytes: Uint8Array,
  format: DocFormat,
  limits: IngestOptions,
  loadPdfium: () => Promise<Pdfium>,
  opts: RequestProjectionOptions = {},
): Promise<ReviewText> {
  let result: ReviewText;
  if (format === "pdf") result = pdfPages(await loadPdfium(), bytes, limits, opts);
  else if (format === "docx") result = await wordBody(bytes, limits, opts);
  else {
    const { text, warnings } = ingestText(bytes, limits);
    if (opts.nativeText !== undefined && opts.nativeText !== text) throw new Error("The reviewed source changed.");
    result = { text, warnings, ranges: [{ start: 0, end: text.length, outputStart: 0 }] };
  }
  if (!result.text.trim() && !result.imageOnly)
    throw new Error(
      `No reviewable text. ${result.warnings.slice(0, 3).join(" ")} Supply a text excerpt or remove this source.`,
    );
  return result;
}
