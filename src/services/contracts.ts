// Contracts between the build modules. Owners implement these; consumers code against them.
// Changing a contract = coordinate (and keep this file the single source of truth).
//
//   UI (src/app/**)  ──hooks/actions──▶  services (src/services/**)  ──Comlink──▶  workers (src/workers/**)
//                                             │                                       │
//                                       Dexie (IndexedDB)                       src/core/** (pure)

import type { DocxViewerModel } from "../core/docx";
import type { PageGeometry, Rect } from "../core/pdf/geometry";
import type { PseudoSettings } from "../core/pseudo/policy";
import type { RestoreReplyResult } from "../core/pseudo/restore";
import type { LinkReason } from "../core/resolve/cluster";

import type { DocFormat, Entity, Mention, MentionSource, OutputMode, PiiLabel, Span } from "../core/types";

export type { RestoreReplyResult } from "../core/pseudo/restore";
export type RestoreReplyMode = "indexed" | "pseudonym";

// =================================================================================================================
// Inference worker  (owner: src/workers/inference.worker.ts + src/services/inference.ts)
// =================================================================================================================

export type Backend = "webgpu" | "wasm";
/**
 * fp16  = WebGPU default (external-data model_ext_fp16.onnx; spans identical to full precision on the quality set)
 * q4f16 = WebGPU low-memory option (174 MB, ~3 GB peak; changes some spans)
 * q8    = WASM default (external-data model_ext_quantized.onnx, else model_quantized.onnx)
 * The full-precision model (fp32, 1.2 GB) is not offered: fp16 gives the same spans, faster, at half the size.
 */
export type ModelVariant = "fp16" | "q4f16" | "q8";

export interface InferenceInitOptions {
  backend?: "auto" | Backend;
  variant?: "auto" | ModelVariant;
  /** WASM threads; default min(8, hardwareConcurrency). */
  threads?: number;
  /** Windows per forward pass; default 8 on WebGPU, 1 on WASM. */
  batchSize?: number;
  /** Unload the session after this much idle time (ms, 0 = never). Default LIMITS.modelIdleUnloadMs. // added by ui-shell */
  idleUnloadMs?: number;
}

export interface InferenceInfo {
  backend: Backend;
  variant: ModelVariant;
  threads: number;
  batchSize: number;
  labels: PiiLabel[];
  loadMs: number;
  /** Reason the auto-selection fell back (e.g. "WebGPU adapter unavailable"). */
  fallbackReason?: string;
  gpu?: { vendor?: string; architecture?: string; f16: boolean };
}

export type InferenceLoadProgress = {
  phase: "download" | "init" | "warmup";
  loaded: number;
  total: number;
  file?: string;
};

/** One unit of detection work (PDF: a page; DOCX: a chunk of paragraphs <= ~4000 chars cut at paragraph ends). */
export interface DetectSegment {
  /** Unique key, e.g. `${docId}:${index}`. */
  id: string;
  text: string;
}

export interface DetectOptions {
  /** Run src/core/detect/rules.ts and merge (research: +21 pts core recall). Default true. */
  rules?: boolean;
  /** Drop model spans inside legal citations / public bodies (findNonPersonalRanges). Default true. */
  suppressNonPersonal?: boolean;
  /**
   * Use the IndexedDB result cache. Default true. The cache stores the MODEL's spans keyed by
   * sha256(MODEL_OUTPUT_VERSION + variant + text); rules/merge/keywords are re-applied on every hit (they take
   * ~0.3 ms per page), so rule changes never need re-inference. // note by inference
   */
  useCache?: boolean;
  /**
   * Add health / criminal-record keyword phrases (src/core/detect/sensitive.ts) as `suggested` spans. Default true.
   * // added by inference
   */
  sensitiveKeywords?: boolean;
  /**
   * Document the segments belong to: recorded as an owner of the cache rows it writes or reuses, so deleting the
   * document releases them (src/services/detection-cache.ts). // added for cleanup
   */
  owner?: string;
}

