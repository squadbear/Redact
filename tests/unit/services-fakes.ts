// Fakes for the modules the services core depends on (document worker client, inference worker client, entities).
// Test files mock them with:
//   vi.mock("@/services/documents", async () => (await import("./services-fakes")).documentsModule);
//   vi.mock("@/services/inference", async () => (await import("./services-fakes")).inferenceModule);
//   vi.mock("@/services/entities", async () => (await import("./services-fakes")).entitiesModule);
// Fake "PDF"/"DOCX" files are UTF-8 text after a magic line; PDF pages are separated with "\f".

import type { DocFormat, OutputMode, PiiLabel } from "@/core/types";
import { APPLIED_STATUSES } from "@/core/types";
import type {
  DetectedSpan,
  DetectOptions,
  DetectSegment,
  DetectStats,
  DocReplacement,
  ExportRequest,
  ExportResult,
  InferenceInfo,
  IngestOptions,
  IngestResult,
  MentionRecord,
  PdfPageInfo,
  SegmentResult,
} from "@/services/contracts";
import { db } from "@/services/db";

export const DICT: ReadonlyArray<readonly [string, PiiLabel]> = [
  ["Jan Kowalski", "PERSON_NAME"],
  ["Krakowie", "LOCATION"],
  ["2024-01-15", "DATE_TIME"],
  ["jan@example.com", "EMAIL_ADDRESS"],
];

// Text files have no magic bytes: the fake reads anything without one as text, like the real sniffer does by extension.
const MAGIC: Record<DocFormat, string> = { pdf: "%PDF-1.7\n", docx: "PK\u0003\u0004\n", txt: "" };
const MIME: Record<DocFormat, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
};
const TEXT_NAME = /\.(txt|text|md|markdown)$/i;

export function makeFile(
  name: string,
  body: string,
  format: DocFormat = name.endsWith(".docx") ? "docx" : TEXT_NAME.test(name) ? "txt" : "pdf",
): File {
  return new File([MAGIC[format] + body], name, { type: MIME[format] });
}

class Gate {
  promise: Promise<void>;
  open!: () => void;
  constructor() {
    this.promise = new Promise((r) => {
      this.open = r;
    });
  }
}

export interface FakeState {
  ingestCalls: string[];
  detectCalls: Array<{ jobId: string; segments: DetectSegment[]; opts: DetectOptions }>;
  cancelCalls: string[];
  exportRequests: ExportRequest[];
  removedDocs: string[];
  propagateCalls: string[];
  ensureModelCalls: number;
  terminated: number;
  /** When set, detect() waits on it before the first segment (cancel tests). */
  detectGate?: Gate;
  /** Resolves when detect() reached the gate. */
  detectStarted?: Gate;
  /** When set, ingest() waits on it before returning (extraction in progress; storage fixer tests). */
  ingestGate?: Gate;
  ingestStarted?: Gate;
  cancelled: Set<string>;
  exportFail: Set<string>;
  propagateAdded: number;
  droppedProjects: string[];
  /** removeDocumentFromProject calls with { forget: true } (document deleted). */
  forgotDocs: string[];
  modelState: { status: "idle" | "loading" | "ready" | "error" | "unloaded"; info?: InferenceInfo };
  unloads: number;
  terminatedInference: number;
}

const INFO: InferenceInfo = { backend: "webgpu", variant: "fp16", threads: 1, batchSize: 8, labels: [], loadMs: 1 };

function freshState(): FakeState {
  return {
    ingestCalls: [],
    detectCalls: [],
    cancelCalls: [],
    exportRequests: [],
    removedDocs: [],
    propagateCalls: [],
    ensureModelCalls: 0,
    terminated: 0,
    cancelled: new Set(),
    exportFail: new Set(),
    propagateAdded: 0,
    droppedProjects: [],
    forgotDocs: [],
    modelState: { status: "ready", info: INFO },
    unloads: 0,
    terminatedInference: 0,
  };
}

export const fx: FakeState = freshState();

export function resetFakes(): void {
  fx.detectGate?.open();
  fx.ingestGate?.open();
  Object.assign(fx, freshState(), {
    detectGate: undefined,
    detectStarted: undefined,
    ingestGate: undefined,
    ingestStarted: undefined,
  });
}

/** Pause extraction until the returned gate opens; `started` resolves once ingest() is waiting. */
export function holdIngest(): { release: () => void; started: Promise<void> } {
  const gate = new Gate();
  fx.ingestGate = gate;
  fx.ingestStarted = new Gate();
  return { release: () => gate.open(), started: fx.ingestStarted.promise };
}

