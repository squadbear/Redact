// Post-export self-check: are replaced originals still readable in the exported file's text? (And for PDFs: is any
// text still under an area box, checkAreaLeaks.)
//
// An original counts when it is >= minLen characters, was replaced, does NOT occur in the source text outside the
// replaced ranges (the user may have kept other mentions of the same string), and does not occur inside any
// replacement string. Comparison is whitespace-normalized, de-hyphenated ("Pietr-\nzaka" == "Pietrzaka") and
// word-bounded ("Anna" does not match inside "Annales"). Leaked samples are PII: return them, never log them.
//
// Speed (500 pages, 1.4 M chars, ~7,600 distinct originals): each haystack is tokenized once into word -> positions;
// a needle is only compared at the positions of its rarest word (a bounded match implies every word of the needle is
// a whole word of the haystack), so no needle scans the whole text.

import {
  charsInRect,
  invertMatrix,
  type PageGeometry,
  type Rect,
  transformRect,
  viewportMatrix,
} from "../pdf/geometry";

export interface LeakReport {
  checked: number;
  leaked: number;
  leakedSamples: string[];
}

const WORD = /[\p{L}\p{N}]/u;
/** Per UTF-16 code unit: 0 unknown, 1 word char, -1 other. Surrogate halves count as "other" (consistently). */
const wordCache = new Int8Array(65536);
function isWordCode(c: number): boolean {
  let v = wordCache[c];
  if (v === 0) wordCache[c] = v = WORD.test(String.fromCharCode(c)) ? 1 : -1;
  return v === 1;
}
const isWordAt = (s: string, i: number) => i >= 0 && i < s.length && isWordCode(s.charCodeAt(i));

/** De-hyphenates line-break hyphens and collapses whitespace runs (incl. form feeds, NBSP) to one space. */
export function normalizeForMatch(s: string): string {
  return s
    .replace(/(\p{L})[-­‐]\s*\n\s*(\p{Ll})/gu, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

/** Words of `s` with their start offsets. */
function words(s: string): Array<[string, number]> {
  const out: Array<[string, number]> = [];
  let i = 0;
  const n = s.length;
  while (i < n) {
    while (i < n && !isWordCode(s.charCodeAt(i))) i++;
    if (i >= n) break;
    const st = i;
    while (i < n && isWordCode(s.charCodeAt(i))) i++;
    out.push([s.slice(st, i), st]);
  }
  return out;
}

function boundedAt(hay: string, needle: string, i: number): boolean {
  if (!hay.startsWith(needle, i)) return false;
  if (isWordAt(needle, 0) && isWordAt(hay, i - 1)) return false;
  if (isWordAt(needle, needle.length - 1) && isWordAt(hay, i + needle.length)) return false;
  return true;
}

/** True when `needle` occurs in `hay` with no word character glued to either end of the match. */
export function boundedIncludes(hay: string, needle: string): boolean {
  if (!needle) return false;
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) if (boundedAt(hay, needle, i)) return true;
  return false;
}

/** A normalized text with a word -> start positions index. */
class Haystack {
  readonly index = new Map<string, number[]>();
  constructor(readonly text: string) {
    for (const [w, p] of words(text)) {
      const list = this.index.get(w);
      if (list) list.push(p);
      else this.index.set(w, [p]);
    }
  }

  /** Bounded occurrence of `needle` (whose words are `ws`). */
  has(needle: string, ws: Array<[string, number]>): boolean {
    if (!ws.length) return boundedIncludes(this.text, needle);
    let best: number[] | undefined,
      offset = 0;
    for (const [w, off] of ws) {
      const list = this.index.get(w);
      if (!list) return false;
      if (!best || list.length < best.length) {
        best = list;
        offset = off;
      }
    }
    for (const p of best!) if (p - offset >= 0 && boundedAt(this.text, needle, p - offset)) return true;
    return false;
  }
}

export function checkLeaks(
  source: string,
  replaced: ReadonlyArray<{ start: number; end: number; replacement: string }>,
  output: string,
  opts: { minLen?: number; maxSamples?: number } = {},
): LeakReport {
  const minLen = opts.minLen ?? 3;
  const maxSamples = opts.maxSamples ?? 5;
  const sorted = [...replaced].sort((a, b) => a.start - b.start);
  const kept: string[] = [];
  let pos = 0;
  for (const r of sorted) {
    if (r.start > pos) kept.push(source.slice(pos, r.start));
    pos = Math.max(pos, r.end);
  }
  kept.push(source.slice(pos));
  // "\u0000" keeps text on both sides of a replaced range from joining into a false match
  const keptText = new Haystack(normalizeForMatch(kept.join(" \u0000 ")));
  const replacementsText = new Haystack(sorted.map((r) => normalizeForMatch(r.replacement)).join(" \u0000 "));
  const out = new Haystack(normalizeForMatch(output));

  const originals = new Set<string>();
  for (const r of sorted) {
    const o = normalizeForMatch(source.slice(r.start, r.end));
    if (o.length >= minLen) originals.add(o);
  }
  let checked = 0,
    leaked = 0;
  const samples: string[] = [];
  for (const o of originals) {
    const ws = words(o);
    if (keptText.has(o, ws) || replacementsText.has(o, ws)) continue;
    checked++;
    if (out.has(o, ws)) {
      leaked++;
      if (samples.length < maxSamples) samples.push(o);
    }
  }
  return { checked, leaked, leakedSamples: samples };
}

// ------------------------------------------------------------------------------------------------ area boxes
// (added for area redaction)

export interface OutputPage {
  box: Rect;
  rotate: number;
  geom: PageGeometry;
}

/**
 * Output check for area boxes: every box counts once in `checked`, and in `leaked` when the re-extracted output page
 * still has a non-whitespace character whose centre lies inside it. The box is carried from the source page to the
 * output page through the visible page (CropBox + /Rotate), so a rebuilt output page with another user-space origin
 * is compared at the same place. Samples name the page only ("page 2, area box"), never the text.
 */
export function checkAreaLeaks(
  areas: ReadonlyArray<{ page: number; rect: Rect }>,
  source: ReadonlyArray<{ index: number; box: Rect; rotate: number }>,
  output: ReadonlyMap<number, OutputPage>,
  maxSamples = 5,
): LeakReport & { pages: number[] } {
  let checked = 0,
    leaked = 0;
  const samples: string[] = [];
  const pages = new Set<number>();
  for (const a of areas) {
    checked++;
    const out = output.get(a.page);
    if (!out) continue;
    const src = source.find((p) => p.index === a.page) ?? out;
    const view = transformRect(viewportMatrix(src.box, src.rotate, 1), a.rect);
    const rect = transformRect(invertMatrix(viewportMatrix(out.box, out.rotate, 1)), view);
    const hit = charsInRect(out.geom, rect, "center").some(([s, e]) => /\S/.test(out.geom.text.slice(s, e)));
    if (!hit) continue;
    leaked++;
    pages.add(a.page);
    if (samples.length < maxSamples) samples.push(`page ${a.page + 1}, area box`);
  }
  return { checked, leaked, leakedSamples: samples, pages: [...pages].sort((x, y) => x - y) };
}
