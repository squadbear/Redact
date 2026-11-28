// Plain-text ingest (.txt, and Markdown .md as plain text): decoding (BOM, UTF-8, Windows-1250 fallback for legacy
// Polish files) and line-ending normalization. The normalized text is what all offsets refer to; TXT export writes it
// back with replacements, so Markdown syntax around the replaced text is kept as it was.
import type { IngestOptions, IngestResult } from "../../services/contracts";
import { LimitError } from "./errors";
import { chunkText, DEFAULT_SEGMENT_CHARS } from "./segments";

/** Average characters per printed page, used for a page estimate of plain text. */
const CHARS_PER_PAGE = 2600;

export function decodeText(bytes: Uint8Array): { text: string; encoding: string } {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    return { text: new TextDecoder("utf-8").decode(bytes.subarray(3)), encoding: "utf-8" };
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "utf-16le" };
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return { text: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "utf-16be" };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" };
  } catch {
    try {
      return { text: new TextDecoder("windows-1250").decode(bytes), encoding: "windows-1250" };
    } catch {
      return { text: new TextDecoder("utf-8").decode(bytes), encoding: "utf-8 (lossy)" };
    }
  }
}

export function ingestText(bytes: Uint8Array, opts: IngestOptions): IngestResult {
  const t0 = performance.now();
  const { text: raw, encoding } = decodeText(bytes);
  const text = raw.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000E-\u001F]/g, " ");
  const pageCount = Math.max(1, Math.ceil(text.length / CHARS_PER_PAGE));
  if (text.length > opts.maxChars) {
    throw new LimitError(
      `This text file has ${text.length.toLocaleString("en")} characters; the limit is ${opts.maxChars.toLocaleString("en")} per document. Split it into smaller files.`,
    );
  }
  const warnings: string[] = [];
  if (encoding !== "utf-8")
    warnings.push(`The file is not UTF-8; it was read as ${encoding}. Check that letters with diacritics look right.`);
  return {
    format: "txt",
    text,
    pageCount,
    segments: chunkText(text, DEFAULT_SEGMENT_CHARS),
    metadata: [],
    needsOcrPages: [],
    warnings,
    timings: { totalMs: performance.now() - t0 },
  };
}
