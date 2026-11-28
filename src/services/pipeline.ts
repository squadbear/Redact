// Document intake and the processing queue.
//
//   addFiles → validate (format, size, duplicate) → FileRecord + DocumentRecord(queued) → queue
//   queue (ONE document at a time, memory stays flat):
//     extracting  document worker ingest (bytes transferred) → contents + pages tables
//     detecting   inference worker detect over segments, streamed per segment → spans in document offsets
//     resolving   entities.ingestDetections → entities.propagateAfterDocument
//     ready       stats
//
// Live numbers go to the jobs store (zustand); DocumentRecord.status/progress are written to IndexedDB (throttled)
// so a reload resumes where it stopped. Document stats are kept current by the entity service (every mention write
// recomputes them in the same transaction); the pipeline only adds timings when a document becomes ready.
// The document worker shuts itself down when idle (documents.ts) to give PDFium's WASM heap back.
import * as Comlink from "comlink";
import type { Table } from "dexie";
import { LIMITS } from "../config/limits";
import { MIN_AREA_SIZE } from "../core/pdf/areas";
import { clampRect, type Rect } from "../core/pdf/geometry";
import { APPLIED_STATUSES, type PiiLabel } from "../core/types";
import type {
  AreaRedaction,
  DetectedSpan,
  DetectSegment,
  DocContentRecord,
  DocStatus,
  DocumentApi,
  DocumentRecord,
  IngestResult,
  PageRecord,
  ProjectRecord,
  SegmentResult,
} from "./contracts";
import { db } from "./db";
import { adoptLegacyCache, detectionSegments, releaseDetectionCache } from "./detection-cache";
import { checkFile, getDocuments } from "./documents";
import { ingestDetections, propagateAfterDocument, removeDocumentFromProject } from "./entities";
import { CHARS_PER_PAGE, ensureModel, getInference, getThroughput } from "./inference";
import { patchJob, removeJob, setJob } from "./jobs";
import { deleteDocumentData, getProjectOrThrow, touchProject } from "./project";
import { notifyDataDeleted, notifyStorageChanged } from "./storage-events";
import { isIncognito } from "./workspace";

const JOB_UPDATE_MS = 150;
const DB_PROGRESS_MS = 1_000;
const PAGE_CHUNK = 25;
const RUNNING: ReadonlySet<DocStatus> = new Set<DocStatus>(["queued", "extracting", "detecting", "resolving"]);

// ------------------------------------------------------------------------------------------------ errors

export class CancelledError extends Error {
  constructor() {
    super("Cancelled");
    this.name = "CancelledError";
  }
}

/**
 * The document (or its collection) was deleted while it was being processed, possibly by another tab: nothing more
 * is written for it. // added for cleanup
 */
export class DocumentGoneError extends Error {
  constructor() {
    super("This document no longer exists.");
    this.name = "DocumentGoneError";
  }
}

/** A file refused at intake; `message` is shown to the user as the reason. */
export class RejectedFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RejectedFileError";
  }
}

function isQuotaError(e: unknown): boolean {
  if (typeof e !== "object" || e === null) return false;
  const err = e as { name?: unknown; inner?: unknown };
  return err.name === "QuotaExceededError" || (err.inner !== undefined && isQuotaError(err.inner));
}

/** Readable message for the UI (never includes document text). */
export function errorMessage(e: unknown): string {
  if (isQuotaError(e)) {
    return "Browser storage is full. Remove documents or collections you no longer need (or clear the detection cache in Settings) and try again.";
  }
  if (e instanceof Error) return e.message || e.name || "Unexpected error";
  if (typeof e === "string" && e) return e;
  return "Unexpected error";
}

function isAbort(e: unknown): boolean {
  return (
    typeof e === "object" &&
    e !== null &&
    ((e as { name?: unknown }).name === "AbortError" || e instanceof CancelledError || e instanceof DocumentGoneError)
  );
}

// ------------------------------------------------------------------------------------------------ intake

let lastAddedAt = 0;