/** Pause detection until the returned gate opens; `started` resolves once detect() is waiting. */
export function holdDetection(): { release: () => void; started: Promise<void> } {
  fx.detectGate = new Gate();
  fx.detectStarted = new Gate();
  return { release: () => fx.detectGate?.open(), started: fx.detectStarted.promise };
}

// ------------------------------------------------------------------------------------------------ document worker

function decode(bytes: ArrayBuffer): { format: DocFormat; body: string } {
  const raw = new TextDecoder().decode(bytes);
  if (raw.startsWith(MAGIC.pdf)) return { format: "pdf", body: raw.slice(MAGIC.pdf.length) };
  if (raw.startsWith(MAGIC.docx)) return { format: "docx", body: raw.slice(MAGIC.docx.length) };
  return { format: "txt", body: raw };
}

export async function fakeIngest(bytes: ArrayBuffer, name: string, opts: IngestOptions): Promise<IngestResult> {
  if (fx.ingestGate) {
    const gate = fx.ingestGate;
    fx.ingestGate = undefined; // one held extraction
    fx.ingestStarted?.open();
    await gate.promise;
  }
  return ingestNow(bytes, name, opts);
}

function ingestNow(bytes: ArrayBuffer, name: string, _opts: IngestOptions): Promise<IngestResult> {
  fx.ingestCalls.push(name);
  const { format, body } = decode(bytes);
  if (body.includes("#BROKEN#")) return Promise.reject(new Error("The file is damaged and can't be read."));
  const text = body;
  const segments: IngestResult["segments"] = [];
  const pages: PdfPageInfo[] = [];
  const parts = format === "pdf" ? text.split("\f") : text.split("\n");
  // A PDF page containing "#SCAN#" stands for a scanned page (no text layer).
  const needsOcrPages = format === "pdf" ? parts.flatMap((p, i) => (p.includes("#SCAN#") ? [i] : [])) : [];
  let pos = 0;
  parts.forEach((p, index) => {
    segments.push({ index, start: pos, end: pos + p.length });
    if (format === "pdf") {
      pages.push({
        index,
        start: pos,
        end: pos + p.length,
        box: [0, 0, 595, 842],
        rotate: 0,
        needsOcr: needsOcrPages.includes(index),
        imageCoverage: 0,
        geom: { charLine: new Int32Array(p.length), charU: new Float32Array(2 * p.length), lines: new Float32Array(6) },
      });
    }
    pos += p.length + 1;
  });
  return Promise.resolve({
    format,
    text,
    pageCount: parts.length,
    segments,
    ...(format === "pdf" ? { pdf: { pages, encrypted: false } } : {}),
    ...(format === "docx" ? { docx: { viewer: { paragraphs: [] } as never } } : {}),
    metadata: [{ field: "pdf.Info.Author", value: "Jan Kowalski" }],
    needsOcrPages,
    warnings: [],
    timings: { totalMs: 3 },
  });
}

export function fakeExport(req: ExportRequest): Promise<ExportResult> {
  fx.exportRequests.push(req);
  const { body } = decode(req.bytes);
  if ([...fx.exportFail].some((s) => body.includes(s))) return Promise.reject(new Error("Export engine failed"));
  let out = "",
    pos = 0;
  for (const r of req.replacements) {
    out += req.text.slice(pos, r.start) + r.replacement;
    pos = r.end;
  }
  out += req.text.slice(pos);
  const bytes = new TextEncoder().encode(`EXPORTED ${req.format}\n${out}`);
  return Promise.resolve({
    bytes,
    mime: "application/octet-stream",
    verify: { checked: req.replacements.length, leaked: 0, leakedSamples: [] },
    warnings: [],
    ms: 1,
  });
}

export const docApi = { ingest: fakeIngest, exportDocument: fakeExport };

const formatOf = (file: File): DocFormat | null =>
  file.name.endsWith(".pdf") ? "pdf" : file.name.endsWith(".docx") ? "docx" : TEXT_NAME.test(file.name) ? "txt" : null;

