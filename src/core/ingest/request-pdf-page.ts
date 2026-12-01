import { type Rect, rectArea, rectIntersect } from "../pdf/geometry.ts";
import { pageBox } from "../pdf/pdfium/document.ts";
import { ANNOT, PAGEOBJ, type Pdfium } from "../pdf/pdfium/runtime.ts";
import { objectBounds } from "../pdf/pdfium/text.ts";

type Color = [number, number, number, number];

function colorOf(engine: Pdfium, obj: number, stroke = false): Color | undefined {
  const o = engine.out;
  const read = stroke ? engine.x.FPDFPageObj_GetStrokeColor : engine.x.FPDFPageObj_GetFillColor;
  if (!read(obj, o, o + 4, o + 8, o + 12)) return;
  const u = engine.heap().u32.subarray(o >> 2, (o >> 2) + 4);
  return [u[0], u[1], u[2], u[3]];
}

const luminance = ([r, g, b]: Color) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const contains = (outer: Rect, inner: Rect) =>
  inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];

/** Recognize exactly one axis-aligned rectangle. A rectangular bounding box around a curved or self-intersecting
 * clipping path would also admit glyphs in a hole. */
function rectangle(engine: Pdfium, count: number, segment: (i: number) => number): Rect | undefined {
  if (count !== 4 && count !== 5) return;
  const { x, out: o } = engine;
  const points: number[][] = [];
  for (let j = 0; j < count; j++) {
    const seg = segment(j);
    if (!seg || x.FPDFPathSegment_GetType(seg) !== (j === 0 ? 2 : 0) || !x.FPDFPathSegment_GetPoint(seg, o, o + 4))
      return;
    if (Boolean(x.FPDFPathSegment_GetClose(seg)) !== (j === count - 1)) return;
    const f = engine.heap().f32;
    points.push([f[o >> 2], f[(o >> 2) + 1]]);
  }
  if (count === 5) {
    const last = points.pop()!;
    if (last[0] !== points[0][0] || last[1] !== points[0][1]) return;
  }
  const [a, b, c, d] = points;
  if (
    !(
      (a[0] === b[0] && b[1] === c[1] && c[0] === d[0] && d[1] === a[1]) ||
      (a[1] === b[1] && b[0] === c[0] && c[1] === d[1] && d[0] === a[0])
    )
  )
    return;
  return [Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.max(a[0], c[0]), Math.max(a[1], c[1])];
}

/** Tight ink bounds for meaningful, individually mapped glyphs. Loaded only on pages where
 * a layout clip trims a glyph overhang or adjacent text objects touch.
 */
function glyphBoxes(engine: Pdfium, tp: number): Map<number, Rect[]> {
  const { x, out: o } = engine;
  const byObject = new Map<number, Rect[]>();
  if (!tp) return byObject;
  for (let i = 0; i < x.FPDFText_CountChars(tp); i++) {
    if (x.FPDFText_IsGenerated(tp, i) === 1) continue;
    const point = x.FPDFText_GetUnicode(tp, i);
    if (point > 0 && point <= 0x10ffff && /^\s$/u.test(String.fromCodePoint(point))) continue;
    const obj = x.FPDFText_GetTextObject(tp, i);
    if (!obj) continue;
    let boxes = byObject.get(obj);
    if (!boxes) byObject.set(obj, (boxes = []));
    if (x.FPDFText_GetCharBox(tp, i, o, o + 8, o + 16, o + 24)) {
      const [left, right, bottom, top] = engine.heap().f64.slice(o >> 3, (o >> 3) + 4);
      boxes.push([left, bottom, right, top]);
    } else boxes.push([0, 0, 0, 0]);
  }
  return byObject;
}