async function sha256Hex(blob: Blob): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()));
  let s = "";
  for (const b of digest) s += b.toString(16).padStart(2, "0");
  return s;
}

async function addOne(projectId: string, file: File): Promise<string> {
  if (file.size === 0) throw new RejectedFileError("The file is empty.");
  // Magic bytes + size caps from LIMITS, with a specific reason (.doc, encrypted Office file, Excel...).
  const check = await checkFile(file);
  if (check.format === null) throw new RejectedFileError(check.reason);
  const { format } = check;
  const sha256 = await sha256Hex(file);
  lastAddedAt = Math.max(Date.now(), lastAddedAt + 1);
  const doc: DocumentRecord = {
    id: crypto.randomUUID(),
    projectId,
    name: file.name || `document.${format}`,
    format,
    size: file.size,
    sha256,
    addedAt: lastAddedAt,
    status: "queued",
  };
  await db.transaction("rw", [db.projects, db.documents, db.files], async () => {
    // The collection may have been deleted meanwhile (another tab): no document without a collection.
    if (!(await db.projects.get(projectId))) throw new Error("This collection no longer exists.");
    const dup = await db.documents.where("[projectId+sha256]").equals([projectId, sha256]).first();
    if (dup) throw new RejectedFileError(`This file is already in the collection as "${dup.name}".`);
    await db.documents.add(doc);
    await db.files.add({ docId: doc.id, blob: file });
  });
  enqueue(doc.id);
  return doc.id;
}

/** Validates and stores files one by one (each is hashed, so only one file's bytes are in memory at a time). */
export async function addFiles(
  projectId: string,
  files: File[],
): Promise<{ accepted: string[]; rejected: Array<{ name: string; reason: string }> }> {
  await getProjectOrThrow(projectId);
  const accepted: string[] = [];
  const rejected: Array<{ name: string; reason: string }> = [];
  for (const file of files) {
    try {
      accepted.push(await addOne(projectId, file));
    } catch (e) {
      rejected.push({ name: file.name, reason: errorMessage(e) });
    }
  }
  if (accepted.length) await touchProject(projectId);
  return { accepted, rejected };
}

// ------------------------------------------------------------------------------------------------ queue

interface ActiveJob {
  docId: string;
  projectId: string;
  jobId: string;
  phase: DocStatus;
  cancelled: boolean;
  done: Promise<void>;
}

const queue: string[] = [];
let active: ActiveJob | undefined;
let running = false;
let idleWaiters: Array<() => void> = [];

function enqueue(docId: string): void {
  if (active?.docId === docId || queue.includes(docId)) return;
  queue.push(docId);
  void claim(docId);
  setJob({ docId, status: "queued", done: 0, total: 0 });
  kick();
}

// Cross-tab ownership (added for cleanup): the tab that queues a document holds its Web Lock until its job ends or it
// leaves the queue. Another tab's resume() and queue skip documents whose lock is taken, so two tabs never process
// (and load a model for) the same document; they wait for that lock and take the document over if its tab let go
// without finishing it (closed mid-way). Without Web Locks (old browsers) every tab owns what it queued.

const docLock = (docId: string): string => `pseudoano.doc:${docId}`;
/** docId → this tab's claim (pending or won). */
const claims = new Map<string, Promise<boolean>>();
const releases = new Map<string, () => void>();
/** docId → token of this tab's current claim; gone once unclaimed (a lock granted after that is let go at once). */
const tickets = new Map<string, object>();
/** docId → this tab's wait for another tab's lock on it (see watch). */
const watchers = new Map<string, AbortController>();

