import * as Comlink from "comlink";
import { markdownExtension } from "../core/ingest/format";
import type { ReviewText } from "../core/ingest/request-text";
import { AREA_TEXT_MARK, areaTextRanges, withAreaMasks } from "../core/pdf/areas";
import {
  type Approval,
  type RequestDraft,
  type RequestMention,
  type RequestPart,
  renderRequest,
  reviewedMarkdownName,
  type SourceReview,
} from "../core/requests";
import type { PiiLabel } from "../core/types";
import { sha256Hex } from "../workers/inference-cache";
import type { DocumentRecord } from "./contracts";
import { db } from "./db";
import { defaultIngestOptions, getDocuments } from "./documents";
import { computeReplacements, markMany, setMentionStatus } from "./entities";
import { writeNativeDocument, ZipBuilder } from "./export";

type ReviewedPart = RequestPart & { warnings: string[] };

/** Map native selections onto the outgoing excerpts. A partially omitted selection or one touched by
 * an area box gets a black mark: its private original cannot be recovered from that outgoing text. */
export function applyRequestSelections(
  nativeText: string,
  projection: ReviewText,
  mentions: RequestMention[],
  areas: Array<[number, number]>,
): ReviewedPart {
  const edits = withAreaMasks(
    mentions.map((m) => ({ start: m.start, end: m.end, replacement: "" })),
    areas,
  );
  const mentionAt = new Map(mentions.map((m) => [m.start, m]));
  // Word can split a single name into several contiguous formatting runs.
  const ranges: ReviewText["ranges"] = [];
  let outputEnd = 0;
  for (const r of projection.ranges) {
    const end = r.outputStart + r.end - r.start;
    if (
      r.outputStart < outputEnd ||
      r.start < 0 ||
      r.end <= r.start ||
      r.end > nativeText.length ||
      projection.text.slice(r.outputStart, end) !== nativeText.slice(r.start, r.end)
    )
      throw new Error("The document layout changed. Open it again before approving.");
    const prev = ranges.at(-1);
    if (prev && prev.end === r.start && r.outputStart === outputEnd) prev.end = r.end;
    else ranges.push({ ...r });
    outputEnd = end;
  }

  const kept: RequestMention[] = [];
  const pieces: string[] = [];
  let pos = 0;
  let offsetDelta = 0;
  for (const range of ranges) {
    // Locate the intersecting selections without scanning every mention again for each Word paragraph.
    let lo = 0;
    let hi = edits.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (edits[mid].end <= range.start) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < edits.length && edits[i].start < range.end; i++) {
      const edit = edits[i];
      const start = range.outputStart + Math.max(range.start, edit.start) - range.start;
      const end = range.outputStart + Math.min(range.end, edit.end) - range.start;
      const whole = edit.start >= range.start && edit.end <= range.end;
      const mention = whole && edit.replacement !== AREA_TEXT_MARK ? mentionAt.get(edit.start) : undefined;
      if (mention) {
        kept.push({ ...mention, start: start + offsetDelta, end: end + offsetDelta });
      } else {
        pieces.push(projection.text.slice(pos, start), AREA_TEXT_MARK);
        offsetDelta += AREA_TEXT_MARK.length - (end - start);
        pos = end;
      }
    }
  }
  pieces.push(projection.text.slice(pos));
  return { text: pieces.join(""), mentions: kept, warnings: projection.warnings };
}

async function projectDocument(doc: DocumentRecord, text: string): Promise<ReviewText> {
  if (doc.format === "txt") {
    if (!text.trim()) throw new Error("The file contains no text.");
    return { text, ranges: [{ start: 0, end: text.length, outputStart: 0 }], warnings: [] };
  }
  const file = await db.files.get(doc.id);
  if (!file) throw new Error("The original is no longer available.");
  const bytes = await file.blob.arrayBuffer();
  return getDocuments().projectRequestText(Comlink.transfer(bytes, [bytes]), doc.format, defaultIngestOptions(), {
    nativeText: text,
    excludedPages: doc.redactFullPages,
  });
}

async function nativeMentions(docId: string, nativeText: string) {
  const replacements = await computeReplacements(docId, "indexed");
  const ids = [...new Set(replacements.flatMap((r) => (r.entityId ? [r.entityId] : [])))];
  const entities = new Map((await db.entities.bulkGet(ids)).flatMap((e) => (e ? [[e.id, e] as const] : [])));
  const rows = await db.mentions.bulkGet(replacements.map((r) => r.mentionId));
  return replacements.map((r, i) => {
    const m = rows[i];
    if (!m || m.docId !== docId || r.mode !== "indexed") throw new Error("The source changed. Rebuild its preview.");
    const entity = r.entityId ? entities.get(r.entityId) : undefined;
    return {
      start: r.start,
      end: r.end,
      label: entity?.label ?? m.label,
      entityId: r.entityId ?? m.id,
      canonical: entity?.canonical ?? m.text,
      original: nativeText.slice(r.start, r.end),
      variant: m.text,
      index: entity?.index,
    };
  });
}