export interface DetectedSpan extends Span {
  source: Extract<MentionSource, "model" | "rule">;
  /** Rule id for rule spans. */
  rule?: string;
  /**
   * Review hint, NOT to be applied: store as MentionStatus "suggested". Set for health / criminal keyword phrases
   * (rule "sensitive-keyword") and for the model's own HEALTH_DATA / CRIMINAL_OFFENCE_DATA spans (research: noise).
   * // added by inference
   */
  suggested?: boolean;
}

export interface SegmentResult {
  id: string;
  spans: DetectedSpan[];
  cached: boolean;
  /** Model positions processed (0 when cached). */
  positions: number;
  ms: number;
  /**
   * Set when this segment could not be processed (spans is then empty). detect() still finishes the other
   * segments and then rejects with a summary error, so a failed page is never silently "clean". // added by inference
   */
  error?: string;
}

export interface DetectStats {
  segments: number;
  cachedSegments: number;
  positions: number;
  ms: number;
  positionsPerSecond: number;
  /** Wall time of the model phase (uncached segments only). // added by inference */
  modelMs?: number;
  /** Characters of the uncached segments (with modelMs: chars/s for ETAs). // added by inference */
  chars?: number;
}

export interface InferenceApi {
  init(opts: InferenceInitOptions, onProgress?: (p: InferenceLoadProgress) => void): Promise<InferenceInfo>;
  info(): Promise<InferenceInfo | null>;
  /**
   * Detect PII in segments. Batches windows ACROSS segments for throughput. Calls onSegment as each segment
   * completes (in any order). Resolves when all are done. Rejects with AbortError-like error if cancelled.
   */
  detect(
    jobId: string,
    segments: DetectSegment[],
    opts: DetectOptions,
    onSegment: (r: SegmentResult) => void,
  ): Promise<DetectStats>;
  cancel(jobId: string): Promise<void>;
  /** Release the ONNX session (and GPU buffers). init() again to reload. */
  unload(): Promise<void>;
  cacheStats(): Promise<{ entries: number; approxBytes: number }>;
  clearCache(): Promise<void>;
}

// =================================================================================================================
// Document worker  (owner: src/workers/document.worker.ts + src/services/documents.ts)
// =================================================================================================================

/** Geometry with typed arrays (transferable). */
export type SerializedGeometry = Pick<PageGeometry, "charLine" | "charU" | "lines">;

export interface PdfPageInfo {
  index: number;
  /** [start, end) of this page in the document text. */
  start: number;
  end: number;
  /** CropBox in PDF user space and /Rotate — needed to map geometry onto pdf.js viewports. */
  box: Rect;
  rotate: number;
  needsOcr: boolean;
  imageCoverage: number;
  geom: SerializedGeometry;
}

export interface MetadataField {
  /** e.g. "pdf.Info.Author", "docx.core.creator", "docx.comment.author". */
  field: string;
  value: string;
}

export interface IngestOptions {
  maxPages: number;
  maxChars: number;
}

export interface IngestResult {
  format: DocFormat;
  /** Full document text that all Mention offsets refer to. PDF pages joined with "\f". */
  text: string;
  pageCount: number;
  /** Detection units over `text` (contiguous, non-overlapping, cover all text). */
  segments: Array<{ index: number; start: number; end: number }>;
  pdf?: { pages: PdfPageInfo[]; encrypted: boolean };
  docx?: { viewer: DocxViewerModel };
  /** Metadata values that may contain PII (shown in the UI, always scrubbed on export). */
  metadata: MetadataField[];
  /** 0-based page indices (as PdfPageInfo.index; also for ExportRequest.pdf.redactFullPages). */ // added by document-worker
  needsOcrPages: number[];
  warnings: string[];
  timings: { totalMs: number; [k: string]: number };
}

export type PdfExportStyle =
  | "box" // true redaction (PDFium, glyphs and picture pixels removed) + black box
  | "replacement" // true redaction + replacement text (label / pseudonym) drawn into the box
  | "raster"; // pages rendered to images with boxes burnt in (no text layer left at all)

export interface ExportReplacement {
  start: number;
  end: number;
  /** Text that replaces [start,end) (DOCX/TXT, and drawn in PDF "replacement" style). */
  replacement: string;
  label: PiiLabel;
}