/** Makes this tab the one that processes `docId`. false: another tab already does. */
function claim(docId: string): Promise<boolean> {
  const have = claims.get(docId);
  if (have) return have;
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks?.request) return Promise.resolve(true);
  const ticket = {};
  tickets.set(docId, ticket);
  const won = new Promise<boolean>((resolve) => {
    locks
      // The callback may run before request() returns (Node) or in a later task (browsers).
      .request(docLock(docId), { ifAvailable: true }, (lock) => {
        // Not granted, or given up (unclaim) before it was: nothing is held.
        if (!lock || tickets.get(docId) !== ticket) {
          resolve(false);
          return undefined;
        }
        // Held until unclaim() (or until the tab closes).
        const held = new Promise<void>((release) => releases.set(docId, release));
        resolve(true);
        return held;
      })
      .catch(() => resolve(true));
  });
  claims.set(docId, won);
  void won.then((ok) => {
    if (ok || claims.get(docId) !== won) return;
    claims.delete(docId);
    if (tickets.get(docId) === ticket) tickets.delete(docId);
  });
  return won;
}

/** Gives `docId` up (its job ended, or it left the queue unprocessed). */
function unclaim(docId: string): void {
  claims.delete(docId);
  tickets.delete(docId);
  const release = releases.get(docId);
  releases.delete(docId);
  release?.();
}

/**
 * Another tab holds `docId`: waits until that tab lets go, then takes the document over if it is still unfinished
 * (that tab was closed mid-way). A document it finished, cancelled or deleted is left alone.
 */
function watch(docId: string): void {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks?.request || watchers.has(docId)) return;
  const ctl = new AbortController();
  watchers.set(docId, ctl);
  const done = () => {
    if (watchers.get(docId) === ctl) watchers.delete(docId);
  };
  void locks
    // Only a look: the lock goes back at once and resumeOne() claims the document like any other.
    .request(docLock(docId), { signal: ctl.signal }, () => db.documents.get(docId))
    .then((d) => {
      done();
      if (d && RUNNING.has(d.status)) return resumeOne(d.id);
    })
    .catch(done);
}

/** Takes `docId` out of the queue (cancelled / deleted before it ran). */
function dropQueued(docId: string): void {
  const qi = queue.indexOf(docId);
  if (qi < 0) return;
  queue.splice(qi, 1);
  unclaim(docId);
}

function kick(): void {
  if (running) return;
  running = true;
  void (async () => {
    try {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        const docId = id;
        // processDocument records its own failures; this only guards against storage disappearing mid-read.
        await processDocument(docId).catch(() => {
          removeJob(docId);
          unclaim(docId);
        });
      }
    } finally {
      running = false;
      const w = idleWaiters;
      idleWaiters = [];
      for (const r of w) r();
    }
  })();
}

/** Resolves when the queue is empty and nothing is processing. */
export function whenIdle(): Promise<void> {
  if (!running && queue.length === 0) return Promise.resolve();
  return new Promise((r) => idleWaiters.push(r));
}

export function queueSnapshot(): { active?: string; queued: string[] } {
  return { active: active?.docId, queued: [...queue] };
}

async function update(docId: string, changes: Partial<DocumentRecord>): Promise<boolean> {
  return (await db.documents.update(docId, changes)) > 0;
}

async function processDocument(docId: string): Promise<void> {
  // Another tab queued it first and processes it (added for cleanup); taken over if that tab lets go unfinished.
  if (!(await claim(docId))) {
    removeJob(docId);
    watch(docId);
    return;
  }
  const doc = await db.documents.get(docId);
  if (!doc || doc.status !== "queued") {
    removeJob(docId);
    unclaim(docId);
    return;
  }
  const project = await db.projects.get(doc.projectId);
  if (!project) {
    removeJob(docId);
    unclaim(docId);
    return;
  }

  let settle!: () => void;
  const job: ActiveJob = {
    docId,
    projectId: doc.projectId,
    jobId: `${docId}:${Date.now().toString(36)}`,
    phase: "queued",
    cancelled: false,
    done: new Promise<void>((r) => {
      settle = r;
    }),
  };
  active = job;
  try {
    await runJob(job, doc, project);
  } catch (e) {
    try {
      if (job.cancelled || isAbort(e))
        await update(docId, { status: "cancelled", progress: undefined, error: undefined });
      else await update(docId, { status: "error", progress: undefined, error: errorMessage(e) });
    } catch {
      /* document deleted or storage gone: nothing to report to */
    }
  } finally {
    try {
      // Deleted while it was processing (by another tab, whose delete could not stop this job): remove whatever was
      // written for it after that delete.
      if (!(await db.documents.get(docId))) await purgeDocument(docId, job.projectId);
    } catch {
      /* best-effort: the startup sweep removes leftovers */
    }
    active = undefined;
    removeJob(docId);
    unclaim(docId);
    settle();
  }
}