export const documentsModule = {
  getDocuments: () => docApi,
  detectFormat: (file: File): Promise<DocFormat | null> => Promise.resolve(formatOf(file)),
  /** Mirrors the real checkFile contract: a format, or a readable reason. */
  checkFile(file: File): Promise<{ format: DocFormat } | { format: null; reason: string }> {
    const format = formatOf(file);
    if (!format)
      return Promise.resolve({
        format: null,
        reason: "Unsupported file type. Supported: PDF, DOCX, plain text (.txt) and Markdown (.md).",
      });
    if (file.size > (format === "pdf" ? 200 : 100) * 1024 * 1024)
      return Promise.resolve({ format: null, reason: `The file is too large (limit for ${format.toUpperCase()}).` });
    return Promise.resolve({ format });
  },
  exportDocumentTransfer: (req: ExportRequest) => fakeExport(req),
  terminateDocuments: () => {
    fx.terminated++;
  },
};

// ------------------------------------------------------------------------------------------------ inference worker

function abortError(): Error {
  const e = new Error("Detection cancelled");
  e.name = "AbortError";
  return e;
}

function findSpans(text: string): DetectedSpan[] {
  const out: DetectedSpan[] = [];
  for (const [needle, label] of DICT) {
    for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) {
      out.push({ start: i, end: i + needle.length, label, text: needle, score: 0.99, source: "model" });
    }
  }
  return out;
}

export const inferenceApi = {
  init: () => Promise.resolve(INFO),
  info: () => Promise.resolve(INFO),
  async detect(
    jobId: string,
    segments: DetectSegment[],
    opts: DetectOptions,
    onSegment: (r: SegmentResult) => void,
  ): Promise<DetectStats> {
    fx.detectCalls.push({ jobId, segments, opts });
    if (fx.detectGate) {
      fx.detectStarted?.open();
      await fx.detectGate.promise;
    }
    let positions = 0;
    for (const s of segments) {
      if (fx.cancelled.has(jobId)) throw abortError();
      await Promise.resolve();
      positions += s.text.length;
      onSegment({ id: s.id, spans: findSpans(s.text), cached: false, positions: s.text.length, ms: 1 });
    }
    return { segments: segments.length, cachedSegments: 0, positions, ms: 5, positionsPerSecond: positions * 200 };
  },
  cancel(jobId: string): Promise<void> {
    fx.cancelCalls.push(jobId);
    fx.cancelled.add(jobId);
    fx.detectGate?.open();
    return Promise.resolve();
  },
  unload: () => Promise.resolve(),
  cacheStats: () => Promise.resolve({ entries: 0, approxBytes: 0 }),
  clearCache: () => Promise.resolve(),
};

export const inferenceModule = {
  CHARS_PER_PAGE: 2700,
  getThroughput: () => ({ charsPerSecond: 10_800, pagesPerSecond: 4, positionsPerSecond: 5_200, measured: false }),
  getInference: () => inferenceApi,
  ensureModel: () => {
    fx.ensureModelCalls++;
    return Promise.resolve(INFO);
  },
  useModelState: () => ({ status: "ready", info: INFO }),
  setIdleUnload: () => undefined,
  // storage breakdown / model file removal (src/services/storage.ts)
  getModelState: () => fx.modelState,
  getModelDefaults: () => ({}),
  lastLoadedModel: () => INFO,
  unloadModel: () => {
    fx.unloads++;
    return Promise.resolve();
  },
  terminateInference: () => {
    fx.terminatedInference++;
  },
};

// ------------------------------------------------------------------------------------------------ entities

export interface FakeKeyData {
  secret: string;
  entities: Array<{ id: string; pseudonym: string }>;
  mappings: Array<{ original: string; replacement: string; label: PiiLabel; entityId: string; documents: number }>;
}

async function ensureEntity(projectId: string, label: PiiLabel, text: string, docId: string): Promise<string> {
  const id = `${projectId}:${label}:${text}`;
  const e = await db.entities.get(id);
  if (e) {
    await db.entities.update(id, { mentionCount: e.mentionCount + 1 });
    return id;
  }
  const index = (await db.entities.where("[projectId+label]").equals([projectId, label]).count()) + 1;
  await db.entities.put({
    id,
    projectId,
    label,
    canonical: text,
    variants: [text.toLowerCase()],
    pseudonym: `Pseudo-${label}-${index}`,
    index,
    mentionCount: 1,
    docCount: 1,
  });
  void docId;
  return id;
}

