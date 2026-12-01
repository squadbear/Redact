// Export: anonymized documents (+ optional plain text, report and key file) streamed into one ZIP.
// Documents are exported one at a time: original bytes and PDF geometry are read from IndexedDB, transferred to the
// document worker and dropped; each output is appended to the ZIP and periodically folded into a Blob so the
// browser can move it out of the JS heap. With bundle "auto" (added for incognito) a single document without extras
// is returned as the bare file instead of a one-entry ZIP.
import { strToU8, Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { markdownExtension } from "../core/ingest/format";
import { areaTextRanges, withAreaMasks } from "../core/pdf/areas";
import { stripRemovedSettings } from "../core/pseudo/policy";
import type { OutputMode, PiiLabel } from "../core/types";
import type {
  DocumentRecord,
  ExportOptions,
  ExportReplacement,
  ExportRequest,
  ExportSummary,
  InferenceInfo,
  ProjectRecord,
} from "./contracts";
import { db } from "./db";
import { exportDocumentTransfer } from "./documents";
import { computeReplacements, exportKeyData } from "./entities";
import { getInference } from "./inference";
import { errorMessage } from "./pipeline";
import { getProjectOrThrow } from "./project";
import { keyFileJson, seal } from "./vault";

/** Fold ZIP output chunks into a Blob every 32 MB. */
const BLOB_FLUSH_BYTES = 32 * 1024 * 1024;

// ------------------------------------------------------------------------------------------------ zip

/** Where exported files go: the ZIP, or one bare file (bundle "auto"). */
export interface ExportSink {
  /** Unique (case-insensitive) file name: "a.anon.pdf", "a (2).anon.pdf", ... */
  uniqueName(stem: string, suffix: string): string;
  /** `compress` = deflate inside a ZIP; `mime` = type of a bare file. */
  add(name: string, data: Uint8Array, compress: boolean, mime?: string): void;
}

export class ZipBuilder implements ExportSink {
  private chunks: Uint8Array<ArrayBuffer>[] = [];
  private pending = 0;
  private parts: Blob[] = [];
  private error: Error | undefined;
  private names = new Set<string>();
  private readonly zip = new Zip((err, data, final) => {
    if (err) {
      this.error = err;
      return;
    }
    this.chunks.push(data as Uint8Array<ArrayBuffer>);
    this.pending += data.length;
    if (this.pending >= BLOB_FLUSH_BYTES || final) this.flush();
  });

  /** Unique (case-insensitive) entry name: "a.anon.pdf", "a (2).anon.pdf", ... */
  uniqueName(stem: string, suffix: string): string {
    let candidate = stem + suffix;
    for (let i = 2; this.names.has(candidate.toLowerCase()); i++) candidate = `${stem} (${i})${suffix}`;
    this.names.add(candidate.toLowerCase());
    return candidate;
  }

  /** `compress` = deflate (text); otherwise stored (PDF/DOCX are already compressed). Name must be unique. */
  add(name: string, data: Uint8Array, compress: boolean): void {
    const entry = compress ? new ZipDeflate(name, { level: 6 }) : new ZipPassThrough(name);
    entry.mtime = new Date();
    this.zip.add(entry);
    entry.push(data, true);
    if (this.error) throw this.error;
  }

  finish(): Blob {
    this.zip.end();
    if (this.error) throw this.error;
    this.flush();
    return new Blob(this.parts, { type: "application/zip" });
  }

  private flush(): void {
    if (!this.chunks.length) return;
    this.parts.push(new Blob(this.chunks));
    this.chunks = [];
    this.pending = 0;
  }
}

/** Holds exactly one exported file as a Blob (bundle "auto" with one document and no extras). */
export class SingleFileSink implements ExportSink {
  file: { name: string; blob: Blob } | undefined;

  uniqueName(stem: string, suffix: string): string {
    return stem + suffix;
  }

  add(name: string, data: Uint8Array, _compress: boolean, mime = "application/octet-stream"): void {
    if (this.file) throw new Error("A single-file export holds exactly one file.");
    this.file = { name, blob: new Blob([data as Uint8Array<ArrayBuffer>], { type: mime }) };
  }
}

// ------------------------------------------------------------------------------------------------ helpers

const INVALID_NAME = /[\u0000-\u001f\u007f/\\:*?"<>|]+/g;

/** File name without extension, safe for ZIP entries on every OS. */
export function baseName(name: string): string {
  const dot = name.lastIndexOf(".");
  const stem = (dot > 0 ? name.slice(0, dot) : name).replace(INVALID_NAME, "_").replace(/\s+/g, " ").trim();
  return (stem || "document").slice(0, 150);
}

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

/** Middle part of exported file names (ExportOptions.fileSuffix): letters, digits, "-" and "_" only; default "anon". */
export function fileSuffixOf(opts: Pick<ExportOptions, "fileSuffix">): string {
  const s = (opts.fileSuffix ?? "").replace(/[^\p{L}\p{N}_-]+/gu, "").slice(0, 32);
  return s || "anon";
}

/**
 * Archive name. Deliberately generic: the collection name often contains the name of the person concerned.
 * "anonymized-<stamp>.zip", or "<suffix>-<stamp>.zip" for another file suffix (e.g. "redacted-…").
 */
export function zipFileName(d = new Date(), suffix = "anon"): string {
  return `${suffix === "anon" ? "anonymized" : suffix}-${stamp(d)}.zip`;
}

/** True when an export is delivered as one bare file instead of a ZIP (bundle "auto", see ExportOptions). */
export function isSingleFileExport(opts: ExportOptions): boolean {
  return (
    opts.bundle === "auto" && opts.docIds.length === 1 && !opts.includeText && !opts.includeReport && !opts.includeKey
  );
}

/** Applies sorted, non-overlapping replacements to plain text (overlaps are skipped defensively). */
export function applyToText(
  text: string,
  reps: ReadonlyArray<Pick<ExportReplacement, "start" | "end" | "replacement">>,
): string {
  let out = "",
    pos = 0;
  for (const r of reps) {
    if (r.start < pos || r.end > text.length) continue;
    out += text.slice(pos, r.start) + r.replacement;
    pos = r.end;
  }
  return out + text.slice(pos);
}

const CSV_RISKY = /^[=+\-@\t\r]/;

/** RFC 4180 field; formula-looking values get a leading apostrophe (spreadsheet formula injection). */
export function csvField(v: string | number | boolean | undefined): string {
  if (v === undefined) return "";
  let s = String(v);
  if (typeof v === "string" && CSV_RISKY.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

const csvLine = (fields: Array<string | number | boolean | undefined>) => fields.map(csvField).join(",");

// ------------------------------------------------------------------------------------------------ per document

interface DocReport {
  docId: string;
  /** Original document name (summary only; the report shows the ZIP entry name). */
  name: string;
  file: string;
  format: string;
  pages?: number;
  ok: boolean;
  error?: string;
  replaced: number;
  /** Area boxes blacked out (PDF). // added for area redaction */
  areas: number;
  byLabel: Partial<Record<PiiLabel, number>>;
  leaked: number;
  warnings: string[];
  ms: number;
}

async function replacementsFor(doc: DocumentRecord, opts: ExportOptions): Promise<ExportReplacement[]> {
  const reps = await computeReplacements(doc.id, opts.mode);
  const labels = new Map<string, PiiLabel>();
  await db.mentions
    .where("docId")
    .equals(doc.id)
    .each((m) => {
      labels.set(m.id, m.label);
    });
  const out: ExportReplacement[] = [];
  for (const r of reps) {
    if (r.mode === "keep") continue;
    // A mention deleted between the two reads must still be replaced: never drop a replacement.
    out.push({
      start: r.start,
      end: r.end,
      replacement: r.replacement,
      label: labels.get(r.mentionId) ?? "PROPER_NAME",
    });
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Use the same document writer and geometry for the native workspace and the launcher. */
export async function writeNativeDocument(
  doc: DocumentRecord,
  replacements: ExportReplacement[],
  opts: Pick<ExportOptions, "pdfStyle" | "includeText" | "docxAcceptRevisions" | "docxRemoveComments">,
  reviewedCopy = false,
) {
  const [file, content] = await Promise.all([db.files.get(doc.id), db.contents.get(doc.id)]);
  if (!file) throw new Error("The original file is missing from browser storage.");
  if (!content) throw new Error("The extracted text is missing. Reprocess the document.");
  const areas = doc.format === "pdf" ? (doc.areaRedactions ?? []) : [];
  // Text under a box is masked in the plain-text copy (added for area redaction); computed before the geometry is
  // transferred to the worker.
  let areaRanges: Array<[number, number]> = [];
  let imagePages: number[] = [];
  const req: ExportRequest = {
    format: doc.format,
    bytes: await file.blob.arrayBuffer(),
    text: content.text,
    replacements,
    scrubMetadata: true,
    ...(reviewedCopy ? { reviewedCopy: true } : {}),
  };
  if (doc.format === "pdf") {
    const pages = await db.pages.where("[docId+index]").between([doc.id, -Infinity], [doc.id, Infinity]).toArray();
    if (reviewedCopy)
      imagePages = pages
        .filter((p) => p.imageCoverage > 0 && !doc.redactFullPages?.includes(p.index))
        .map((p) => p.index + 1);
    req.pdf = {
      style: opts.pdfStyle,
      pages: pages.map((p) => ({
        index: p.index,
        start: p.start,
        end: p.end,
        box: p.box,
        rotate: p.rotate,
        geom: p.geom,
      })),
      redactFullPages: doc.redactFullPages ?? [],
      areas: areas.map(({ page, rect }) => ({ page, rect })),
    };
    if (opts.includeText && areas.length) areaRanges = areaTextRanges(content.text, pages, areas, "touch");
  } else if (doc.format === "docx") {
    req.docx = { acceptRevisions: opts.docxAcceptRevisions, removeComments: opts.docxRemoveComments };
  }
  // Bytes and the freshly loaded page geometry are transferred (detached) — nothing else holds them.
  const res = await exportDocumentTransfer(req);
  if (imagePages.length)
    res.warnings.push(`Images remain on page(s) ${imagePages.join(", ")}. Check their contents in the original.`);
  return { res, content, areaRanges };
}

async function exportOne(doc: DocumentRecord, opts: ExportOptions, zip: ExportSink): Promise<DocReport> {
  const t0 = performance.now();
  const replacements = await replacementsFor(doc, opts);
  const { res, content, areaRanges } = await writeNativeDocument(doc, replacements, opts);
  const base = baseName(doc.name);
  // A Markdown file comes back as Markdown (same extension); other text files as .txt.
  const md = doc.format === "txt" ? markdownExtension(doc.name) : null;
  const ext = md ?? doc.format;
  const suffix = fileSuffixOf(opts);
  const entry = zip.uniqueName(base, `.${suffix}.${ext}`);
  zip.add(entry, res.bytes, doc.format === "txt", md ? "text/markdown;charset=utf-8" : res.mime);
  if (opts.includeText && doc.format !== "txt") {
    const plain = applyToText(content.text, withAreaMasks(replacements, areaRanges)).replace(/\f/g, "\n\n");
    zip.add(zip.uniqueName(base, `.${suffix}.txt`), strToU8(plain), true, "text/plain");
  }
  const byLabel: Partial<Record<PiiLabel, number>> = {};
  for (const r of replacements) byLabel[r.label] = (byLabel[r.label] ?? 0) + 1;
  return {
    docId: doc.id,
    name: doc.name,
    file: entry,
    format: doc.format,
    pages: doc.pageCount,
    ok: true,
    replaced: replacements.length,
    areas: doc.areaRedactions?.length ?? 0,
    byLabel,
    leaked: res.verify.leaked,
    warnings: [...res.warnings],
    ms: Math.round(performance.now() - t0),
  };
}

// ------------------------------------------------------------------------------------------------ report & key

async function modelInfo(): Promise<InferenceInfo | null> {
  try {
    return await getInference().info();
  } catch {
    return null;
  }
}

/**
 * Machine- and human-readable export report: counts, settings and output file names, never mention text. The
 * collection name is left out on purpose (users often name collections after the people involved).
 */
export function buildReport(
  project: ProjectRecord,
  opts: ExportOptions,
  docs: DocReport[],
  model: InferenceInfo | null,
  at = new Date(),
): { json: string; csv: string } {
  const totals = {
    documents: docs.length,
    ok: 0,
    failed: 0,
    replaced: 0,
    areas: 0,
    leaked: 0,
    byLabel: {} as Partial<Record<PiiLabel, number>>,
  };
  for (const d of docs) {
    if (d.ok) totals.ok++;
    else totals.failed++;
    totals.replaced += d.replaced;
    totals.areas += d.areas;
    totals.leaked += d.leaked;
    for (const [l, n] of Object.entries(d.byLabel) as Array<[PiiLabel, number]>)
      totals.byLabel[l] = (totals.byLabel[l] ?? 0) + n;
  }
  const output = { ...stripRemovedSettings(project.settings.output), ...(opts.mode ? { mode: opts.mode } : {}) };
  const report = {
    generator: "pseudoano",
    reportVersion: 1,
    createdAt: at.toISOString(),
    settings: {
      output,
      detection: project.settings.detection,
      pdfStyle: opts.pdfStyle,
      docxAcceptRevisions: opts.docxAcceptRevisions,
      docxRemoveComments: opts.docxRemoveComments,
      includeText: opts.includeText,
      key: opts.includeKey ? { format: opts.includeKey.format, encrypted: Boolean(opts.includeKey.passphrase) } : false,
      metadataScrubbed: true,
    },
    model: model
      ? { backend: model.backend, variant: model.variant, batchSize: model.batchSize, threads: model.threads }
      : null,
    totals,
    documents: docs.map(({ docId: _docId, name: _name, ...d }) => d),
  };
  const labels = Object.keys(totals.byLabel).sort() as PiiLabel[];
  const rows = [
    csvLine(["file", "format", "pages", "status", "error", "replaced", "areas", "leaked", "warnings", ...labels]),
  ];
  for (const d of docs) {
    rows.push(
      csvLine([
        d.file,
        d.format,
        d.pages,
        d.ok ? "ok" : "failed",
        d.error,
        d.replaced,
        d.areas,
        d.leaked,
        d.warnings.join(" | "),
        ...labels.map((l) => d.byLabel[l] ?? 0),
      ]),
    );
  }
  return { json: JSON.stringify(report, null, 2), csv: `\uFEFF${rows.join("\r\n")}\r\n` };
}

/**
 * Human-readable key: every applied surface form -> its replacement under the project's output policy, or under the
 * export's mode override (`mode`) so it matches the exported documents (KeyFileData.mappings from the entity
 * service).
 */
export async function buildKeyCsv(projectId: string, mode?: OutputMode): Promise<string> {
  const data = await exportKeyData(projectId, mode);
  const rows = [
    csvLine(["original", "replacement", "label", "entity_id", "documents", "restore_status", "restore_as"]),
  ];
  for (const m of data.mappings) {
    const status = typeof m.restoreAs === "string" ? "matched" : m.restoreAs === null ? "ambiguous" : "irreversible";
    const fields = [
      m.original,
      m.replacement,
      m.label,
      m.entityId,
      m.documents,
      status,
      typeof m.restoreAs === "string" ? m.restoreAs : "",
    ];
    // Distinguish an original leading apostrophe from the one csvField inserts to protect a spreadsheet cell.
    rows.push(csvLine(fields.map((v) => (typeof v === "string" && v.startsWith("'") ? "'" + v : v))));
  }
  return `\uFEFF${rows.join("\r\n")}\r\n`;
}

// ------------------------------------------------------------------------------------------------ main

export async function exportDocuments(
  projectId: string,
  opts: ExportOptions,
  onProgress?: (done: number, total: number) => void,
): Promise<ExportSummary> {
  const t0 = performance.now();
  const project = await getProjectOrThrow(projectId);
  if (opts.docIds.length === 0) throw new Error("Select at least one document to export.");
  const single = isSingleFileExport(opts) ? new SingleFileSink() : undefined;
  const zip = new ZipBuilder();
  const sink: ExportSink = single ?? zip;
  const reports: DocReport[] = [];
  const total = opts.docIds.length;
  let done = 0;
  onProgress?.(0, total);

  const fail = (docId: string, name: string, format: string, error: string): DocReport => ({
    docId,
    name,
    file: name,
    format,
    ok: false,
    error,
    replaced: 0,
    areas: 0,
    byLabel: {},
    leaked: 0,
    warnings: [],
    ms: 0,
  });

  for (const docId of opts.docIds) {
    const doc = await db.documents.get(docId);
    if (!doc || doc.projectId !== projectId)
      reports.push(fail(docId, doc?.name ?? docId, doc?.format ?? "", "The document is not in this collection."));
    else if (doc.status !== "ready")
      reports.push(fail(docId, doc.name, doc.format, "The document hasn't finished processing."));
    else {
      try {
        reports.push(await exportOne(doc, opts, sink));
      } catch (e) {
        reports.push(fail(docId, doc.name, doc.format, errorMessage(e)));
      }
    }
    onProgress?.(++done, total);
  }

  if (!reports.some((r) => r.ok)) {
    const first = reports[0]?.error ?? "unknown error";
    throw new Error(
      reports.length === 1
        ? `Export failed: ${first}`
        : `Export failed for every selected document (first error: ${first})`,
    );
  }

  const documents = reports.map((r) => ({
    docId: r.docId,
    name: r.name,
    ok: r.ok,
    error: r.error,
    leaked: r.leaked,
    warnings: r.warnings,
    replaced: r.replaced,
    areas: r.areas,
  }));
  if (single) {
    if (!single.file) throw new Error("Export failed: no file was produced.");
    return { fileName: single.file.name, blob: single.file.blob, documents, ms: Math.round(performance.now() - t0) };
  }

  if (opts.includeReport) {
    const { json, csv } = buildReport(project, opts, reports, await modelInfo());
    zip.add(zip.uniqueName("report", ".json"), strToU8(json), true);
    zip.add(zip.uniqueName("report", ".csv"), strToU8(csv), true);
  }
  if (opts.includeKey) {
    const { format, passphrase } = opts.includeKey;
    // The key names the replacements written into these documents, i.e. under the export's mode override.
    const content =
      format === "csv" ? await buildKeyCsv(projectId, opts.mode) : await keyFileJson(projectId, opts.mode);
    const { bytes, encrypted } = await seal(content, passphrase);
    zip.add(zip.uniqueName("restoration-key", encrypted ? `.${format}.encrypted.json` : `.${format}`), bytes, true);
  }

  const blob = zip.finish();
  return {
    fileName: zipFileName(new Date(), fileSuffixOf(opts)),
    blob,
    documents,
    ms: Math.round(performance.now() - t0),
  };
}