/**
 * Removes everything stored for a document whose DocumentRecord is already gone (added for cleanup): detection-cache
 * rows it owns, its mentions and the resolver state only it contributed, text, geometry and file.
 */
async function purgeDocument(docId: string, projectId: string): Promise<void> {
  await releaseDetectionCache([docId]);
  try {
    await removeDocumentFromProject(projectId, docId, { forget: true });
  } finally {
    await deleteDocumentData(docId);
    notifyStorageChanged();
  }
}

/** Writes only while the document exists, in the same transaction as the check (added for cleanup). */
async function whileExists(docId: string, tables: Table[], fn: () => Promise<unknown>): Promise<void> {
  await db.transaction("rw", [db.documents, ...tables], async () => {
    if (!(await db.documents.get(docId))) throw new DocumentGoneError();
    await fn();
  });
}

function check(job: ActiveJob): void {
  if (job.cancelled) throw new CancelledError();
}

async function runJob(job: ActiveJob, doc: DocumentRecord, project: ProjectRecord): Promise<void> {
  const { docId } = job;
  job.phase = "extracting";
  if (!(await update(docId, { status: "extracting", error: undefined, progress: undefined, stats: undefined }))) return;
  setJob({ docId, status: "extracting", done: 0, total: 0 });

  let extracted: Extracted | undefined = await extract(job, doc, getDocuments(), blackOutScansByDefault(doc, project));
  check(job);

  const detection = await detect(job, project, extracted);
  const { text } = extracted;
  extracted = undefined;
  check(job);

  job.phase = "resolving";
  await update(docId, { status: "resolving", progress: undefined });
  setJob({ docId, status: "resolving", done: 0, total: 0 });
  await ingestDetections(project.id, docId, text, detection.spans);
  const fresh = (await db.projects.get(project.id)) ?? project;
  if (fresh.settings.detection.propagate) await propagateAfterDocument(project.id, docId);
  if (job.cancelled) {
    await removeDocumentFromProject(project.id, docId);
    throw new CancelledError();
  }
  const stats = await computeDocStats(docId);
  job.phase = "ready";
  await update(docId, {
    status: "ready",
    progress: undefined,
    error: undefined,
    stats: { ...stats, detectMs: Math.round(detection.ms), extractMs: Math.round(detection.extractMs) },
  });
  await touchProject(project.id);
  notifyStorageChanged();
}

interface Extracted {
  text: string;
  segments: IngestResult["segments"];
  pageCount: number;
  extractMs: number;
}

/**
 * Incognito "just redact" sessions black out scanned pages (no text layer: their content is never analysed) unless
 * the user already decided per page (redactFullPages set, e.g. switched off in the viewer before a reprocess).
 * Collections keep the explicit choice in the viewer / review queue. // added for incognito
 */
export function blackOutScansByDefault(
  doc: Pick<DocumentRecord, "redactFullPages">,
  project: Pick<ProjectRecord, "settings">,
): boolean {
  return isIncognito() && project.settings.output.mode === "redact" && doc.redactFullPages === undefined;
}

