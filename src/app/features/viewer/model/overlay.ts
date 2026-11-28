// PDF overlay geometry: text spans -> boxes in viewport CSS pixels, and pointer positions -> text offsets.
// Boxes are (origin, width, height, angle) so rotated pages / rotated text lines render as rotated divs.
import {
  applyMatrix,
  hitTest,
  invertMatrix,
  type Matrix,
  type PageGeometry,
  type Quad,
  type Rect,
  type SpanQuadOptions,
  spanToQuads,
  transformQuad,
  viewportMatrix,
} from "@/core/pdf/geometry";

/** PDF points -> CSS pixels at zoom 1 (pdf.js convention: 96 dpi CSS / 72 dpi PDF). */
export const PDF_TO_CSS = 96 / 72;

export interface Box {
  /** Upper-left corner of the box (in its own text orientation), viewport CSS px. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Rotation around (x, y) in radians (0 for normal upright text). */
  angle: number;
}

/** CSS size of a page (box + /Rotate) at a CSS scale (px per point). */
export function pageCssSize(box: Rect, rotate: number, scale: number): { width: number; height: number } {
  const w = (box[2] - box[0]) * scale,
    h = (box[3] - box[1]) * scale;
  const r = ((rotate % 360) + 360) % 360;
  return r === 90 || r === 270 ? { width: h, height: w } : { width: w, height: h };
}

const round = (v: number) => Math.round(v * 100) / 100;

/** Viewport-space quad (y down) -> oriented box. */
export function quadToBox(q: Quad): Box {
  const ulx = q[0],
    uly = q[1],
    urx = q[2],
    ury = q[3],
    llx = q[4],
    lly = q[5];
  const w = Math.hypot(urx - ulx, ury - uly);
  const h = Math.hypot(llx - ulx, lly - uly);
  let angle = Math.atan2(ury - uly, urx - ulx);
  if (Math.abs(angle) < 1e-3) angle = 0;
  return { x: round(ulx), y: round(uly), w: round(w), h: round(h), angle };
}

export const HIGHLIGHT_PAD: SpanQuadOptions = { padU: 0.6, padVRel: 0.04 };

/**
 * Boxes for page-local text range [start, end) (offsets into the page text), in viewport CSS px.
 * `m` = viewportMatrix(box, rotate, scale).
 */
export function spanBoxes(
  g: PageGeometry,
  start: number,
  end: number,
  m: Matrix,
  pad: SpanQuadOptions = HIGHLIGHT_PAD,
): Box[] {
  return spanToQuads(g, start, end, pad).map((q) => quadToBox(transformQuad(m, q)));
}

/** CSS style for an absolutely positioned box. */
export function boxStyle(b: Box): { left: number; top: number; width: number; height: number; transform?: string } {
  return b.angle
    ? { left: b.x, top: b.y, width: b.w, height: b.h, transform: `rotate(${b.angle}rad)` }
    : { left: b.x, top: b.y, width: b.w, height: b.h };
}

export interface PageTransform {
  /** user space -> viewport CSS px */
  m: Matrix;
  /** viewport CSS px -> user space */
  inv: Matrix;
}

export function pageTransform(box: Rect, rotate: number, scale: number): PageTransform {
  const m = viewportMatrix(box, rotate, scale);
  return { m, inv: invertMatrix(m) };
}

/** Page-local character index under a viewport point (CSS px), or -1. `slackPx` widens lines (CSS px). */
export function hitTestCss(g: PageGeometry, t: PageTransform, x: number, y: number, slackPx = 3): number {
  const [ux, uy] = applyMatrix(t.inv, x, y);
  const scale = Math.hypot(t.m[0], t.m[1]) || 1;
  return hitTest(g, ux, uy, slackPx / scale);
}

const WORD_CHAR = /[\p{L}\p{N}\p{M}_@.\-/]/u;
const STRICT_WORD = /[\p{L}\p{N}\p{M}]/u;

/**
 * Word around position `i` of `text` (for double-click selection): letters/digits plus inner punctuation commonly
 * found inside identifiers (e-mails, "12/2023", "sp.") — trailing punctuation is trimmed.
 */
export function wordAt(text: string, i: number): [number, number] {
  if (i < 0 || i >= text.length || !WORD_CHAR.test(text[i])) return [i, Math.min(text.length, i + 1)];
  let s = i,
    e = i + 1;
  while (s > 0 && WORD_CHAR.test(text[s - 1])) s--;
  while (e < text.length && WORD_CHAR.test(text[e])) e++;
  while (e > s + 1 && !STRICT_WORD.test(text[e - 1])) e--;
  while (s < e - 1 && !STRICT_WORD.test(text[s])) s++;
  return [s, e];
}

/** Trims whitespace from both ends of [start, end) in `text` (offsets relative to text). */
export function trimRange(text: string, start: number, end: number): [number, number] {
  let s = start,
    e = end;
  while (s < e && /\s/u.test(text[s])) s++;
  while (e > s && /\s/u.test(text[e - 1])) e--;
  return [s, e];
}
