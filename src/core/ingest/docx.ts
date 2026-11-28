// DOCX ingest: text of every story (body, headers/footers, notes, comments, tracked changes, metadata) with the
// viewer model, detection segments and the metadata values that may hold personal data.
import type { IngestOptions, IngestResult, MetadataField } from "../../services/contracts";
import { DocxError, type DocxExtraction, openDocx, toViewerModel } from "../docx";
import { IngestError, LimitError } from "./errors";
import { chunkText, DEFAULT_SEGMENT_CHARS } from "./segments";

const now = () => performance.now();
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** XML budget per document (zip-bomb guard); ~3000 Word pages, far above the page/char limits. */
const MAX_XML_BYTES = 192 * 1048576;

/** Metadata values of the hidden "metadata" story as UI fields ("docx.core.creator", "docx.comment.author"...). */
export function docxMetadataFields(ex: DocxExtraction): MetadataField[] {
  const out: MetadataField[] = [];
  const seen = new Set<string>();
  for (const v of ex.values) {
    if (v.story !== "metadata") continue;
    const kind = ex.parts[v.locs[0]?.part ?? -1]?.kind ?? "other";
    for (const f of v.fields) {
      const m = /^(comment|revision) (author|initials)$/.exec(f);
      const field = m ? `docx.${m[1]}.${m[2]}` : `docx.${kind}.${f}`;
      const key = `${field}\u0000${v.value}`;
      if (seen.has(key) || !v.value.trim()) continue;
      seen.add(key);
      out.push({ field, value: v.value.length > 500 ? v.value.slice(0, 500) + "…" : v.value });
    }
  }
  return out;
}

export async function ingestDocx(
  bytes: Uint8Array,
  opts: IngestOptions & { segmentChars?: number },
): Promise<IngestResult> {
  const t0 = now();
  let ex: DocxExtraction;
  try {
    ex = (await openDocx(bytes, { maxXmlBytes: MAX_XML_BYTES })).extraction;
  } catch (e) {
    if (e instanceof DocxError) {
      const msg = e.message;
      if (/too large/.test(msg))
        throw new LimitError(`This Word document is too large to process (${msg}). Split it into smaller files.`);
      throw new IngestError(`The file is not a readable Word document (${msg}).`);
    }
    throw e;
  }
  const tOpen = now();
  const text = ex.text;
  const pages = ex.stats.estimatedPages;
  if (pages > opts.maxPages) {
    throw new LimitError(
      `This Word document has about ${pages} pages; the limit is ${opts.maxPages} pages per document. Split it into smaller files and add them separately.`,
    );
  }
  if (text.length > opts.maxChars) {
    throw new LimitError(
      `This Word document has ${text.length.toLocaleString("en")} characters of text; the limit is ${opts.maxChars.toLocaleString("en")} per document. Split it into smaller files.`,
    );
  }
  const segments = chunkText(text, opts.segmentChars ?? DEFAULT_SEGMENT_CHARS);

  const warnings = ex.warnings.map(cap);
  const { inserted, deleted } = ex.stats.revisions;
  if (inserted + deleted > 0) {
    warnings.push(
      `The document contains tracked changes (${inserted} insertion(s), ${deleted} deletion(s)). Deleted text is analysed and replaced too; choose "accept changes" on export to drop it.`,
    );
  }
  if (ex.stats.comments > 0)
    warnings.push(
      `The document has ${ex.stats.comments} comment(s). Their text and authors are analysed; comments can be removed on export.`,
    );

  return {
    format: "docx",
    text,
    pageCount: pages,
    segments,
    docx: { viewer: toViewerModel(ex) },
    metadata: docxMetadataFields(ex),
    needsOcrPages: [],
    warnings,
    timings: {
      totalMs: now() - t0,
      openMs: tOpen - t0,
      unzipMs: ex.stats.timings.unzipMs,
      parseMs: ex.stats.timings.parseMs,
    },
  };
}