async function extract(
  job: ActiveJob,
  doc: DocumentRecord,
  api: Comlink.Remote<DocumentApi>,
  blackOutScans = false,
): Promise<Extracted> {
  const file = await db.files.get(doc.id);
  if (!file)
    throw new Error("The original file is missing from browser storage. Remove the document and add it again.");
  const bytes = await file.blob.arrayBuffer();
  const t0 = performance.now();
  const res = await api.ingest(Comlink.transfer(bytes, [bytes]), doc.name, {
    maxPages: LIMITS.maxPagesPerDocument,
    maxChars: LIMITS.maxCharsPerDocument,
  });
  check(job);
  if (res.pageCount > LIMITS.maxPagesPerDocument) {
    throw new Error(
      `The document has ${res.pageCount} pages; the limit is ${LIMITS.maxPagesPerDocument}. Split it into smaller files.`,
    );
  }
  if (res.text.length > LIMITS.maxCharsPerDocument) {
    throw new Error(
      `The document has ${res.text.length.toLocaleString("en")} characters; the limit is ${LIMITS.maxCharsPerDocument.toLocaleString("en")}. Split it into smaller files.`,
    );
  }
  const content: DocContentRecord = {
    docId: doc.id,
    text: res.text,
    segments: res.segments,
    ...(res.docx ? { docx: res.docx } : {}),
  };
  // Deleted meanwhile (also by another tab): nothing is written.
  await whileExists(doc.id, [db.contents, db.pages], async () => {
    await db.pages.where("docId").equals(doc.id).delete();
    await db.contents.put(content);
  });
  const pages = res.pdf?.pages ?? [];
  for (let i = 0; i < pages.length; i += PAGE_CHUNK) {
    check(job);
    const chunk = pages.slice(i, i + PAGE_CHUNK).map((p): PageRecord => ({ ...p, docId: doc.id }));
    await whileExists(doc.id, [db.pages], () => db.pages.bulkPut(chunk));
  }
  const extractMs = res.timings?.totalMs ?? performance.now() - t0;
  await update(doc.id, {
    pageCount: res.pageCount,
    chars: res.text.length,
    needsOcrPages: res.needsOcrPages,
    metadata: res.metadata,
    warnings: res.warnings,
    ...(blackOutScans && res.needsOcrPages.length
      ? { redactFullPages: [...res.needsOcrPages].sort((a, b) => a - b) }
      : {}),
  });
  return { text: res.text, segments: res.segments, pageCount: res.pageCount, extractMs };
}

async function detect(
  job: ActiveJob,
  project: ProjectRecord,
  ex: Extracted,
): Promise<{ spans: DetectedSpan[]; ms: number; extractMs: number }> {
  const { docId } = job;
  const { text, segments } = ex;
  const bySegment = new Map<string, { start: number; end: number }>();
  const items: DetectSegment[] = [];
  let totalChars = 0;
  // Shared with the cache cleanup (detection-cache.ts), which recomputes cache keys from the same segment texts.
  for (const s of detectionSegments(text, segments)) {
    const id = `${docId}:${s.index}`;
    bySegment.set(id, { start: s.start, end: s.end });
    items.push({ id, text: s.text });
    totalChars += s.end - s.start;
  }
  const total = segments.length;
  let done = total - items.length;
  if (items.length === 0) return { spans: [], ms: 0, extractMs: ex.extractMs };

  job.phase = "detecting";
  await update(docId, { status: "detecting", progress: { done, total } });
  setJob({ docId, status: "detecting", done, total });

  await ensureModel();
  check(job);
  const det = project.settings.detection;
  const enabled = new Set<PiiLabel>(det.enabledLabels);
  // Pages differ a lot in density (DOCX "pages" are estimates), so speed is measured in chars and shown per page.
  const charsPerPage = Math.max(1, ex.pageCount > 0 ? text.length / ex.pageCount : CHARS_PER_PAGE);
  // Measured model speed of earlier documents (inference service) until this one has its own measurement.
  const prior = Math.max(1, getThroughput().charsPerSecond);
  const spans: DetectedSpan[] = [];
  let charsDone = 0;
  const t0 = performance.now();
  let lastJob = 0,
    lastDb = 0;

  const report = (force: boolean) => {
    const now = performance.now();
    const elapsed = (now - t0) / 1000;
    // Segments finish in bursts (windows are batched across segments) and speed varies per document (500-page run:
    // prior 3.7 pages/s, actual 2.2), so this document's own speed takes over once it has ~3 pages of signal, fully
    // at 15% done.
    const w = charsDone >= 8_000 && elapsed > 0.5 ? Math.min(1, charsDone / (0.15 * totalChars)) : 0;
    const rate = Math.max(1, (1 - w) * prior + (w > 0 ? w * (charsDone / elapsed) : 0));
    if (force || now - lastJob >= JOB_UPDATE_MS) {
      lastJob = now;
      patchJob(docId, {
        status: "detecting",
        done,
        total,
        pagesPerSecond: Math.round((rate / charsPerPage) * 10) / 10,
        etaSeconds: Math.max(0, Math.round((totalChars - charsDone) / rate)),
      });
    }
    if (force || now - lastDb >= DB_PROGRESS_MS) {
      lastDb = now;
      void db.documents.update(docId, { progress: { done, total } }).catch(() => undefined);
    }
  };
  report(true);

  const onSegment = (r: SegmentResult) => {
    if (job.cancelled) return;
    const seg = bySegment.get(r.id);
    if (!seg) return;
    bySegment.delete(r.id);
    for (const s of r.spans) {
      if (!enabled.has(s.label)) continue;
      const start = s.start + seg.start,
        end = s.end + seg.start;
      if (end <= start || start < seg.start || end > seg.end) continue;
      spans.push({ ...s, start, end });
    }
    done++;
    charsDone += seg.end - seg.start;
    report(false);
  };

  // Incognito: the worker neither reads nor writes the detection cache (it lives in the browser's IndexedDB).
  // `owner`: the cache rows this document writes or reuses are released when it is deleted.
  const opts = {
    rules: det.rules,
    suppressNonPersonal: det.suppressNonPersonal,
    sensitiveKeywords: det.flagSensitiveKeywords,
    useCache: !isIncognito(),
    owner: docId,
  };
  await getInference().detect(job.jobId, items, opts, Comlink.proxy(onSegment));
  check(job);
  const ms = performance.now() - t0;
  report(true);
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  return { spans, ms, extractMs: ex.extractMs };
}