export interface ExportRequest {
  format: DocFormat;
  bytes: ArrayBuffer;
  /** The same text ingest() produced (the worker is stateless between calls). */
  text: string;
  replacements: ExportReplacement[];
  pdf?: {
    style: PdfExportStyle;
    pages: Array<Pick<PdfPageInfo, "index" | "start" | "end" | "box" | "rotate" | "geom">>;
    redactFullPages: number[];
    /** Boxes from DocumentRecord.areaRedactions: everything under them is removed. // added for area redaction */
    areas?: Array<Pick<AreaRedaction, "page" | "rect">>;
    rasterDpi?: number;
  };
  docx?: { acceptRevisions: boolean; removeComments: boolean };
  scrubMetadata: boolean;
}

export interface ExportResult {
  bytes: Uint8Array;
  mime: string;
  /** Post-export self-check: replaced originals re-searched in the output text (should be 0). */
  verify: { checked: number; leaked: number; leakedSamples: string[] };
  warnings: string[];
  ms: number;
}

export interface DocumentApi {
  /**
   * `onProgress` (pages done / total; added by document-worker) must be a Comlink.proxy when called through
   * Comlink directly; getDocuments() wraps plain functions automatically. Errors carry `name` "LimitError" |
   * "IngestError" | "ExportError" | "Error" and a message that can be shown to the user.
   */
  ingest(
    bytes: ArrayBuffer,
    name: string,
    opts: IngestOptions,
    onProgress?: (done: number, total: number) => void,
  ): Promise<IngestResult>;
  exportDocument(req: ExportRequest, onProgress?: (done: number, total: number) => void): Promise<ExportResult>;
}

// =================================================================================================================
// Persistence (Dexie, DB name "pseudoano")  (owner: src/services/db.ts)
// Incognito sessions ("/?incognito", src/services/workspace.ts isIncognito()) use the same schema on an in-memory
// IndexedDB ("pseudoano-incognito", fake-indexeddb): nothing below is ever written to the browser's storage there,
// detection runs with useCache: false, and the session's single project comes from ensureIncognitoProject()
// (output mode "redact"). // added for incognito
// =================================================================================================================

export type DocStatus = "queued" | "extracting" | "detecting" | "resolving" | "ready" | "error" | "cancelled";

export interface DetectionSettings {
  /** Labels that are detected and shown. Default: all except DATE_TIME, FINANCIAL_AMOUNT, PERSON_ROLE_OR_TITLE. */
  enabledLabels: PiiLabel[];
  rules: boolean;
  suppressNonPersonal: boolean;
  /** After each document: copy entity surface forms to every doc of the project (research: +4 pts recall). */
  propagate: boolean;
  /** Polish inflection-aware propagation / search (research: +2.7 pts recall, PERSON_NAME 92% -> 98%). */
  inflectionAware: boolean;
  /** Flag (not auto-mask) health / criminal keyword hits for review. */
  flagSensitiveKeywords: boolean;
}

export interface ProjectSettings {
  detection: DetectionSettings;
  output: PseudoSettings;
  /** Language used for pseudonyms of entities whose origin can't be inferred. */
  pseudonymLocale: "pl" | "en" | "de";
}

export interface ProjectRecord {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  settings: ProjectSettings;
  /** Random 32-byte hex secret seeding deterministic pseudonyms. Part of the exported key file. */
  secret: string;
  /** Normalized surface forms the user declared "not PII" (never re-added by detection/propagation). */
  allowList: string[];
  /**
   * Bumped by every write of the collection's entity data (mentions, entities, resolver state) by the entity service.
   * A tab whose in-memory state was loaded at another value reloads it instead of writing it back over another tab's
   * changes. Missing = 0. // added for cleanup
   */
  entityGen?: number;
}