export async function readRequestPart(docId: string): Promise<ReviewedPart> {
  const [content, doc] = await Promise.all([db.contents.get(docId), db.documents.get(docId)]);
  if (!content || doc?.status !== "ready") throw new Error("Finish processing this document before previewing.");
  let projection: ReviewText;
  try {
    projection = await projectDocument(doc, content.text);
  } catch (err) {
    throw new Error(doc.name + " — " + (err instanceof Error ? err.message : String(err)));
  }
  if (projection.imageOnly) return { text: "", mentions: [], warnings: projection.warnings };
  const mentions = await nativeMentions(docId, content.text);
  const areas = doc.areaRedactions ?? [];
  let masked: Array<[number, number]> = [];
  if (areas.length) {
    const indexes = [...new Set(areas.map((a) => a.page))];
    const pages = await db.pages.bulkGet(indexes.map((i): [string, number] => [docId, i]));
    for (const page of pages)
      if (!page || page.geom.charLine.length !== page.end - page.start)
        throw new Error("The layout for a marked area is unavailable. Reopen the document before previewing.");
    masked = areaTextRanges(
      content.text,
      pages.filter((p) => p !== undefined),
      areas,
      "touch",
    );
  }
  return applyRequestSelections(content.text, projection, mentions, masked);
}

/** The reviewed binary archive stays in browser memory until its restore snapshot has been committed. */
export async function prepareReviewedFiles(
  draft: Pick<RequestDraft, "collection" | "choices">,
  sources: readonly { docId: string }[],
  reviewedScanPages?: ReadonlyMap<string, readonly number[]>,
) {
  if (!sources.length) throw new Error("Add a document to download a file copy.");
  const docs: DocumentRecord[] = [];
  const snapshot: RequestDraft = { ...draft, question: { text: "", mentions: [] }, sources: [] };
  for (const { docId } of sources) {
    const [doc, content] = await Promise.all([db.documents.get(docId), db.contents.get(docId)]);
    if (doc?.status !== "ready" || !content) throw new Error("Finish processing each file before downloading a copy.");
    const scanPages =
      doc.needsOcrPages?.filter(
        (i) => !doc.redactFullPages?.includes(i) && !reviewedScanPages?.get(docId)?.includes(i),
      ) ?? [];
    if (scanPages.length) {
      const pages = scanPages.map((i) => i + 1).join(", ");
      throw new Error(
        `${doc.name} contains scanned images. Black out page(s) ${pages} on export in the viewer, or remove this file.`,
      );
    }
    docs.push(doc);
    snapshot.sources.push({ text: content.text, mentions: await nativeMentions(docId, content.text) });
  }

  const assigned = new Map<RequestMention, string>();
  const collectionIds = new Map<string, string>();
  const rendered = renderRequest(snapshot, (mention, token, identityId) => {
    assigned.set(mention, token);
    if (identityId) collectionIds.set(token, identityId);
  });
  const zip = new ZipBuilder();
  const files: Array<{ name: string; sha256: string; warnings: string[] }> = [];
  const manifest: string[] = [];
  const pdfSections: string[] = [];
  const issued = new Set<string>();
  for (const [i, doc] of docs.entries()) {
    try {
      const part = snapshot.sources[i];
      const replacements = part.mentions.map((m) => ({
        start: m.start,
        end: m.end,
        label: m.label as PiiLabel,
        replacement: assigned.get(m)!,
      }));
      const { res, content } = await writeNativeDocument(
        doc,
        replacements,
        {
          pdfStyle: "replacement",
          docxAcceptRevisions: true,
          docxRemoveComments: true,
          includeText: false,
        },
        true,
      );
      if (part.text !== content.text) throw new Error("The source changed. Prepare the files again.");
      if (res.verify.leaked || !res.issuedTokens)
        throw new Error("The output check failed. Review this document before downloading.");
      const ext = (doc.format === "txt" ? markdownExtension(doc.name) : null) ?? doc.format;
      const name = `Source-${String(i + 1).padStart(2, "0")}.${ext}`;
      if (doc.format === "pdf") {
        if (!res.reviewedMarkdown) throw new Error("The reviewed PDF text is unavailable. Prepare the files again.");
        pdfSections.push(`## ${name}\n\n${res.reviewedMarkdown}`);
      }
      files.push({
        name,
        sha256: await sha256Hex(res.bytes as Uint8Array<ArrayBuffer>),
        warnings: res.warnings,
      });
      zip.add(name, res.bytes, doc.format === "txt");
      for (const token of res.issuedTokens) issued.add(token);
      manifest.push([name, ...res.issuedTokens].join("\n"));
    } catch (e) {
      throw new Error(doc.name + " — " + (e instanceof Error ? e.message : String(e)));
    }
  }
  let companion: Approval["companion"];
  if (pdfSections.length) {
    const bytes = new TextEncoder().encode(`# Reviewed PDF text\n\n${pdfSections.join("\n\n")}\n`);
    zip.add(reviewedMarkdownName, bytes, true);
    companion = { name: reviewedMarkdownName, sha256: await sha256Hex(bytes) };
    manifest.push(reviewedMarkdownName);
  }
  const usedIdentities = new Set([...issued].map((token) => collectionIds.get(token)));
  return {
    blob: zip.finish(),
    files,
    companion,
    snapshot,
    rendered: {
      text: manifest.join("\n\n"),
      aliases: Object.fromEntries([...issued].map((token) => [token, rendered.aliases[token]])),
      identities: rendered.identities.filter((id) => usedIdentities.has(id.id)),
      ...(rendered.collectionRevision !== undefined ? { collectionRevision: rendered.collectionRevision } : {}),
    },
  };
}