export const entitiesModule = {
  async ingestDetections(
    projectId: string,
    docId: string,
    text: string,
    spans: DetectedSpan[],
  ): Promise<{ mentions: number }> {
    const rows: MentionRecord[] = [];
    for (const s of spans) {
      if (text.slice(s.start, s.end) !== s.text) throw new Error("span offsets don't match the document text");
      rows.push({
        id: crypto.randomUUID(),
        projectId,
        docId,
        start: s.start,
        end: s.end,
        label: s.label,
        text: s.text,
        score: s.score,
        source: s.source,
        status: "auto",
        entityId: await ensureEntity(projectId, s.label, s.text, docId),
        createdAt: Date.now(),
      });
    }
    await db.mentions.bulkAdd(rows);
    return { mentions: rows.length };
  },
  propagateAfterDocument(_projectId: string, docId: string): Promise<{ added: number }> {
    fx.propagateCalls.push(docId);
    return Promise.resolve({ added: fx.propagateAdded });
  },
  async removeDocumentFromProject(_projectId: string, docId: string, opts?: { forget?: boolean }): Promise<void> {
    fx.removedDocs.push(docId);
    if (opts?.forget) fx.forgotDocs.push(docId);
    await db.mentions.where("docId").equals(docId).delete();
  },
  async computeReplacements(docId: string, modeOverride?: OutputMode): Promise<DocReplacement[]> {
    const ms = await db.mentions.where("[docId+start]").between([docId, -Infinity], [docId, Infinity]).toArray();
    return ms
      .filter((m) => APPLIED_STATUSES.has(m.status))
      .map((m) => ({
        mentionId: m.id,
        entityId: m.entityId,
        start: m.start,
        end: m.end,
        replacement: modeOverride === "redact" ? "█".repeat(m.end - m.start) : `[${m.label}]`,
        mode: m.label === "DATE_TIME" ? "keep" : (modeOverride ?? "label"),
      }));
  },
  // This fake exports shared labels, which have no unique reverse mapping.
  async restoreAgentReply(_projectId: string, text: string) {
    return { text, restored: 0, ambiguous: 0, unmapped: 0 };
  },
  async exportKeyData(projectId: string): Promise<FakeKeyData> {
    const p = await db.projects.get(projectId);
    const es = await db.entities.where("projectId").equals(projectId).toArray();
    const ms = await db.mentions.where("projectId").equals(projectId).toArray();
    const seen = new Map<string, FakeKeyData["mappings"][number]>();
    for (const m of ms) {
      if (!m.entityId || !APPLIED_STATUSES.has(m.status)) continue;
      const k = `${m.entityId}|${m.text}`;
      const cur = seen.get(k);
      if (cur) cur.documents++;
      else
        seen.set(k, {
          original: m.text,
          replacement: `[${m.label}]`,
          label: m.label,
          entityId: m.entityId,
          documents: 1,
        });
    }
    return {
      secret: p?.secret ?? "",
      entities: es.map((e) => ({ id: e.id, pseudonym: e.pseudonym })),
      mappings: [...seen.values()],
    };
  },
  dropProjectEntityState: (projectId: string): Promise<void> => {
    fx.droppedProjects.push(projectId);
    return Promise.resolve();
  },
  flushEntityState: (): Promise<void> => Promise.resolve(),
  importKeyData(_projectId: string, data: FakeKeyData): Promise<{ entities: number }> {
    if (!Array.isArray(data.entities)) return Promise.reject(new Error("bad key data"));
    return Promise.resolve({ entities: data.entities.length });
  },
  async markText(req: { docId: string; start: number; end: number; label: PiiLabel }): Promise<MentionRecord> {
    const doc = await db.documents.get(req.docId);
    const text = (await db.contents.get(req.docId))?.text.slice(req.start, req.end) ?? "";
    const m: MentionRecord = {
      id: crypto.randomUUID(),
      projectId: doc?.projectId ?? "",
      docId: req.docId,
      start: req.start,
      end: req.end,
      label: req.label,
      text,
      source: "manual",
      status: "accepted",
      createdAt: Date.now(),
    };
    await db.mentions.add(m);
    return m;
  },
  markMany: () => Promise.resolve([]),
  setMentionStatus: () => Promise.resolve(),
  setMentionLabel: () => Promise.resolve(),
  rejectEverywhere: () => Promise.resolve(0),
  assignMention: () => Promise.resolve(),
  splitMention: () => Promise.resolve(""),
  mergeEntities: () => Promise.resolve(),
  setEntityIgnored: () => Promise.resolve(),
  setPseudonym: () => Promise.resolve(),
  search: () => Promise.resolve([]),
  findMore: () => Promise.resolve([]),
};

/** Clears every table of the app database. */
export async function clearDb(): Promise<void> {
  await Promise.all(db.tables.map((t) => t.clear()));
}
