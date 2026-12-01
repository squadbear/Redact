/// <reference lib="webworker" />
// Document worker: PDF (PDFium, WebAssembly) / DOCX / TXT ingest and export, exposed with Comlink as DocumentApi.
// Stateless between calls and strictly one document at a time (calls are queued), so the WASM heap holds at most one
// document. PDFium and its font are loaded on the first PDF (src/core/pdf/pdfium/browser.ts); typed arrays of the
// results are transferred, not copied.
import * as Comlink from "comlink";
import { type ExportEnv, exportDocument, ingestDocument, type JpegEncoder, readableError } from "../core/ingest";
import { projectRequestText } from "../core/ingest/request-text";
import { loadPdfium } from "../core/pdf/pdfium/browser";
import type { DocumentApi, ExportRequest, ExportResult, IngestOptions, IngestResult } from "../services/contracts";

type Progress = (done: number, total: number) => void;

let queue: Promise<unknown> = Promise.resolve();
/** Runs jobs strictly one after another (one document in memory at a time). */
function serial<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => undefined);
  return run;
}

/** Forwards progress to the (Comlink-proxied) callback at most every 100 ms, always the final value. */
function throttled(cb: Progress | undefined): Progress | undefined {
  if (!cb) return undefined;
  let last = 0;
  return (done, total) => {
    const t = performance.now();
    if (done < total && t - last < 100) return;
    last = t;
    Promise.resolve(cb(done, total)).catch(() => undefined); // the page may have released the proxy
  };
}

function ingestTransferables(r: IngestResult): Transferable[] {
  const buffers = new Set<ArrayBuffer>();
  for (const p of r.pdf?.pages ?? []) {
    for (const a of [p.geom.charLine, p.geom.charU, p.geom.lines]) {
      if (a.buffer instanceof ArrayBuffer && a.byteLength === a.buffer.byteLength) buffers.add(a.buffer);
    }
  }
  return [...buffers];
}

/** The exact bytes in their own ArrayBuffer (so transferring them does not ship a larger backing buffer). */
function ownBuffer(b: Uint8Array): Uint8Array<ArrayBuffer> {
  return b.byteOffset === 0 && b.buffer instanceof ArrayBuffer && b.byteLength === b.buffer.byteLength
    ? (b as Uint8Array<ArrayBuffer>)
    : b.slice();
}

/** Native JPEG encoding via OffscreenCanvas (RGBA in, alpha ignored): much faster than a WASM encoder. */
const canvasJpeg: JpegEncoder = async (rgba, width, height, quality) => {
  const canvas = new OffscreenCanvas(width, height);
  try {
    canvas.getContext("2d")!.putImageData(new ImageData(rgba, width, height), 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: quality / 100 });
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    canvas.width = canvas.height = 0;
  }
};

const env: ExportEnv = typeof OffscreenCanvas === "function" ? { encodeJpeg: canvasJpeg } : {};

const api: DocumentApi = {
  projectRequestText(bytes, format, opts, review) {
    return serial(() => projectRequestText(new Uint8Array(bytes), format, opts, loadPdfium, review));
  },
  ingest(bytes: ArrayBuffer, name: string, opts: IngestOptions, onProgress?: Progress): Promise<IngestResult> {
    return serial(async () => {
      try {
        const r = await ingestDocument(loadPdfium, new Uint8Array(bytes), name, opts, throttled(onProgress));
        return Comlink.transfer(r, ingestTransferables(r));
      } catch (e) {
        throw readableError(e, `Could not read “${name}”`);
      }
    });
  },
  exportDocument(req: ExportRequest, onProgress?: Progress): Promise<ExportResult> {
    return serial(async () => {
      try {
        const r = await exportDocument(loadPdfium, req, throttled(onProgress), env);
        const bytes = ownBuffer(r.bytes);
        return Comlink.transfer({ ...r, bytes }, [bytes.buffer]);
      } catch (e) {
        throw readableError(e, "Export failed", "ExportError");
      }
    });
  },
};

Comlink.expose(api);
