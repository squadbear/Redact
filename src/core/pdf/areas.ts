// Area redaction outside the PDF engine: which characters of the document text lie under the user's boxes (for the
// viewer's text preview and the plain-text copy of an export) and how that text is masked. Pure TS, no engine: the
// redaction itself is RedactionItem.area (src/core/ingest/export.ts builds the items).
import { charsInRect, normalizeRect, type PageGeometry, type Rect } from "./geometry.ts";

/** Boxes smaller than this (PDF points) on either side are refused: they cannot cover anything readable. */
export const MIN_AREA_SIZE = 2;

/** What stands for one run of text under a box in plain text (the plain-text copy, the text preview). */
export const AREA_TEXT_MARK = "███";

export interface AreaPage {
  index: number;
  /** [start, end) of the page in the document text. */
  start: number;
  end: number;
  geom: Pick<PageGeometry, "charLine" | "charU" | "lines">;
}

/**
 * Document-offset ranges of the characters under `areas` (see charsInRect for `mode`), sorted and merged. Pages
 * whose layout is missing or does not match the text contribute nothing.
 */
export function areaTextRanges(
  text: string,
  pages: readonly AreaPage[],
  areas: ReadonlyArray<{ page: number; rect: Rect }>,
  mode: "touch" | "center" = "touch",
): Array<[number, number]> {
  if (!areas.length) return [];
  const byIndex = new Map(pages.map((p) => [p.index, p]));
  const geoms = new Map<number, PageGeometry>();
  const ranges: Array<[number, number]> = [];
  for (const a of areas) {
    const p = byIndex.get(a.page);
    if (!p || p.geom.charLine.length !== p.end - p.start) continue;
    let g = geoms.get(p.index);
    if (!g) geoms.set(p.index, (g = { text: text.slice(p.start, p.end), ...p.geom }));
    for (const [s, e] of charsInRect(g, normalizeRect(a.rect), mode)) ranges.push([p.start + s, p.start + e]);
  }
  return mergeRanges(ranges);
}

/** Sorted union of [start, end) ranges (touching ranges stay separate: they may sit on different lines). */
export function mergeRanges(ranges: ReadonlyArray<readonly [number, number]>): Array<[number, number]> {
  const sorted = ranges.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: Array<[number, number]> = [];
  for (const [s, e] of sorted) {
    const last = out[out.length - 1];
    if (last && s < last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

/**
 * Replacements for plain text with the text under boxes masked: each area range becomes AREA_TEXT_MARK, and a
 * replacement that overlaps an area range is absorbed into it (the union is masked), so neither the original nor a
 * placeholder shows through where the PDF shows a black box. Input replacements must be sorted by start.
 */
export function withAreaMasks<R extends { start: number; end: number; replacement: string }>(
  reps: readonly R[],
  areaRanges: ReadonlyArray<readonly [number, number]>,
): Array<Pick<R, "start" | "end" | "replacement">> {
  if (!areaRanges.length) return reps.map((r) => ({ start: r.start, end: r.end, replacement: r.replacement }));
  const all = [
    ...reps.map((r) => ({ start: r.start, end: r.end, replacement: r.replacement, area: false })),
    ...areaRanges.map(([start, end]) => ({ start, end, replacement: AREA_TEXT_MARK, area: true })),
  ].sort((a, b) => a.start - b.start || Number(b.area) - Number(a.area));
  const out: Array<{ start: number; end: number; replacement: string; area: boolean }> = [];
  for (const r of all) {
    const last = out[out.length - 1];
    if (last && r.start < last.end && (r.area || last.area)) {
      last.end = Math.max(last.end, r.end);
      last.replacement = AREA_TEXT_MARK;
      last.area = true;
    } else out.push({ ...r });
  }
  return out.map(({ start, end, replacement }) => ({ start, end, replacement }));
}