// ------------------------------------------------------------------------------------------------ control

async function signalCancel(job: ActiveJob): Promise<void> {
  job.cancelled = true;
  // Extraction can't be interrupted (PDFium call); it is discarded when it returns.
  if (job.phase === "detecting") {
    try {
      await getInference().cancel(job.jobId);
    } catch {
      /* worker gone: detect rejects on its own */
    }
  }
}

/** Cancels the running job of `docId` (if any) and waits until it has stopped writing. */
async function stopActive(docId: string): Promise<void> {
  const job = active;
  if (job?.docId !== docId) return;
  await signalCancel(job);
  await job.done;
}

export async function cancelDocument(docId: string): Promise<void> {
  dropQueued(docId);
  const job = active?.docId === docId ? active : undefined;
  if (job) await signalCancel(job);
  const doc = await db.documents.get(docId);
  if (doc && RUNNING.has(doc.status)) await update(docId, { status: "cancelled", progress: undefined });
  if (!job) removeJob(docId);
}

/** Stops queued/running documents of a project (before deleting it). */
export async function cancelProject(projectId: string): Promise<void> {
  const ids = new Set(await db.documents.where("projectId").equals(projectId).primaryKeys());
  for (const id of [...queue]) {
    if (!ids.has(id)) continue;
    removeJob(id);
    dropQueued(id);
  }
  if (active && active.projectId === projectId) await stopActive(active.docId);
}

/**
 * Another tab deleted these documents (added for cleanup): drop them from this tab's queue and stop the running job if
 * it is one of them. That job then removes what it wrote after the delete (processDocument).
 */
export async function stopDeleted(docIds: ReadonlyArray<string>): Promise<void> {
  const ids = new Set(docIds);
  for (const id of [...queue]) {
    if (!ids.has(id)) continue;
    removeJob(id);
    dropQueued(id);
  }
  if (active && ids.has(active.docId)) await stopActive(active.docId);
}

