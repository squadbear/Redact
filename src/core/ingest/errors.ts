// Errors thrown by ingest / export. Messages are shown to the user as-is, so they must be readable sentences.
// Comlink only carries `name` and `message` of an Error across the worker boundary: callers distinguish the kinds by
// `error.name` ("LimitError", "IngestError", "ExportError"), never by `instanceof`.
import { DocxError } from "../docx/extract";

/** A document exceeds a configured limit (pages, characters, bytes). Thrown before the expensive work starts. */
export class LimitError extends Error {
  override name = "LimitError";
}

/** The input cannot be read (unsupported format, password protection, damaged file). */
export class IngestError extends Error {
  override name = "IngestError";
}

/** The output could not be produced (inconsistent request, engine failure). */
export class ExportError extends Error {
  override name = "ExportError";
}

const OURS = new Set(["LimitError", "IngestError", "ExportError"]);

/**
 * Turns any thrown value into an Error whose message can be shown in the UI. Our own errors pass through unchanged
 * (so wrapping twice is harmless); engine errors (PDFium, zip, XML, bugs) become `kind` errors prefixed with `context`
 * ("Could not read contract.pdf: ...") and trimmed to one line; out-of-memory failures become LimitError.
 */
export function readableError(e: unknown, context: string, kind: "IngestError" | "ExportError" = "IngestError"): Error {
  if (e instanceof Error && OURS.has(e.name)) return e;
  const raw = e instanceof Error ? e.message : String(e);
  if (/out of memory|memory access out of bounds|Cannot enlarge memory|Array buffer allocation failed/i.test(raw)) {
    return new LimitError(
      `${context}: not enough memory to process this document. Close other tabs or split the file.`,
    );
  }
  const msg = raw
    .replace(/^(Error|RuntimeError|TypeError):\s*/, "")
    .split("\n")[0]
    .slice(0, 300);
  const text = msg ? `${context}: ${msg}` : context;
  if (e instanceof DocxError) return new IngestError(text);
  return kind === "ExportError" ? new ExportError(text) : new IngestError(text);
}