/** Save native text offsets and geometry so the same original can reopen with these review decisions. */
export async function captureSourceReview(docId: string): Promise<SourceReview> {
  const [content, doc] = await Promise.all([db.contents.get(docId), db.documents.get(docId)]);
  if (!content || !doc) throw new Error("This source is unavailable.");
  const mentions = await db.mentions.where("docId").equals(docId).toArray();
  const ignored = new Set(
    (await db.entities.where("projectId").equals(doc.projectId).toArray()).filter((e) => e.ignored).map((e) => e.id),
  );
  const marks: SourceReview["marks"] = [];
  for (const mention of mentions) {
    const { start, end, label, entityId } = mention;
    // The workspace's “keep everywhere” action can live on an entity instead of its individual mentions.
    const status = entityId && ignored.has(entityId) ? "rejected" : mention.status;
    if (status === "accepted" || status === "rejected") marks.push({ start, end, label, status });
  }
  const pdf =
    doc.format === "pdf"
      ? {
          excludedPages: doc.redactFullPages ?? [],
          areas: (doc.areaRedactions ?? []).map(({ page, rect }) => ({ page, rect })),
        }
      : undefined;
  return { version: 2, nativeTextHash: await sha256Hex(content.text), marks, ...(pdf ? { pdf } : {}) };
}

export async function replaySourceReview(docId: string, review: SourceReview): Promise<boolean> {
  const [content, doc] = await Promise.all([db.contents.get(docId), db.documents.get(docId)]);
  if (!content || !doc) return false;
  // V1 offsets were measured on pre-projected text. Plain text alone has the same offset contract.
  if (review.version === 1 && doc.format !== "txt") return false;
  const expected = review.version === 2 ? review.nativeTextHash : review.projectionHash;
  if ((await sha256Hex(content.text)) !== expected) return false;
  if (review.marks.some((m) => m.start < 0 || m.end > content.text.length || m.end <= m.start)) return false;
  const pdf = review.version === 2 ? review.pdf : undefined;
  if (
    pdf &&
    (doc.format !== "pdf" ||
      [...pdf.excludedPages, ...pdf.areas.map((a) => a.page)].some(
        (page) => !Number.isInteger(page) || page < 0 || page >= (doc.pageCount ?? 0),
      ))
  )
    return false;
  const accepted = review.marks
    .filter((m) => m.status === "accepted")
    .map(({ start, end, label }) => ({ docId, start, end, label }));
  if (accepted.length) await markMany(accepted);
  const rejected = new Set(
    review.marks.filter((m) => m.status === "rejected").map((m) => `${m.start}:${m.end}:${m.label}`),
  );
  if (rejected.size) {
    const mentions = await db.mentions.where("docId").equals(docId).toArray();
    for (const m of mentions)
      if (rejected.has(`${m.start}:${m.end}:${m.label}`)) await setMentionStatus(m.id, "rejected");
  }
  if (pdf)
    await db.documents.update(docId, {
      redactFullPages: pdf.excludedPages,
      areaRedactions: pdf.areas.map(({ page, rect }) => ({
        page,
        rect,
        id: crypto.randomUUID(),
        createdAt: Date.now(),
      })),
    });
  return true;
}
