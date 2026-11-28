// Area boxes in the PDF viewer: user-space rects <-> viewport CSS rects, and the drag maths (draw, move, resize, nudge)
// clamped to the page. Pure. /Rotate turns pages by 90° steps, so a user-space rect stays an axis-aligned CSS rect.
import { MIN_AREA_SIZE } from "@/core/pdf/areas";
import { normalizeRect, type Rect, transformRect } from "@/core/pdf/geometry";
import type { AreaRedaction } from "@/services/contracts";
import type { PageTransform } from "./overlay";

/** Viewport CSS px, top-left origin. */
export interface CssRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Resize handle: the corner being dragged (the opposite one stays put). */
export type Corner = "nw" | "ne" | "sw" | "se";
export const CORNERS: readonly Corner[] = ["nw", "ne", "sw", "se"];

export function areaToCss(rect: Rect, t: PageTransform): CssRect {
  const [x0, y0, x1, y1] = transformRect(t.m, rect);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function cssToArea(r: CssRect, t: PageTransform): Rect {
  return normalizeRect(transformRect(t.inv, [r.x, r.y, r.x + r.w, r.y + r.h]));
}

/** Smallest box side in CSS px at this transform (services refuse boxes under MIN_AREA_SIZE points). */
export function minCssSide(t: PageTransform): number {
  return MIN_AREA_SIZE * (Math.hypot(t.m[0], t.m[1]) || 1);
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** The rect spanned by two points (a drag), clamped to the page (width × height). */
export function rectFromPoints(ax: number, ay: number, bx: number, by: number, width: number, height: number): CssRect {
  const x0 = clamp(Math.min(ax, bx), 0, width),
    x1 = clamp(Math.max(ax, bx), 0, width);
  const y0 = clamp(Math.min(ay, by), 0, height),
    y1 = clamp(Math.max(ay, by), 0, height);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** `r` moved by (dx, dy), same size, kept inside the page. */
export function moveRect(r: CssRect, dx: number, dy: number, width: number, height: number): CssRect {
  return {
    x: clamp(r.x + dx, 0, Math.max(0, width - r.w)),
    y: clamp(r.y + dy, 0, Math.max(0, height - r.h)),
    w: r.w,
    h: r.h,
  };
}

/** `r` with `corner` dragged to (x, y): the opposite corner stays, the point is clamped to the page, sides >= min. */
export function resizeRect(
  r: CssRect,
  corner: Corner,
  x: number,
  y: number,
  width: number,
  height: number,
  min: number,
): CssRect {
  const west = corner === "nw" || corner === "sw",
    north = corner === "nw" || corner === "ne";
  const fx = west ? r.x + r.w : r.x,
    fy = north ? r.y + r.h : r.y;
  const px = west ? clamp(x, 0, fx - min) : clamp(x, fx + min, width);
  const py = north ? clamp(y, 0, fy - min) : clamp(y, fy + min, height);
  return rectFromPoints(fx, fy, px, py, width, height);
}

/** Boxes of a document in a stable order: by page, then in the order they were drawn. */
export function sortAreas(areas: readonly AreaRedaction[]): AreaRedaction[] {
  return [...areas].sort((a, b) => a.page - b.page || a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
}

/** Boxes per page index (each list in sortAreas order). */
export function areasByPage(areas: readonly AreaRedaction[]): Map<number, AreaRedaction[]> {
  const out = new Map<number, AreaRedaction[]>();
  for (const a of sortAreas(areas)) {
    const list = out.get(a.page);
    if (list) list.push(a);
    else out.set(a.page, [a]);
  }
  return out;
}

/** The box after or before `currentId` in sortAreas order, wrapping around (the first / last when none is current). */
export function stepArea(
  areas: readonly AreaRedaction[],
  currentId: string | undefined,
  dir: 1 | -1,
): AreaRedaction | undefined {
  const list = sortAreas(areas);
  if (!list.length) return undefined;
  const i = currentId ? list.findIndex((a) => a.id === currentId) : -1;
  if (i < 0) return dir > 0 ? list[0] : list[list.length - 1];
  return list[(i + dir + list.length) % list.length];
}
