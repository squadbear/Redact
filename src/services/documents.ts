// Client of the document worker (src/workers/document.worker.ts): lazy creation, idle shutdown to give the WASM heap
// back (a WebAssembly memory never shrinks), crash recovery, file-type checks before anything is queued.
//
//   const docs = getDocuments();                                   // stable handle, safe to keep
//   const res = await docs.ingest(Comlink.transfer(buf, [buf]), file.name, defaultIngestOptions(), (d, t) => ...);
//   await ingestFile(file, file.name);                             // same, reads + transfers the bytes
//   terminateDocuments();                                          // release memory now (e.g. after a batch)
import * as Comlink from "comlink";
import { LIMITS } from "../config/limits";
import { type FormatCheck, sniffFormat, zipEntryNames } from "../core/ingest/format";
import type { RequestProjectionOptions } from "../core/ingest/request-text";
import type { DocFormat } from "../core/types";
import type { DocumentApi, ExportRequest, ExportResult, IngestOptions, IngestResult } from "./contracts";

type Progress = (done: number, total: number) => void;

/** Idle time after which the worker (and its PDFium heap) is terminated. */
export const DOCUMENT_WORKER_IDLE_MS = 60_000;

interface Live {
  worker: Worker;
  remote: Comlink.Remote<DocumentApi>;
  pending: Set<(e: Error) => void>;
}

let live: Live | null = null;
let inFlight = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function start(): Live {
  if (live) return live;
  const worker = new Worker(new URL("../workers/document.worker.ts", import.meta.url), {
    type: "module",
    name: "pseudoano-documents",
  });
  const l: Live = { worker, remote: Comlink.wrap<DocumentApi>(worker), pending: new Set() };
  const fail = (msg: string) => {
    if (live !== l) return;
    live = null;
    for (const reject of l.pending) reject(new Error(msg));
    l.pending.clear();
    worker.terminate();
  };
  worker.addEventListener("error", (e) =>
    fail(
      `The document worker crashed${e.message ? ` (${e.message})` : ""}. The document may be too large or damaged; try again or split it.`,
    ),
  );
  worker.addEventListener("messageerror", () => fail("The document worker sent an unreadable message."));
  live = l;
  return l;
}

/** Runs `fn` on the live worker; rejects (instead of hanging) if the worker crashes or is terminated meanwhile. */
function call<T>(fn: (r: Comlink.Remote<DocumentApi>) => Promise<T>): Promise<T> {
  const l = start();
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  inFlight++;
  let rejectOnStop: (e: Error) => void = () => undefined;
  const stopped = new Promise<never>((_, reject) => {
    rejectOnStop = reject;
  });
  l.pending.add(rejectOnStop);
  return Promise.race([fn(l.remote), stopped]).finally(() => {
    l.pending.delete(rejectOnStop);
    if (--inFlight === 0 && DOCUMENT_WORKER_IDLE_MS > 0)
      idleTimer = setTimeout(terminateDocuments, DOCUMENT_WORKER_IDLE_MS);
  });
}

const asProxy = (cb?: Progress) => (cb ? Comlink.proxy(cb) : undefined);

const handle = {
  projectRequestText: (bytes: ArrayBuffer, format: DocFormat, opts: IngestOptions, review: RequestProjectionOptions) =>
    call((r) => r.projectRequestText(bytes, format, opts, review)),
  ingest: (bytes: ArrayBuffer, name: string, opts: IngestOptions, onProgress?: Progress) =>
    call((r) => r.ingest(bytes, name, opts, asProxy(onProgress))),
  exportDocument: (req: ExportRequest, onProgress?: Progress) =>
    call((r) => r.exportDocument(req, asProxy(onProgress))),
  [Comlink.releaseProxy]: () => terminateDocuments(),
  [Comlink.createEndpoint]: () => start().remote[Comlink.createEndpoint](),
};

/**
 * The document worker API. The handle is stable (it survives idle shutdowns and crashes: the next call starts a fresh
 * worker); plain-function progress callbacks are proxied automatically.
 */
export function getDocuments(): Comlink.Remote<DocumentApi> {
  return handle as unknown as Comlink.Remote<DocumentApi>;
}

/** Terminates the worker now, releasing PDFium's WASM heap. In-flight calls reject. */
export function terminateDocuments(): void {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  const l = live;
  if (!l) return;
  live = null;
  for (const reject of l.pending) reject(new Error("The document worker was stopped."));
  l.pending.clear();
  l.remote[Comlink.releaseProxy]();
  l.worker.terminate();
}

export function defaultIngestOptions(): IngestOptions {
  return { maxPages: LIMITS.maxPagesPerDocument, maxChars: LIMITS.maxCharsPerDocument };
}

/** Reads a file, transfers its bytes to the worker and ingests it. */
export async function ingestFile(
  file: Blob,
  name: string,
  opts: IngestOptions = defaultIngestOptions(),
  onProgress?: Progress,
): Promise<IngestResult> {
  const buf = await file.arrayBuffer();
  return getDocuments().ingest(Comlink.transfer(buf, [buf]), name, opts, onProgress);
}

/**
 * Exports with zero-copy transfer of `req.bytes` and the page geometry arrays. They are DETACHED afterwards: pass data
 * loaded for this export only (e.g. fresh PageRecords from IndexedDB), not arrays the viewer still uses.
 */
export function exportDocumentTransfer(req: ExportRequest, onProgress?: Progress): Promise<ExportResult> {
  const buffers = new Set<ArrayBuffer>([req.bytes]);
  for (const p of req.pdf?.pages ?? []) {
    for (const a of [p.geom.charLine, p.geom.charU, p.geom.lines]) {
      if (a.buffer instanceof ArrayBuffer && a.byteLength === a.buffer.byteLength) buffers.add(a.buffer);
    }
  }
  return getDocuments().exportDocument(Comlink.transfer(req, [...buffers]), onProgress);
}

const MAX_BYTES: Record<DocFormat, number> = {
  pdf: LIMITS.maxPdfBytes,
  docx: LIMITS.maxDocxBytes,
  txt: LIMITS.maxDocxBytes,
};
const mb = (n: number) => `${Math.round(n / 1048576)} MB`;

/**
 * Format + size check from the first 4 KiB and (for ZIPs) the central directory at the end of the file, without
 * reading the whole file. Returns a readable reason for files that cannot be processed.
 */
export async function checkFile(file: Blob & { name: string }): Promise<FormatCheck> {
  if (file.size === 0) return { format: null, reason: "The file is empty." };
  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  let names: string[] | null = null;
  if (head[0] === 0x50 && head[1] === 0x4b) {
    const tailLen = Math.min(file.size, 1024 * 1024);
    names = zipEntryNames(new Uint8Array(await file.slice(file.size - tailLen).arrayBuffer()), file.size - tailLen);
  }
  const res = sniffFormat(head, file.name, names);
  if (res.format && file.size > MAX_BYTES[res.format]) {
    return {
      format: null,
      reason: `The file is too large (${mb(file.size)}; the limit for ${res.format.toUpperCase()} is ${mb(MAX_BYTES[res.format])}).`,
    };
  }
  return res;
}

/** Document format by magic bytes (+ extension), or null when unsupported (see checkFile for the reason). */
export async function detectFormat(file: Blob & { name: string }): Promise<DocFormat | null> {
  return (await checkFile(file)).format;
}
