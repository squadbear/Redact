// Raster redaction helper: snaps an estimated box outward to the ink of the words it cuts. pdf.js only knows the
// width of whole text items, so per-character boxes are estimates and a box may end inside a glyph; painting that box
// would leave part of the glyph visible. Pure TS (works on RGBA pixel data), used before painting redaction boxes.

export type Box = [number, number, number, number]; // x0, y0, x1, y1 in canvas pixels

/** Reads RGBA pixels of a canvas region (e.g. ctx.getImageData(x, y, w, h).data). */
export type ReadPixels = (x: number, y: number, w: number, h: number) => Uint8ClampedArray;

export interface InkSnapOptions {
  /** Text runs vertically on the canvas (page rotated 90/270). Snap along y instead of x. */
  vertical?: boolean;
  /** Max extension on each side, as a fraction of the box height (line height). Default 0.8. */
  maxExtend?: number;
  /** Blank run that ends a word, as a fraction of the box height. Default 0.15 (min 2 px). */
  wordGap?: number;
  /** A pixel is ink when its luminance is this much below the band background (90th percentile). Default 50. */
  contrast?: number;
}

/**
 * Extends `box` along the text direction so that it ends at a word gap, never shrinking it. From each end it walks
 * outward over ink columns; a run of blank columns at least `wordGap` long stops the walk. Columns are tested over the
 * box's own band (its vertical extent for horizontal text).
 */
export function inkSnap(read: ReadPixels, box: Box, canvasW: number, canvasH: number, opts: InkSnapOptions = {}): Box {
  const vertical = opts.vertical ?? false;
  const a0 = vertical ? box[1] : box[0],
    a1 = vertical ? box[3] : box[2];
  const b0 = vertical ? box[0] : box[1],
    b1 = vertical ? box[2] : box[3];
  const A = vertical ? canvasH : canvasW,
    Bmax = vertical ? canvasW : canvasH;
  const h = b1 - b0;
  const ext = Math.ceil(h * (opts.maxExtend ?? 0.8));
  const lo = Math.max(0, Math.floor(a0) - ext),
    hi = Math.min(A, Math.ceil(a1) + ext);
  const blo = Math.max(0, Math.floor(b0)),
    bhi = Math.min(Bmax, Math.ceil(b1));
  const n = hi - lo,
    m = bhi - blo;
  if (n <= 0 || m <= 0) return box;
  const data = vertical ? read(blo, lo, m, n) : read(lo, blo, n, m);
  const rowLen = vertical ? m : n;
  const lum = new Uint8Array(n * m);
  for (let k = 0, j = 0; k < lum.length; k++, j += 4)
    lum[k] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
  const hist = new Uint32Array(256);
  for (let k = 0; k < lum.length; k++) hist[lum[k]]++;
  let acc = 0,
    bg = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= 0.9 * lum.length) {
      bg = v;
      break;
    }
  }
  const thr = bg - (opts.contrast ?? 50);
  const ink = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < m; k++) {
      const v = vertical ? lum[i * rowLen + k] : lum[k * rowLen + i];
      if (v < thr) {
        ink[i] = 1;
        break;
      }
    }
  }
  const gap = Math.max(2, Math.round((opts.wordGap ?? 0.15) * h));
  const walk = (start: number, dir: 1 | -1) => {
    let last = -1,
      blank = 0;
    for (let c = start; c >= 0 && c < n; c += dir) {
      if (ink[c]) {
        last = c;
        blank = 0;
      } else if (++blank >= gap) break;
    }
    return last;
  };
  let na0 = a0,
    na1 = a1;
  const after = Math.ceil(a1) - lo;
  if (after >= 0 && after < n) {
    const l = walk(after, 1);
    if (l >= 0) na1 = Math.max(na1, lo + l + 1);
  }
  const before = Math.floor(a0) - lo - 1;
  if (before >= 0 && before < n) {
    const l = walk(before, -1);
    if (l >= 0) na0 = Math.min(na0, lo + l);
  }
  return vertical ? [box[0], na0, box[2], na1] : [na0, box[1], na1, box[3]];
}

/** Adapter for a 2D canvas context. */
export const readFromContext =
  (ctx: { getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } }): ReadPixels =>
  (x, y, w, h) =>
    ctx.getImageData(x, y, w, h).data;