export interface DocumentRecord {
  id: string;
  projectId: string;
  name: string;
  format: DocFormat;
  size: number;
  sha256: string;
  addedAt: number;
  status: DocStatus;
  error?: string;
  pageCount?: number;
  chars?: number;
  progress?: { done: number; total: number };
  needsOcrPages?: number[];
  /**
   * Pages the user chose to black out entirely on export (e.g. scanned pages). In an incognito session whose output
   * mode is "redact", the pipeline sets it to needsOcrPages on the first ingest (scans are blacked out by default; the
   * viewer's switches turn it off). // incognito default added for incognito
   */
  redactFullPages?: number[];
  /**
   * Boxes the user drew on PDF pages, blacked out on export (services add / update / removeAreaRedactions). Page
   * coordinates, so they are kept when the document is reprocessed; deleted with the document. // added for area redaction
   */
  areaRedactions?: AreaRedaction[];
  metadata?: MetadataField[];
  warnings?: string[];
  stats?: {
    mentions: number;
    byLabel: Partial<Record<PiiLabel, number>>;
    detectMs?: number;
    extractMs?: number;
    /** Mentions with status "suggested" awaiting review. */ // added by services
    suggested?: number;
  };
  // Rows written by an earlier build may also carry `storedBytes` (per-document sizes, no longer written or read).
}

/** A rectangle on a PDF page that is blacked out on export: text, picture pixels and drawings under it are removed. */
export interface AreaRedaction {
  id: string;
  /** 0-based page index. */
  page: number;
  /** PDF user space (points), same space as PdfPageInfo.box: [x0, y0, x1, y1] with x0 < x1 and y0 < y1. */
  rect: Rect;
  createdAt: number;
}

/** Original file bytes (kept out of DocumentRecord so listing documents never loads blobs). */
export interface FileRecord {
  docId: string;
  blob: Blob;
}

/** Full text + layout data needed by viewer/export; loaded per document on demand. */
export interface DocContentRecord {
  docId: string;
  text: string;
  segments: IngestResult["segments"];
  docx?: { viewer: DocxViewerModel };
}

/** PDF page layout (geometry is ~12 bytes/char, so it lives in its own table, loaded per visible page). */
export interface PageRecord extends PdfPageInfo {
  docId: string;
}

export interface MentionRecord extends Mention {
  projectId: string;
  /** Resolver link explanation for the UI. */
  linkReason?: LinkReason;
  linkConfidence?: number;
  /** Review hint: low model score, ambiguous link, sensitive keyword... */
  review?: string;
  createdAt: number;
}

export interface EntityRecord extends Entity {
  index: number;
  mentionCount: number;
  docCount: number;
  needsReview?: boolean;
  reviewReasons?: string[];
  /**
   * Structured surrogate behind `pseudonym` (opaque; src/core/pseudo). Written atomically with the mentions so the
   * pseudonyms survive even if the resolver state is lost and rebuilt. // added by review-logic
   */
  surrogate?: unknown;
}

/** Serialized EntityResolver + PseudonymRegistry state, one row per project. */
export interface ResolverRecord {
  projectId: string;
  resolver: unknown;
  registry: unknown;
  updatedAt: number;
}

// =================================================================================================================
// Services API consumed by the UI  (owner: src/services/** ; exported from src/services/index.ts)
// =================================================================================================================

export interface JobProgress {
  docId: string;
  status: DocStatus;
  done: number;
  total: number;
  /** Live throughput and ETA (seconds) while detecting. */
  pagesPerSecond?: number;
  etaSeconds?: number;
}

export interface ModelState {
  status: "idle" | "loading" | "ready" | "error" | "unloaded";
  progress?: InferenceLoadProgress;
  info?: InferenceInfo;
  error?: string;
}

export type SearchMode = "literal" | "regex" | "inflected";

export interface SearchQuery {
  query: string;
  mode: SearchMode;
  caseSensitive: boolean;
  wholeWord: boolean;
  /** Limit to one document; undefined = whole project. */
  docId?: string;
  /** Hide hits fully covered by an existing (non-rejected) mention. Default true. */
  excludeMarked?: boolean;
}

export interface SearchHit {
  docId: string;
  start: number;
  end: number;
  text: string;
  /** ~40 chars of context on each side. */
  before: string;
  after: string;
  /** Existing mention ids overlapping the hit. */
  overlaps: string[];
}

export interface MarkRequest {
  docId: string;
  start: number;
  end: number;
  label: PiiLabel;
  /** Link to this entity; undefined = let the resolver decide (or create a new one). */
  entityId?: string;
  source?: Extract<MentionSource, "manual" | "search">;
}

