// PDF page text geometry: maps every UTF-16 code unit of a page's extracted text to its position on the page, and
// turns text spans [start, end) into highlight / redaction quads. Pure TS (no DOM, no PDF engine) — used by the
// extraction workers, the viewer overlay, the redaction exporter and Node tests.
//
// Coordinate system: PDF user space of the page (origin bottom-left, y up, unrotated — /Rotate is applied only by
// the viewer transform). Text is stored per LINE as a frame (origin + unit baseline direction + vertical extent), and
// per CHAR as an interval [u0, u1] along that baseline. That handles rotated / vertical text with ~12 bytes per char
// (vs 32 for an explicit quad per char): a quad is origin + u*dir + v*normal, normal = dir rotated +90°.

/** [ulx, uly, urx, ury, llx, lly, lrx, lry] — upper-left, upper-right, lower-left, lower-right (PDF QuadPoints order). */
export type Quad = [number, number, number, number, number, number, number, number];
/** [x0, y0, x1, y1] with x0 <= x1, y0 <= y1. */
export type Rect = [number, number, number, number];
/** [a, b, c, d, e, f] — maps (x, y) to (a*x + c*y + e, b*x + d*y + f). */
export type Matrix = [number, number, number, number, number, number];

/** Floats per line in PageGeometry.lines: ox, oy, dx, dy, vMin, vMax. */
export const LINE_STRIDE = 6;

export interface PageGeometry {
  /** Page text as fed to the PII model: words spaced, lines joined with "\n", paragraphs/blocks with "\n\n". */
  text: string;
  /** Per text code unit: index of its line, or -1 for synthetic characters (inserted spaces / line breaks). */
  charLine: Int32Array;
  /** Per text code unit: [u0, u1] along its line's baseline (user-space units from the line origin). */
  charU: Float32Array;
  /** Per line: ox, oy (baseline origin), dx, dy (unit baseline direction), vMin (<= 0, descent), vMax (>= 0, ascent). */
  lines: Float32Array;
}

export interface SpanQuadOptions {
  /** Extra user-space units added before/after each piece along the baseline. Default 0. */
  padU?: number;
  /** Extra user-space units added above and below each piece. Default 0. */
  padV?: number;
  /** Extra padding above/below as a fraction of the line height (added to padV). Default 0. */
  padVRel?: number;
}

export function lineCount(g: PageGeometry): number {
  return g.lines.length / LINE_STRIDE;
}

/** Quad of line `l` between baseline positions u0..u1 and heights v0..v1 (user space). */
export function lineQuad(g: PageGeometry, l: number, u0: number, u1: number, v0?: number, v1?: number): Quad {
  const o = l * LINE_STRIDE;
  const ox = g.lines[o],
    oy = g.lines[o + 1],
    dx = g.lines[o + 2],
    dy = g.lines[o + 3];
  const lo = v0 ?? g.lines[o + 4],
    hi = v1 ?? g.lines[o + 5];
  const nx = -dy,
    ny = dx; // normal = dir rotated +90° ("up" for left-to-right text in y-up space)
  const p = (u: number, v: number): [number, number] => [ox + u * dx + v * nx, oy + u * dy + v * ny];
  const ul = p(u0, hi),
    ur = p(u1, hi),
    ll = p(u0, lo),
    lr = p(u1, lo);
  return [ul[0], ul[1], ur[0], ur[1], ll[0], ll[1], lr[0], lr[1]];
}

/** Quad of one text code unit, or null for synthetic characters. */
export function charQuad(g: PageGeometry, i: number): Quad | null {
  const l = g.charLine[i];
  if (l < 0) return null;
  return lineQuad(g, l, g.charU[2 * i], g.charU[2 * i + 1]);
}

/**
 * Quads covering text span [start, end): one quad per line piece (consecutive characters on the same line are merged
 * into one quad from the min u0 to the max u1). Synthetic characters (inserted spaces, line breaks) contribute no area.
 * A span that crosses a line break (multi-line address, hyphenated word) yields one quad per line.
 */
export function spanToQuads(g: PageGeometry, start: number, end: number, opts: SpanQuadOptions = {}): Quad[] {
  const padU = opts.padU ?? 0;
  const out: Quad[] = [];
  let cur = -1,
    u0 = 0,
    u1 = 0;
  const flush = () => {
    if (cur < 0) return;
    const o = cur * LINE_STRIDE;
    const lo = g.lines[o + 4],
      hi = g.lines[o + 5];
    const pv = (opts.padV ?? 0) + (opts.padVRel ?? 0) * (hi - lo);
    out.push(lineQuad(g, cur, u0 - padU, u1 + padU, lo - pv, hi + pv));
  };
  const s = Math.max(0, start),
    e = Math.min(end, g.charLine.length);
  for (let i = s; i < e; i++) {
    const l = g.charLine[i];
    if (l < 0) continue;
    const a = g.charU[2 * i],
      b = g.charU[2 * i + 1];
    if (l === cur) {
      if (a < u0) u0 = a;
      if (b > u1) u1 = b;
    } else {
      flush();
      cur = l;
      u0 = a;
      u1 = b;
    }
  }
  flush();
  return out;
}

