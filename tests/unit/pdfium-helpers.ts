// Shared helpers for the PDFium engine tests (Node): one engine per test file, the ingest-like extraction and the
// export-like redaction items built from text spans, and independent readers of the output (raw bytes with every
// Flate stream inflated, pdf-lib, poppler's pdftotext when installed).
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { type PageGeometry, spanToQuads } from "../../src/core/pdf/geometry";
import {
  createPdfium,
  type ExtractedPage,
  extractPage,
  type HiddenDataReport,
  loadReplacementFont,
  openFlattened,
  type Pdfium,
  type RedactionItem,
  type RedactStyle,
  type ReplacementFont,
  removalQuads,
} from "../../src/core/pdf/pdfium";
import { PDFTOTEXT, ROOT } from "./ingest-helpers";

export const WASM = resolve(ROOT, "node_modules/@embedpdf/pdfium/dist/pdfium.wasm");
export const FONT = resolve(ROOT, "src/assets/fonts/LiberationSans-Regular.ttf");
export const FIXTURES = resolve(ROOT, "tests/unit/fixtures/pdf");
export const hasPdftotext = existsSync(PDFTOTEXT);

let engine: Promise<Pdfium> | null = null;
let font: ReplacementFont | null = null;

/** The bundled font as a replacement font (also the engine's fallback for non-embedded fonts). */
export function replacementFont(): ReplacementFont {
  font ??= loadReplacementFont(new Uint8Array(readFileSync(FONT)));
  return font;
}

/** One PDFium instance per test file (vitest isolates files), configured as in the app. */
export function pdfiumEngine(): Promise<Pdfium> {
  engine ??= createPdfium(readFileSync(WASM), { fallbackFont: replacementFont().data });
  return engine;
}

export interface Extracted {
  pages: ExtractedPage[];
  /** Page texts joined with "\f", like the ingest result. */
  text: string;
  /** Start offset of every page in `text`. */
  starts: number[];
  flattened: number;
  report: HiddenDataReport;
  fields: Array<{ field: string; value: string }>;
}

/** The ingest flow: open, report hidden data, flatten annotations, extract every page. */
export function extractAll(pdfium: Pdfium, bytes: Uint8Array): Extracted {
  const fields: Array<{ field: string; value: string }> = [];
  let report: HiddenDataReport | null = null;
  const { doc, flattened } = openFlattened(pdfium, bytes, {
    sink: { add: (field, value) => value && fields.push({ field, value }) },
    report: (r) => {
      report = r;
    },
  });
  try {
    const pages: ExtractedPage[] = [];
    for (let i = 0; i < doc.pageCount; i++) pages.push(doc.withPage(i, (p) => extractPage(pdfium, p)));
    const starts: number[] = [];
    let o = 0;
    for (const p of pages) {
      starts.push(o);
      o += p.geom.text.length + 1;
    }
    return {
      pages,
      text: pages.map((p) => p.geom.text).join("\f"),
      starts,
      flattened,
      report: report as unknown as HiddenDataReport,
      fields,
    };
  } finally {
    doc.close();
  }
}

/** One redaction item per page piece of a document-text span, as the export builds them. */
export function spanItems(
  ex: Extracted,
  spans: ReadonlyArray<{ start: number; end: number; label?: string }>,
  style: RedactStyle = "box",
): RedactionItem[] {
  const items: RedactionItem[] = [];
  for (const sp of spans) {
    let labelled = false;
    ex.pages.forEach((p, pi) => {
      const s = Math.max(sp.start, ex.starts[pi]) - ex.starts[pi];
      const e = Math.min(sp.end, ex.starts[pi] + p.geom.text.length) - ex.starts[pi];
      if (e <= s) return;
      const quads = removalQuads(p.geom, s, e);
      if (!quads.length) return;
      items.push({
        page: pi,
        quads,
        draw: spanToQuads(p.geom, s, e),
        label: style !== "box" && !labelled ? sp.label : undefined,
        style,
      });
      labelled = true;
    });
  }
  return items;
}

const stripWs = (s: string) => s.replace(/\s+/g, "");

/** Every occurrence (whitespace ignored) of each needle in the extracted text, as document-text spans. */
export function needleSpans(text: string, needles: readonly string[]): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  const map: number[] = [];
  let s = "";
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    s += text[i];
    map.push(i);
  }
  for (const nd of needles) {
    const n = stripWs(nd);
    for (let p = s.indexOf(n); p >= 0; p = s.indexOf(n, p + 1))
      out.push({ start: map[p], end: map[p + n.length - 1] + 1 });
  }
  return out;
}

export function geomOf(ex: Extracted, page: number): PageGeometry {
  return ex.pages[page].geom;
}

/** Raw file bytes plus every stream that inflates, as one latin1 string (independent of any PDF library). */
export function rawContent(bytes: Uint8Array): string {
  const buf = Buffer.from(bytes);
  const parts = [buf.toString("latin1")];
  let p = 0;
  for (;;) {
    const s = buf.indexOf("stream", p);
    if (s < 0) break;
    let a = s + 6;
    if (buf[a] === 0x0d) a++;
    if (buf[a] === 0x0a) a++;
    const e = buf.indexOf("endstream", a);
    if (e < 0) break;
    try {
      parts.push(inflateSync(buf.subarray(a, e), { finishFlush: 2 }).toString("latin1"));
    } catch {
      /* not Flate, or not a stream */
    }
    p = e + 9;
  }
  return parts.join("\n");
}

/** Is `value` present in raw content in any of the usual PDF string encodings? */
export function rawHas(raw: string, value: string): boolean {
  const utf8 = Buffer.from(value, "utf8").toString("latin1");
  const u16 = Buffer.from(value, "utf16le").swap16();
  const hex = Buffer.from(value, "latin1").toString("hex");
  const forms = [
    value,
    utf8,
    u16.toString("latin1"),
    u16.toString("hex"),
    u16.toString("hex").toUpperCase(),
    value.replace(/([()\\])/g, "\\$1"),
    hex,
    hex.toUpperCase(),
  ];
  return forms.some((f) => f.length >= 3 && raw.includes(f));
}

/** Poppler's text of a PDF (callers check hasPdftotext first). */
export function pdftotext(bytes: Uint8Array): string {
  const dir = mkdtempSync(join(tmpdir(), "pdfium-test-"));
  try {
    const f = join(dir, "out.pdf");
    writeFileSync(f, bytes);
    return execFileSync(PDFTOTEXT, ["-enc", "UTF-8", f, "-"], { encoding: "utf8", maxBuffer: 1 << 28 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Pairs of neighbouring pure-red pixels in any inflated stream (the "secret" area of the test pictures is red). */
export function redPixelPairs(bytes: Uint8Array): number {
  const buf = Buffer.from(bytes);
  let count = 0;
  let p = 0;
  for (;;) {
    const s = buf.indexOf("stream", p);
    if (s < 0) break;
    let a = s + 6;
    if (buf[a] === 0x0d) a++;
    if (buf[a] === 0x0a) a++;
    const e = buf.indexOf("endstream", a);
    if (e < 0) break;
    p = e + 9;
    let data: Buffer;
    try {
      data = inflateSync(buf.subarray(a, e), { finishFlush: 2 });
    } catch {
      continue;
    }
    for (let i = 0; i + 5 < data.length; i++) {
      if (
        data[i] > 200 &&
        data[i + 1] < 60 &&
        data[i + 2] < 60 &&
        data[i + 3] > 200 &&
        data[i + 4] < 60 &&
        data[i + 5] < 60
      )
        count++;
    }
  }
  return count;
}

export const stripWhitespace = stripWs;
