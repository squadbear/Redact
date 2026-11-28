// Corpus helpers for the ingest / export tests (Node): file loading, GT mention location in extracted PDF text,
// independent leak / context checks. Pure functions; no PII is printed.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { PiiLabel } from "../../src/core/types";
import type { ExportReplacement } from "../../src/services/contracts";

export const ROOT = resolve(import.meta.dirname, "../..");
export const CORPUS = resolve(ROOT, "tests/corpus/out");
export const hasCorpus = existsSync(resolve(CORPUS, "manifest.json"));
export const PDFTOTEXT = "/opt/homebrew/bin/pdftotext";

export interface GtMention {
  entityId: string;
  label: PiiLabel;
  text: string;
  page: number;
  part: string;
  start: number;
  end: number;
  core: boolean;
  hyphenatedInPdf?: boolean;
}
export interface GtDoc {
  id: string;
  plainText: string;
  mentions: GtMention[];
}

export const loadBytes = (rel: string) => new Uint8Array(readFileSync(resolve(CORPUS, rel)));
export const loadPdf = (id: string) => loadBytes(`pdf/${id}.pdf`);
export const loadDocx = (id: string) => loadBytes(`docx/${id}.docx`);
export const loadGt = (id: string): GtDoc => JSON.parse(readFileSync(resolve(CORPUS, `gt/${id}.json`), "utf8"));

const WORDCH = /[\p{L}\p{N}]/u;
const stripWs = (t: string) => t.replace(/\s+/g, "");

/** Whitespace-free copy of `text` with a map back to original offsets. */
export function noWsIndex(text: string): { s: string; map: Int32Array; text: string } {
  const map = new Int32Array(text.length);
  let s = "",
    n = 0;
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    s += text[i];
    map[n++] = i;
  }
  return { s, map: map.subarray(0, n), text };
}

/** Occurrences (whitespace ignored) of `needle` in an indexed text; word-bounded ones only when there are any. */
export function occurrences(idx: ReturnType<typeof noWsIndex>, needle: string): Array<{ start: number; end: number }> {
  const nd = stripWs(needle);
  if (!nd) return [];
  const all: number[] = [];
  for (let p = idx.s.indexOf(nd); p >= 0; p = idx.s.indexOf(nd, p + 1)) all.push(p);
  const bounded = all.filter((p) => {
    const a = idx.map[p],
      b = idx.map[p + nd.length - 1] + 1;
    const before = a > 0 ? idx.text[a - 1] : " ";
    const after = b < idx.text.length ? idx.text[b] : " ";
    return !(WORDCH.test(before) && WORDCH.test(nd[0])) && !(WORDCH.test(after) && WORDCH.test(nd[nd.length - 1]));
  });
  return (bounded.length ? bounded : all).map((p) => ({ start: idx.map[p], end: idx.map[p + nd.length - 1] + 1 }));
}

/**
 * Locates GT mentions (text-layer parts only) in an extracted PDF text whose pages are joined with "\f" like the GT.
 * The k-th occurrence of a mention's text on its GT page maps to the k-th occurrence on the same extracted page.
 */
export function locateGtInPdfText(
  gt: GtDoc,
  text: string,
): { spans: Array<GtMention & { s: number; e: number }>; missing: GtMention[] } {
  const gtPages = gt.plainText.split("\f");
  const gtOffs: number[] = [];
  {
    let o = 0;
    for (const p of gtPages) {
      gtOffs.push(o);
      o += p.length + 1;
    }
  }
  const pages = text.split("\f");
  const offs: number[] = [];
  {
    let o = 0;
    for (const p of pages) {
      offs.push(o);
      o += p.length + 1;
    }
  }
  const gtIdx = new Map<number, ReturnType<typeof noWsIndex>>();
  const exIdx = new Map<number, ReturnType<typeof noWsIndex>>();
  const spans: Array<GtMention & { s: number; e: number }> = [];
  const missing: GtMention[] = [];
  for (const m of gt.mentions) {
    if (m.part === "metadata" || m.part === "image-only") continue;
    const pi = m.page - 1;
    if (!gtIdx.has(pi)) gtIdx.set(pi, noWsIndex(gtPages[pi] ?? ""));
    if (!exIdx.has(pi)) exIdx.set(pi, noWsIndex(pages[pi] ?? ""));
    const occGt = occurrences(gtIdx.get(pi)!, m.text);
    const local = m.start - gtOffs[pi];
    let k = occGt.findIndex((x) => x.start === local);
    if (k < 0) k = occGt.filter((x) => x.start < local).length;
    const occ = occurrences(exIdx.get(pi)!, m.text);
    if (!occ.length) {
      missing.push(m);
      continue;
    }
    const o = occ[Math.min(k, occ.length - 1)];
    spans.push({ ...m, s: offs[pi] + o.start, e: offs[pi] + o.end });
  }
  return { spans, missing };
}