export interface ExportOptions {
  docIds: string[];
  /**
   * Overrides project output settings for this export (e.g. quick "redact" export): the documents and the key file's
   * mappings (KeyFileData.mode records it).
   */
  mode?: OutputMode;
  pdfStyle: PdfExportStyle;
  docxAcceptRevisions: boolean;
  docxRemoveComments: boolean;
  includeText: boolean;
  /** Mapping file original -> pseudonym ("key"). Encrypted with the passphrase when given. */
  includeKey: false | { format: "csv" | "json"; passphrase?: string };
  includeReport: boolean;
  /**
   * Packaging. "zip" (default): always one .zip. "auto": exactly one document and no extras (no text copy, report or
   * key file) is returned as the bare exported file, e.g. "umowa.redacted.pdf"; anything else is zipped.
   * // added for incognito
   */
  bundle?: "zip" | "auto";
  /** Middle part of exported file names: "<basename>.<fileSuffix>.<ext>". Default "anon". // added for incognito */
  fileSuffix?: string;
}

export interface ExportSummary {
  /** "anonymized-<stamp>.zip", or "<basename>.<fileSuffix>.<ext>" for a bare single file (bundle "auto"). */
  fileName: string;
  /** The .zip, or the bare exported document (PDF / DOCX MIME type) for bundle "auto". */
  blob: Blob;
  documents: Array<{
    docId: string;
    name: string;
    ok: boolean;
    error?: string;
    leaked: number;
    warnings: string[];
    /** Replacements applied to this document (0 = nothing was found to replace). // added for incognito */
    replaced?: number;
    /** Area boxes blacked out in this document (PDF). // added for area redaction */
    areas?: number;
  }>;
  ms: number;
}

/** One group of cached model files (Cache Storage). // added for storage breakdown */
export interface ModelFileGroup {
  /** A variant's weights, or the tokenizer + config shared by all variants, or anything else in the model cache. */
  kind: ModelVariant | "tokenizer" | "other";
  bytes: number;
  files: Array<{ name: string; bytes: number }>;
  /** The variant the loaded model (or, when none is loaded, the current settings) uses. */
  current: boolean;
}

/**
 * What the origin's storage is made of, as far as the browser tells (services.storageBreakdown). Only what is known is
 * reported: there are no per-collection sizes. // added for storage breakdown
 */
export interface StorageBreakdown {
  /** navigator.storage.estimate(): everything this origin stores. */
  usage: number;
  quota: number;
  persisted: boolean;
  /**
   * Cached model files (Cache Storage), sized exactly from the cached responses. `released`: what the browser still
   * counts for Cache Storage although no cache exists any more (removed model files that an open tab still holds; the
   * browser frees them later). Chrome only; set only when it is at least 1 MB.
   */
  model: { bytes: number; groups: ModelFileGroup[]; released?: number };
  /**
   * Documents and results (every collection and the detection cache, all in IndexedDB). `reported`: the browser's own
   * IndexedDB figure (estimate().usageDetails, Chrome). Otherwise usage minus the model files (never negative).
   */
  documents: { bytes: number; reported: boolean };
  /** Rows in the detection cache; null when the cache is not used (incognito session) or unavailable. */
  detectionCache: { entries: number } | null;
}

/** Replacement preview for one document (viewer "preview" mode). */
export interface DocReplacement {
  mentionId: string;
  entityId?: string;
  start: number;
  end: number;
  replacement: string;
  mode: OutputMode | "keep";
}