type Ink = (obj: number) => Rect[];
function insideClip(engine: Pdfium, obj: number, box: Rect, ink: Ink): boolean {
  const x = engine.x;
  const clip = x.FPDFPageObj_GetClipPath(obj);
  if (!clip) return true;
  const count = x.FPDFClipPath_CountPaths(clip);
  // PDFium returns -1 for an object's empty clip-path handle.
  for (let i = 0; i < count; i++) {
    const r = rectangle(engine, x.FPDFClipPath_CountPathSegments(clip, i), (j) =>
      x.FPDFClipPath_GetPathSegment(clip, i, j),
    );
    if (!r) return false;
    if (contains(r, box)) continue;
    // Page-layout programs trim tiny serif overhangs at column edges. Require at least 80% of each
    // glyph's ink box inside the rectangle, and cap the absolute horizontal loss at one CSS pixel (0.75 pt).
    const glyphs = ink(obj);
    if (
      !glyphs.length ||
      glyphs.some((g) => {
        if (!rectArea(g)) return true;
        if (contains(r, g)) return false;
        const overlap = rectIntersect(r, g),
          width = g[2] - g[0];
        return (
          overlap[1] !== g[1] || overlap[3] !== g[3] || overlap[2] - overlap[0] < width - Math.min(0.75, 0.2 * width)
        );
      })
    )
      return false;
  }
  return true;
}

interface Paint {
  index: number;
  obj: number;
  box: Rect;
  text?: Color;
  fill?: Color;
  stroke?: Color;
  /** Interior unaffected by a rectangular path's stroke, in page coordinates. */
  interior?: Rect;
  path?: boolean;
}

function paintPath(engine: Pdfium, obj: number, paint: Paint) {
  const { x, out: o } = engine;
  if (x.FPDFPageObj_HasTransparency(obj) || !x.FPDFPath_GetDrawMode(obj, o, o + 4)) return;
  const [fill, stroke] = engine.heap().i32.slice(o >> 2, (o >> 2) + 2);
  if (fill) {
    paint.fill = colorOf(engine, obj);
    if (paint.fill?.[3] !== 255) return;
  }
  if (stroke) {
    paint.stroke = colorOf(engine, obj, true);
    if (paint.stroke?.[3] !== 255) return;
    const r = rectangle(engine, x.FPDFPath_CountSegments(obj), (i) => x.FPDFPath_GetPathSegment(obj, i));
    if (r && x.FPDFPageObj_GetMatrix(obj, o)) {
      const [a, b, c, d, e, f] = engine.heap().f32.slice(o >> 2, (o >> 2) + 6);
      if (!b && !c && x.FPDFPageObj_GetStrokeWidth(obj, o)) {
        const w = engine.heap().f32[o >> 2];
        // A conservative inset (one full stroke width) also accounts for a hairline border.
        const xs = [a * r[0] + e, a * r[2] + e].sort((l, r) => l - r),
          ys = [d * r[1] + f, d * r[3] + f].sort((l, r) => l - r);
        const dx = Math.max(1, Math.abs(a * w)),
          dy = Math.max(1, Math.abs(d * w));
        paint.interior = [xs[0] + dx, ys[0] + dy, xs[1] - dx, ys[1] - dy];
      }
    }
  }
  paint.path = true;
}

/** Compare candidates in vertical bands. Bounding boxes of adjacent letters can overlap slightly because of
 * kerning and glyph overhangs. Substantial text overprint and anything painted on top of the text stay excluded. */
function overlapReason(boxes: Paint[], ink: Ink): string | undefined {
  boxes.sort((a, b) => a.box[1] - b.box[1]);
  let active: Paint[] = [];
  let comparisons = 0;
  for (const current of boxes) {
    comparisons += active.length;
    if (comparisons > 250_000) return "complex page artwork";
    active = active.filter((p) => p.box[3] > current.box[1]);
    for (const other of active) {
      if (!current.text && !other.text) continue;
      const overlap = rectIntersect(current.box, other.box);
      if (rectArea(overlap) === 0) continue;
      if (current.text && other.text) {
        // Disallow a hidden character inside a long run even when the two *objects* overlap only a little.
        const width = overlap[2] - overlap[0];
        if (width > 1.5) return "overlapping text";
        for (const text of [current, other]) {
          const glyphs = ink(text.obj);
          if (
            !glyphs.length ||
            glyphs.some((g) => {
              const q = rectIntersect(g, overlap);
              return !rectArea(g) || (rectArea(q) > 0 && q[2] - q[0] > 0.4 * (g[2] - g[0]));
            })
          )
            return "overlapping text";
        }
        continue;
      }
      const text = current.text ? current : other;
      const art = current.text ? other : current;
      const strokeOverlaps = art.stroke && !(art.interior && contains(art.interior, text.box));
      const paintsHere = art.fill || strokeOverlaps;
      if (art.path && !paintsHere) continue;
      const fg = luminance(text.text!);
      if (
        art.index > text.index ||
        !art.path ||
        (art.fill && Math.abs(fg - luminance(art.fill)) < 65) ||
        (strokeOverlaps && art.stroke && Math.abs(fg - luminance(art.stroke)) < 65)
      )
        return "artwork covering text or its background";
    }
    active.push(current);
  }
}