export async function reprocessDocument(docId: string): Promise<void> {
  const doc = await db.documents.get(docId);
  if (!doc) throw new Error("This document no longer exists.");
  const qi = queue.indexOf(docId);
  if (qi >= 0) queue.splice(qi, 1);
  await stopActive(docId);
  // Cache rows without owners are found by the text that is about to go: make them this document's (added for cleanup).
  await adoptLegacyCache(docId, await db.contents.get(docId));
  // Mentions are owned by the entity service (it also updates entities, the resolver and propagated links).
  await removeDocumentFromProject(doc.projectId, docId);
  await db.transaction("rw", [db.documents, db.contents, db.pages], async () => {
    await db.pages.where("docId").equals(docId).delete();
    await db.contents.delete(docId);
    await db.documents.update(docId, {
      status: "queued",
      error: undefined,
      progress: undefined,
      stats: undefined,
      warnings: undefined,
      metadata: undefined,
      needsOcrPages: undefined,
      pageCount: undefined,
      chars: undefined,
    });
  });
  enqueue(docId);
}

/**
 * Deletes a document and everything derived from it: its detection-cache rows (unless another document uses the same
 * text), mentions, resolver state that only it contributed (entities found nowhere else), contents, geometry and file.
 */
export async function removeDocument(docId: string): Promise<void> {
  const doc = await db.documents.get(docId);
  if (!doc) return;
  dropQueued(docId);
  await stopActive(docId);
  // Before the contents row goes: legacy cache rows are found by recomputing keys from its text. Never throws.
  await releaseDetectionCache([docId]);
  try {
    await removeDocumentFromProject(doc.projectId, docId, { forget: true });
  } finally {
    await deleteDocumentData(docId);
    removeJob(docId);
    notifyDataDeleted({ docIds: [docId], fromProject: doc.projectId });
  }
  await touchProject(doc.projectId);
}

let resumed: Promise<void> | undefined;

/**
 * On app start: re-queue documents that were queued or interrupted mid-processing (oldest first). Documents another
 * open tab has queued or is processing are left to it (their Web Lock is taken), and taken over if that tab is closed
 * before it finishes them (added for cleanup).
 */
export function resume(): Promise<void> {
  resumed ??= (async () => {
    const docs = await db.documents
      .where("status")
      .anyOf([...RUNNING])
      .toArray();
    docs.sort((a, b) => a.addedAt - b.addedAt);
    for (const d of docs) await resumeOne(d.id);
  })().finally(() => {
    resumed = undefined;
  });
  return resumed;
}

/** Re-queues one unfinished document, unless this tab already has it or another tab does (then: watch). */
async function resumeOne(docId: string): Promise<void> {
  const mine = () => active?.docId === docId || queue.includes(docId);
  if (mine()) return;
  if (!(await claim(docId))) {
    watch(docId);
    return;
  }
  // Read under the claim: another tab may have finished it since it was listed.
  const d = await db.documents.get(docId);
  if (mine()) return;
  if (!d || !RUNNING.has(d.status)) {
    unclaim(docId);
    return;
  }
  if (d.status === "resolving") {
    try {
      await removeDocumentFromProject(d.projectId, d.id);
    } catch {
      /* re-ingest overwrites */
    }
  }
  if (d.status !== "queued") await update(d.id, { status: "queued", progress: undefined });
  enqueue(d.id);
}

// ------------------------------------------------------------------------------------------------ document data

export async function setRedactFullPages(docId: string, pages: number[]): Promise<void> {
  const clean = [...new Set(pages.filter((p) => Number.isInteger(p) && p >= 0))].sort((a, b) => a - b);
  if (!(await update(docId, { redactFullPages: clean }))) throw new Error("This document no longer exists.");
}

// Area boxes (added for area redaction): each call is one read-modify-write of DocumentRecord.areaRedactions inside a
// transaction, so concurrent edits (two tabs, quick successive drags) never drop a box.

/** The page's box (user space), from its layout record. */
async function areaPageBox(docId: string, page: number): Promise<Rect> {
  const rec = Number.isInteger(page) && page >= 0 ? await db.pages.get([docId, page]) : undefined;
  if (!rec) throw new Error(`Page ${page + 1} of this document is not available. Wait until it is processed.`);
  return rec.box;
}