export interface ServicesApi {
  // projects
  createProject(name: string): Promise<ProjectRecord>;
  renameProject(id: string, name: string): Promise<void>;
  deleteProject(id: string): Promise<void>;
  updateProjectSettings(id: string, patch: Partial<ProjectSettings>): Promise<void>;
  // documents & pipeline
  addFiles(
    projectId: string,
    files: File[],
  ): Promise<{ accepted: string[]; rejected: Array<{ name: string; reason: string }> }>;
  removeDocument(docId: string): Promise<void>;
  reprocessDocument(docId: string): Promise<void>;
  cancelDocument(docId: string): Promise<void>;
  setRedactFullPages(docId: string, pages: number[]): Promise<void>;
  /**
   * Area boxes (added for area redaction). The rect is normalized and clamped to the page box; a box smaller than
   * MIN_AREA_SIZE (src/core/pdf/areas.ts) on either side, or on a page that does not exist, is refused with an error.
   */
  addAreaRedaction(docId: string, area: Pick<AreaRedaction, "page" | "rect">): Promise<AreaRedaction>;
  updateAreaRedaction(docId: string, id: string, rect: Rect): Promise<void>;
  /** Unknown ids are ignored. */
  removeAreaRedactions(docId: string, ids: string[]): Promise<void>;
  getFileBytes(docId: string): Promise<ArrayBuffer>;
  getContent(docId: string): Promise<DocContentRecord | undefined>;
  getPages(docId: string, from: number, to: number): Promise<PageRecord[]>;
  // model
  loadModel(opts?: InferenceInitOptions): Promise<InferenceInfo>;
  unloadModel(): Promise<void>;
  // review
  markText(req: MarkRequest): Promise<MentionRecord>;
  /** Mark many hits at once (search results / "find more"); returns created mention ids. */
  markMany(reqs: MarkRequest[]): Promise<string[]>;
  setMentionStatus(mentionId: string, status: "accepted" | "rejected"): Promise<void>;
  setMentionLabel(mentionId: string, label: PiiLabel): Promise<void>;
  /** Reject a surface form everywhere in the project and add it to the allow-list. */
  rejectEverywhere(mentionId: string): Promise<number>;
  assignMention(mentionId: string, entityId: string): Promise<void>;
  splitMention(mentionId: string): Promise<string>;
  mergeEntities(targetId: string, sourceIds: string[]): Promise<void>;
  setEntityIgnored(entityId: string, ignored: boolean): Promise<void>;
  setPseudonym(entityId: string, pseudonym: string | null): Promise<void>;
  // search / find more
  search(projectId: string, q: SearchQuery, limit?: number): Promise<SearchHit[]>;
  findMore(entityId: string): Promise<SearchHit[]>;
  // output
  previewReplacements(docId: string): Promise<DocReplacement[]>;
  exportDocuments(
    projectId: string,
    opts: ExportOptions,
    onProgress?: (done: number, total: number) => void,
  ): Promise<ExportSummary>;
  restoreAgentReply(projectId: string, text: string, mode?: RestoreReplyMode): Promise<RestoreReplyResult>;
  restoreReplyWithKey(file: File, reply: string, passphrase?: string): Promise<RestoreReplyResult>;
  exportKey(projectId: string, passphrase?: string): Promise<Blob>;
  importKey(projectId: string, file: File, passphrase?: string): Promise<{ entities: number }>;
  // storage
  storageEstimate(): Promise<{ usage: number; quota: number; persisted: boolean }>;
  requestPersistence(): Promise<boolean>;
  clearInferenceCache(): Promise<void>;
  storageBreakdown(): Promise<StorageBreakdown>; // added for storage breakdown
  /**
   * Unloads the model and deletes its cached files; they download again the next time detection runs. Rejects while
   * the model is loading or a document is processing, and in an incognito session.
   */
  removeModelFiles(): Promise<void>; // added for storage breakdown
}

// React hooks (src/services/hooks.ts), all reactive via dexie liveQuery / zustand:
//   useProjects(): ProjectRecord[] | undefined
//   useProject(id?): ProjectRecord | undefined
//   useDocuments(projectId?): DocumentRecord[] | undefined
//   useDocument(docId?): DocumentRecord | undefined
//   useMentions(docId?): MentionRecord[] | undefined           (all statuses; UI filters)
//   useProjectMentions(projectId?, entityId?): MentionRecord[] | undefined
//   useEntities(projectId?): EntityRecord[] | undefined
//   useEntity(entityId?): EntityRecord | undefined
//   useJobs(): Record<string, JobProgress>
//   useModelState(): ModelState
//   useReplacements(docId?): DocReplacement[] | undefined     (recomputed when mentions/entities/settings change)
//   useStorageBreakdown(): { value?: StorageBreakdown; error?: unknown; refresh() }   // added for storage breakdown
//   useDocumentCounts(): Record<projectId, number> | undefined  (documents per collection; reads index keys only)