/** Select text pages whose paint order and visibility we can account for. The full workspace still displays
 * unsupported pages, and a request can explain why its text copy omitted them. */
export function requestPageExclusion(engine: Pdfium, page: number): string | undefined {
  const { x, out: o } = engine;
  for (let i = 0; i < x.FPDFPage_GetAnnotCount(page); i++) {
    const annot = x.FPDFPage_GetAnnot(page, i);
    try {
      if (
        !annot ||
        x.FPDFAnnot_GetSubtype(annot) !== ANNOT.LINK ||
        engine.m.FPDFAnnot_HasKey(annot, "AP") ||
        engine.m.FPDFAnnot_HasKey(annot, "BS")
      )
        return "annotations";
      if (x.FPDFAnnot_GetBorder(annot, o, o + 4, o + 8) && engine.heap().f32[(o + 8) >> 2] > 0)
        return "annotations with visible borders";
    } finally {
      if (annot) x.FPDFPage_CloseAnnot(annot);
    }
  }
  const crop = pageBox(engine, page).box;
  const boxes: Paint[] = [];
  let tp = 0;
  let glyphs: Map<number, Rect[]> | undefined;
  const ink: Ink = (obj) => {
    tp ||= x.FPDFText_LoadPage(page);
    glyphs ??= glyphBoxes(engine, tp);
    return glyphs.get(obj) ?? [];
  };
  try {
    for (let i = 0; i < x.FPDFPage_CountObjects(page); i++) {
      const obj = x.FPDFPage_GetObject(page, i),
        type = x.FPDFPageObj_GetType(obj);
      const box = objectBounds(engine, obj, null);
      if (!box?.every(Number.isFinite) || type === PAGEOBJ.FORM || type === PAGEOBJ.UNKNOWN)
        return "complex page content";
      if (!x.FPDFPageObj_GetIsActive(obj, o) || !engine.heap().i32[o >> 2]) return "inactive page content or layers";
      const paint: Paint = { index: i, obj, box };
      if (type !== PAGEOBJ.TEXT) {
        if (type === PAGEOBJ.PATH) paintPath(engine, obj, paint);
        boxes.push(paint);
        continue;
      }
      for (let m = 0; m < x.FPDFPageObj_CountMarks(obj); m++) {
        const mark = x.FPDFPageObj_GetMark(obj, m);
        const name = engine.readWide((buf, len) =>
          x.FPDFPageObjMark_GetName(mark, buf, len, o) ? engine.heap().u32[o >> 2] : 0,
        );
        if (!name || name === "OC") return "optional or unknown text layers";
        if (engine.m.FPDFPageObjMark_GetParamValueType(mark, "ActualText") !== 0) return "alternative extraction text";
      }
      if (!rectArea(box)) {
        // Office/Chromium often paints a separate, zero-ink glyph for a space. Check the actual text before skipping.
        tp ||= x.FPDFText_LoadPage(page);
        if (tp && /^\s+$/u.test(engine.readWide((p, n) => x.FPDFTextObj_GetText(obj, tp, p, n)))) continue;
        return "text with no visible area";
      }
      if (x.FPDFPageObj_HasTransparency(obj)) return "transparent text or blending";
      if (!insideClip(engine, obj, box, ink)) return "clipped text";
      if (x.FPDFTextObj_GetTextRenderMode(obj) !== 0) return "nonstandard text rendering";
      paint.text = colorOf(engine, obj);
      if (!paint.text) return "unsupported text color";
      if (paint.text[3] !== 255 || luminance(paint.text) > 220) return "transparent or very light text";
      if (!contains(crop, box)) return "text outside the page";
      boxes.push(paint);
    }
    return overlapReason(boxes, ink);
  } finally {
    if (tp) x.FPDFText_ClosePage(tp);
  }
}