/** Axis-aligned bounds of a quad. */
export function quadBounds(q: Quad): Rect {
  return [
    Math.min(q[0], q[2], q[4], q[6]),
    Math.min(q[1], q[3], q[5], q[7]),
    Math.max(q[0], q[2], q[4], q[6]),
    Math.max(q[1], q[3], q[5], q[7]),
  ];
}

export function rectArea(r: Rect): number {
  return Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]);
}

export function rectIntersect(a: Rect, b: Rect): Rect {
  return [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
}

export function rectUnion(a: Rect, b: Rect): Rect {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

/** Intersection-over-union of two rects (0 when disjoint). */
export function rectIoU(a: Rect, b: Rect): number {
  const i = rectArea(rectIntersect(a, b));
  const u = rectArea(a) + rectArea(b) - i;
  return u > 0 ? i / u : 0;
}

export function padRect(r: Rect, px: number, py: number = px): Rect {
  return [r[0] - px, r[1] - py, r[2] + px, r[3] + py];
}

/** Rect with ordered corners (x0 <= x1, y0 <= y1). */
export function normalizeRect(r: Rect): Rect {
  return [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];
}

/** `r` cut to `box` (both normalized first); may come out empty (x0 == x1 or y0 == y1) when they do not overlap. */
export function clampRect(r: Rect, box: Rect): Rect {
  const a = normalizeRect(r),
    b = normalizeRect(box);
  const x0 = Math.min(Math.max(a[0], b[0]), b[2]),
    y0 = Math.min(Math.max(a[1], b[1]), b[3]);
  return [x0, y0, Math.max(x0, Math.min(a[2], b[2])), Math.max(y0, Math.min(a[3], b[3]))];
}

/** Axis-aligned user-space rect as a quad (ul, ur, ll, lr with y up), the order RedactionItem.quads uses. */
export function rectToQuad(r: Rect): Quad {
  const [x0, y0, x1, y1] = normalizeRect(r);
  return [x0, y1, x1, y1, x0, y0, x1, y0];
}

/**
 * Which characters lie under a rectangle (both in the page's user space):
 *   "touch"   the character's box overlaps the rect with a positive area (hides text in previews and drops it from the
 *             plain-text copy: errs towards hiding more)
 *   "center"  the centre of the character's box is inside the rect (the output check: both engines remove at least
 *             these, whatever their own rule at the edge is)
 * Returns page-local [start, end) ranges of real characters. Two ranges are joined across inserted spaces (synthetic
 * characters) but never across a line or paragraph break, so a box over three lines yields three ranges.
 */
export function charsInRect(g: PageGeometry, rect: Rect, mode: "touch" | "center"): Array<[number, number]> {
  const [x0, y0, x1, y1] = normalizeRect(rect);
  const out: Array<[number, number]> = [];
  const n = g.charLine.length;
  let runStart = -1,
    runEnd = -1;
  for (let i = 0; i < n; i++) {
    if (g.charLine[i] < 0) continue;
    const q = charQuad(g, i)!;
    let hit: boolean;
    if (mode === "center") {
      const cx = (q[0] + q[2] + q[4] + q[6]) / 4,
        cy = (q[1] + q[3] + q[5] + q[7]) / 4;
      hit = cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1;
    } else {
      const b = quadBounds(q);
      hit = Math.min(b[2], x1) > Math.max(b[0], x0) && Math.min(b[3], y1) > Math.max(b[1], y0);
    }
    if (!hit) {
      if (runStart >= 0) {
        out.push([runStart, runEnd]);
        runStart = -1;
      }
      continue;
    }
    if (runStart >= 0 && !joinable(g, runEnd, i)) {
      out.push([runStart, runEnd]);
      runStart = -1;
    }
    if (runStart < 0) runStart = i;
    runEnd = i + 1;
  }
  if (runStart >= 0) out.push([runStart, runEnd]);
  return out;
}

/** True when text[from..to) holds only inserted characters other than line / paragraph / page breaks. */
function joinable(g: PageGeometry, from: number, to: number): boolean {
  for (let k = from; k < to; k++) {
    if (g.charLine[k] >= 0) return false;
    const c = g.text.charCodeAt(k);
    if (c === 10 || c === 12 || c === 13) return false;
  }
  return true;
}

export function applyMatrix(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export function transformQuad(m: Matrix, q: Quad): Quad {
  const out = new Array(8) as Quad;
  for (let i = 0; i < 8; i += 2) {
    const [x, y] = applyMatrix(m, q[i], q[i + 1]);
    out[i] = x;
    out[i + 1] = y;
  }
  return out;
}

/** Bounds of a rect after transformation (e.g. user space -> viewport pixels). */
export function transformRect(m: Matrix, r: Rect): Rect {
  return quadBounds(transformQuad(m, [r[0], r[3], r[2], r[3], r[0], r[1], r[2], r[1]]));
}

export function multiplyMatrix(m1: Matrix, m2: Matrix): Matrix {
  // m1 then m2 (row-vector convention, like PDF: p' = p × m1 × m2)
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

export function invertMatrix(m: Matrix): Matrix {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!det) throw new Error("singular matrix");
  const a = m[3] / det,
    b = -m[1] / det,
    c = -m[2] / det,
    d = m[0] / det;
  return [a, b, c, d, -(m[4] * a + m[5] * c), -(m[4] * b + m[5] * d)];
}

/**
 * User space -> viewport pixels for a page box [x0,y0,x1,y1] with /Rotate `rotate`, at `scale` CSS px per point
 * (multiply by devicePixelRatio for canvas pixels). Same convention as pdf.js PageViewport.transform.
 */
export function viewportMatrix(box: Rect, rotate: number, scale: number): Matrix {
  const [x0, y0, x1, y1] = box;
  const r = ((rotate % 360) + 360) % 360;
  // translate box origin to 0,0 and flip y (y down), then rotate clockwise by r.
  let m: Matrix;
  switch (r) {
    case 90:
      m = [0, 1, 1, 0, -y0, -x0];
      break; // (x,y) -> (y - y0, x - x0)
    case 180:
      m = [-1, 0, 0, 1, x1, -y0];
      break; // (x,y) -> (x1 - x, y - y0)
    case 270:
      m = [0, -1, -1, 0, y1, x1];
      break; // (x,y) -> (y1 - y, x1 - x)
    default:
      m = [1, 0, 0, -1, -x0, y1]; // (x,y) -> (x - x0, y1 - y)
  }
  return [m[0] * scale, m[1] * scale, m[2] * scale, m[3] * scale, m[4] * scale, m[5] * scale];
}

/**
 * Merges axis-aligned rects that overlap or touch (within `tol`) on the same visual line into one, so a highlight
 * spanning several adjacent pieces paints a single box. Rects whose vertical overlap is below half the smaller
 * height are never merged (different lines).
 */
export function mergeRects(rects: Rect[], tol = 0.5): Rect[] {
  const rs = rects.map((r) => [...r] as Rect).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const out: Rect[] = [];
  for (const r of rs) {
    let merged = false;
    for (const o of out) {
      const vov = Math.min(o[3], r[3]) - Math.max(o[1], r[1]);
      const minH = Math.min(o[3] - o[1], r[3] - r[1]);
      if (vov < 0.5 * minH) continue;
      if (r[0] <= o[2] + tol && r[2] >= o[0] - tol) {
        o[0] = Math.min(o[0], r[0]);
        o[1] = Math.min(o[1], r[1]);
        o[2] = Math.max(o[2], r[2]);
        o[3] = Math.max(o[3], r[3]);
        merged = true;
        break;
      }
    }
    if (!merged) out.push(r);
  }
  return out;
}

/**
 * Text index of the character under point (x, y) in user space, or -1. Used by a custom transparent selection layer
 * (pointer -> character -> span), instead of a DOM text layer. `slack` widens every line vertically.
 */
export function hitTest(g: PageGeometry, x: number, y: number, slack = 0): number {
  const n = g.charLine.length;
  let best = -1,
    bestDist = Infinity;
  for (let i = 0; i < n; i++) {
    const l = g.charLine[i];
    if (l < 0) continue;
    const o = l * LINE_STRIDE;
    const rx = x - g.lines[o],
      ry = y - g.lines[o + 1];
    const dx = g.lines[o + 2],
      dy = g.lines[o + 3];
    const u = rx * dx + ry * dy,
      v = -rx * dy + ry * dx;
    if (v < g.lines[o + 4] - slack || v > g.lines[o + 5] + slack) continue;
    const u0 = g.charU[2 * i],
      u1 = g.charU[2 * i + 1];
    if (u >= u0 && u <= u1) return i;
    const d = u < u0 ? u0 - u : u - u1;
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return bestDist <= 2 + slack ? best : -1;
}

/** Approximate retained size of a PageGeometry in bytes (text as UTF-16 + typed arrays). */
export function geometryBytes(g: PageGeometry): number {
  return g.text.length * 2 + g.charLine.byteLength + g.charU.byteLength + g.lines.byteLength;
}