/** `rect` normalized and clamped to the page box; throws when what is left is too small to be a box. */
function cleanAreaRect(rect: Rect, box: Rect): Rect {
  if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isFinite))
    throw new Error("The box has invalid coordinates.");
  const r = clampRect(rect, box);
  if (r[2] - r[0] < MIN_AREA_SIZE || r[3] - r[1] < MIN_AREA_SIZE)
    throw new Error("The box is too small or lies outside the page.");
  return r;
}

async function pdfDocOrThrow(docId: string): Promise<DocumentRecord> {
  const doc = await db.documents.get(docId);
  if (!doc) throw new Error("This document no longer exists.");
  if (doc.format !== "pdf") throw new Error("Boxes can only be drawn on PDF pages.");
  return doc;
}

export function addAreaRedaction(docId: string, area: Pick<AreaRedaction, "page" | "rect">): Promise<AreaRedaction> {
  return db.transaction("rw", [db.documents, db.pages], async () => {
    const doc = await pdfDocOrThrow(docId);
    const rect = cleanAreaRect(area.rect, await areaPageBox(docId, area.page));
    const rec: AreaRedaction = { id: crypto.randomUUID(), page: area.page, rect, createdAt: Date.now() };
    await db.documents.update(docId, { areaRedactions: [...(doc.areaRedactions ?? []), rec] });
    return rec;
  });
}

export function updateAreaRedaction(docId: string, id: string, rect: Rect): Promise<void> {
  return db.transaction("rw", [db.documents, db.pages], async () => {
    const doc = await pdfDocOrThrow(docId);
    const list = doc.areaRedactions ?? [];
    const i = list.findIndex((a) => a.id === id);
    if (i < 0) throw new Error("This box no longer exists.");
    const next = [...list];
    next[i] = { ...list[i], rect: cleanAreaRect(rect, await areaPageBox(docId, list[i].page)) };
    await db.documents.update(docId, { areaRedactions: next });
  });
}

export function removeAreaRedactions(docId: string, ids: string[]): Promise<void> {
  const drop = new Set(ids);
  return db.transaction("rw", db.documents, async () => {
    const doc = await db.documents.get(docId);
    const list = doc?.areaRedactions ?? [];
    const next = list.filter((a) => !drop.has(a.id));
    if (next.length !== list.length) await db.documents.update(docId, { areaRedactions: next });
  });
}

export async function getFileBytes(docId: string): Promise<ArrayBuffer> {
  const f = await db.files.get(docId);
  if (!f) throw new Error("The original file is missing from browser storage.");
  return f.blob.arrayBuffer();
}

export function getContent(docId: string): Promise<DocContentRecord | undefined> {
  return db.contents.get(docId);
}

/** PDF pages `from`..`to` (both inclusive, 0-based). */
export function getPages(docId: string, from: number, to: number): Promise<PageRecord[]> {
  if (to < from) return Promise.resolve([]);
  return db.pages.where("[docId+index]").between([docId, from], [docId, to], true, true).toArray();
}

// ------------------------------------------------------------------------------------------------ stats

export interface DocStats {
  mentions: number;
  byLabel: Partial<Record<PiiLabel, number>>;
  suggested: number;
}

/** Applied mentions (auto + accepted) per label, plus suggestions awaiting review (same rule as the entity service). */
export async function computeDocStats(docId: string): Promise<DocStats> {
  const byLabel: Partial<Record<PiiLabel, number>> = {};
  let mentions = 0,
    suggested = 0;
  await db.mentions
    .where("docId")
    .equals(docId)
    .each((m) => {
      if (APPLIED_STATUSES.has(m.status)) {
        mentions++;
        byLabel[m.label] = (byLabel[m.label] ?? 0) + 1;
      } else if (m.status === "suggested") suggested++;
    });
  return { mentions, byLabel, suggested };
}

/** Test hook: forget in-memory queue state (the database is the source of truth). */
export function __resetPipelineForTests(): void {
  queue.length = 0;
  active = undefined;
  for (const id of [...claims.keys()]) unclaim(id);
  for (const w of watchers.values()) w.abort();
  watchers.clear();
}