/** Non-overlapping replacements for located spans (first wins). `make` builds the replacement text. */
export function toReplacements(
  spans: Array<{ s: number; e: number; label: PiiLabel; entityId: string }>,
  make: (m: { label: PiiLabel; entityId: string }) => string,
): ExportReplacement[] {
  const sorted = [...spans].sort((a, b) => a.s - b.s || b.e - a.e);
  const out: ExportReplacement[] = [];
  let end = -1;
  for (const m of sorted) {
    if (m.s < end) continue;
    out.push({ start: m.s, end: m.e, replacement: make(m), label: m.label });
    end = m.e;
  }
  return out;
}

const norm = (s: string) =>
  s
    .replace(/(\p{L})-\s*\n\s*(\p{Ll})/gu, "$1$2")
    .replace(/\s+/g, " ")
    .trim();

function bounded(hay: string, needle: string): boolean {
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
    const b = hay[i - 1],
      a = hay[i + needle.length];
    if (WORDCH.test(needle[0]) && b !== undefined && WORDCH.test(b)) continue;
    if (WORDCH.test(needle[needle.length - 1]) && a !== undefined && WORDCH.test(a)) continue;
    return true;
  }
  return false;
}

/**
 * Independent leak count (does not use src/core/ingest/verify.ts): distinct replaced originals (>= 3 chars) that are
 * not present in the kept source text but are present in `output`.
 */
export function independentLeaks(
  source: string,
  reps: ExportReplacement[],
  output: string,
): { checked: number; leaked: string[] } {
  const sorted = [...reps].sort((a, b) => a.start - b.start);
  let kept = "",
    pos = 0;
  for (const r of sorted) {
    kept += source.slice(pos, r.start) + " \u0000 ";
    pos = r.end;
  }
  kept = norm(kept + source.slice(pos));
  const out = norm(output);
  const reprs = norm(sorted.map((r) => r.replacement).join(" \u0000 "));
  const seen = new Set<string>();
  const leaked: string[] = [];
  let checked = 0;
  for (const r of sorted) {
    const o = norm(source.slice(r.start, r.end));
    if (o.length < 3 || seen.has(o)) continue;
    seen.add(o);
    if (bounded(kept, o) || bounded(reprs, o)) continue;
    checked++;
    if (bounded(out, o)) leaked.push(o);
  }
  return { checked, leaked };
}

/** Share of kept (non-replaced) source chunks of >= minLen chars found verbatim (normalized) in `output`. */
export function contextKept(
  source: string,
  reps: ExportReplacement[],
  output: string,
  minLen = 24,
): { chunks: number; kept: number; rate: number } {
  const sorted = [...reps].sort((a, b) => a.start - b.start);
  const out = norm(output).replace(/\s/g, "");
  let pos = 0,
    chunks = 0,
    kept = 0;
  const visit = (s: string) => {
    for (const piece of s.split(/[\f\n]+/)) {
      const t = piece.replace(/\s/g, "");
      // trim 2 chars at each end: glyphs touching a box may legitimately be displaced or clipped
      const core = t.slice(2, -2);
      if (core.length < minLen) continue;
      chunks++;
      if (out.includes(core)) kept++;
    }
  };
  for (const r of sorted) {
    visit(source.slice(pos, r.start));
    pos = r.end;
  }
  visit(source.slice(pos));
  return { chunks, kept, rate: chunks ? kept / chunks : 1 };
}

export const labelToken = (m: { label: PiiLabel }) => `[${m.label}]`;
