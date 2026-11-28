// File type detection by magic bytes (+ extension as a tie-breaker). Pure TS: used by the document worker on the full
// bytes and by the services on the first/last bytes of a File before it is queued.
import type { DocFormat } from "../types";

export type FormatCheck = { format: DocFormat } | { format: null; reason: string };

const ext = (name: string) => (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? "").toLowerCase();
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const TEXT_EXTENSIONS = new Set(["txt", "text", "md", "markdown"]);
const UNSUPPORTED = "Unsupported file type. Supported: PDF, DOCX, plain text (.txt) and Markdown (.md).";

/**
 * "md" or "markdown" when the file name says Markdown, else null. Markdown is a "txt" document: its syntax is read
 * and written back as plain text, so the export keeps the extension and stays valid Markdown.
 */
export function markdownExtension(name: string): "md" | "markdown" | null {
  const e = ext(name);
  return e === "md" || e === "markdown" ? e : null;
}

function startsWith(b: Uint8Array, sig: number[], at = 0): boolean {
  if (b.length < at + sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (b[at + i] !== sig[i]) return false;
  return true;
}

/** "%PDF-" within the first 1024 bytes (the PDF spec tolerates leading garbage). */
export function isPdfHeader(head: Uint8Array): boolean {
  const n = Math.min(head.length - 5, 1024);
  for (let i = 0; i <= n; i++) {
    if (
      head[i] === 0x25 &&
      head[i + 1] === 0x50 &&
      head[i + 2] === 0x44 &&
      head[i + 3] === 0x46 &&
      head[i + 4] === 0x2d
    )
      return true;
  }
  return false;
}

/**
 * Names in the ZIP central directory, read from the tail of the file (EOCD record + central directory). Returns null
 * when the directory is not inside `tail` (pass more bytes) or the archive is not a ZIP.
 * `tailOffset` is the offset of `tail` within the whole file.
 */
export function zipEntryNames(tail: Uint8Array, tailOffset: number): string[] | null {
  const dv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let i = tail.length - 22; i >= Math.max(0, tail.length - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = dv.getUint16(eocd + 10, true);
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  let p = cdOffset - tailOffset;
  if (cdOffset === 0xffffffff || p < 0 || p + cdSize > tail.length) return null; // ZIP64 or directory outside `tail`
  const names: string[] = [];
  const dec = new TextDecoder();
  for (let i = 0; i < count && p + 46 <= tail.length; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const nl = dv.getUint16(p + 28, true),
      xl = dv.getUint16(p + 30, true),
      cl = dv.getUint16(p + 32, true);
    names.push(dec.decode(tail.subarray(p + 46, p + 46 + nl)));
    p += 46 + nl + xl + cl;
  }
  return names;
}

const looksLikeText = (head: Uint8Array) => {
  if (startsWith(head, [0xef, 0xbb, 0xbf]) || startsWith(head, [0xff, 0xfe]) || startsWith(head, [0xfe, 0xff]))
    return true;
  const n = Math.min(head.length, 4096);
  for (let i = 0; i < n; i++) if (head[i] === 0) return false;
  return true;
};

/**
 * Detects the document format from the first bytes (`head`, >= 1 KiB recommended), the ZIP entry names (when the file
 * is a ZIP; null if unknown) and the file name. Returns a readable reason for unsupported files.
 */
export function sniffFormat(head: Uint8Array, name: string, zipNames: string[] | null): FormatCheck {
  const e = ext(name);
  if (isPdfHeader(head)) return { format: "pdf" };
  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04]) || startsWith(head, [0x50, 0x4b, 0x05, 0x06])) {
    if (zipNames === null)
      return e === "docx" || e === "docm" || e === "dotx"
        ? { format: "docx" }
        : { format: null, reason: "Unsupported ZIP file: only Word documents (.docx) are supported." };
    if (zipNames.some((n) => /^word\/[^/]+\.xml$/i.test(n)) && zipNames.includes("[Content_Types].xml"))
      return { format: "docx" };
    if (zipNames.some((n) => n.startsWith("xl/")))
      return { format: null, reason: "Excel workbooks are not supported. Export the sheet to PDF first." };
    if (zipNames.some((n) => n.startsWith("ppt/")))
      return { format: null, reason: "PowerPoint files are not supported. Export the presentation to PDF first." };
    if (zipNames.includes("mimetype") && zipNames.some((n) => n === "content.xml"))
      return { format: null, reason: "OpenDocument files are not supported. Save the document as .docx or PDF." };
    return { format: null, reason: "Unsupported ZIP file: only Word documents (.docx) are supported." };
  }
  if (startsWith(head, OLE)) {
    return e === "doc" || e === "dot"
      ? {
          format: null,
          reason: "Legacy Word 97-2003 (.doc) files are not supported. Open the file in Word and save it as .docx.",
        }
      : {
          format: null,
          reason:
            "This file is password-protected (encrypted Office document). Remove the password in Word and add it again.",
        };
  }
  if (startsWith(head, [0x7b, 0x5c, 0x72, 0x74, 0x66]))
    return { format: null, reason: "RTF files are not supported. Save the document as .docx or PDF." };
  if (TEXT_EXTENSIONS.has(e) && looksLikeText(head)) return { format: "txt" };
  if (e === "pdf") return { format: null, reason: "The file has a .pdf extension but is not a PDF (no %PDF header)." };
  if (e === "docx")
    return { format: null, reason: "The file has a .docx extension but is not a Word document (not a ZIP package)." };
  if (TEXT_EXTENSIONS.has(e))
    return { format: null, reason: "The file has a text extension but contains binary data." };
  return { format: null, reason: UNSUPPORTED };
}

/** Format detection on complete file bytes (used by the document worker). */
export function detectFormatFromBytes(bytes: Uint8Array, name: string): FormatCheck {
  const isZip = startsWith(bytes, [0x50, 0x4b]);
  return sniffFormat(bytes.subarray(0, 4096), name, isZip ? zipEntryNames(bytes, 0) : null);
}
