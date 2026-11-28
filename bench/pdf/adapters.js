// pdf.js adapter: page -> RawLine[] (see src/core/pdf/pagetext.ts) in PDF user space, plus image-coverage info for
// "needs OCR" detection. Used by bench/pdf/worker.js (the PDFium engine has its own, src/core/pdf/pdfium/text.ts).
import { mergeBaselineLines } from "../../src/core/pdf/pagetext.ts";

// ------------------------------------------------------------------------------------------------ pdf.js --------

const measureCache = new Map();
let measureCtx = null;
/** Relative advance widths of `chars` in a generic family (proportional split of a pdf.js item's width). */
function measureWeights(str, family) {
  if (!measureCtx) measureCtx = new OffscreenCanvas(8, 8).getContext("2d");
  const fam = family || "sans-serif";
  const w = new Float64Array(str.length);
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const key = fam + "\u0000" + ch;
    let v = measureCache.get(key);
    if (v === undefined) {
      measureCtx.font = `100px ${fam}`;
      v =
        ch === " "
          ? measureCtx.measureText("a a").width - measureCtx.measureText("aa").width
          : measureCtx.measureText(ch).width;
      if (!(v > 0)) v = 50;
      measureCache.set(key, v);
    }
    w[i] = v;
  }
  return w;
}

/**
 * pdf.js getTextContent() -> RawLine[]. pdf.js only gives item-level geometry (transform + width), so per-char
 * intervals are estimated by splitting the item width: "uniform" (equal per code unit) or "measure" (proportional to
 * glyph widths of the generic family measured with canvas measureText).
 */
export async function pdfjsPageLines(page, { split = "measure", merge = true } = {}) {
  const tc = await page.getTextContent({ includeMarkedContent: false });
  const raw = [];
  let cur = null;
  const finish = () => {
    if (cur && cur.chars.length) raw.push({ ...cur, block: 0, u: Float32Array.from(cur.u) });
    cur = null;
  };
  for (const it of tc.items) {
    if (!("str" in it)) continue;
    const [a, b, c, d, e, f] = it.transform;
    const sx = Math.hypot(a, b) || 1;
    const size = Math.hypot(c, d) || sx;
    const dx = a / sx,
      dy = b / sx;
    if (it.str.length) {
      const st = tc.styles[it.fontName] ?? {};
      const asc = Number.isFinite(st.ascent) && st.ascent > 0 ? st.ascent : 0.8;
      const desc = Number.isFinite(st.descent) && st.descent < 0 ? st.descent : -0.2;
      if (cur) {
        // same line? same direction, baseline within 0.35 em, not jumping backwards
        const rx = e - cur.ox,
          ry = f - cur.oy;
        const pu = rx * cur.dx + ry * cur.dy,
          pv = -rx * cur.dy + ry * cur.dx;
        const lastU = cur.u.length ? cur.u[cur.u.length - 1] : 0;
        if (
          dx * cur.dx + dy * cur.dy < 0.99 ||
          Math.abs(pv) > 0.35 * Math.max(size, cur.size) ||
          pu < lastU - 0.5 * size
        )
          finish();
      }
      if (!cur) cur = { ox: e, oy: f, dx, dy, vMin: desc * size, vMax: asc * size, chars: [], u: [], size };
      const rx = e - cur.ox,
        ry = f - cur.oy;
      const u0 = rx * cur.dx + ry * cur.dy;
      // item.width is the advance along the baseline in user space (horizontal text); for vertical text use height
      const W = it.dir === "ttb" ? it.height : it.width;
      const weights = split === "uniform" ? null : measureWeights(it.str, st.fontFamily);
      let total = 0;
      if (weights) for (const x of weights) total += x;
      let acc = 0;
      for (let i = 0; i < it.str.length; i++) {
        const wi = weights ? (total > 0 ? (weights[i] / total) * W : W / it.str.length) : W / it.str.length;
        cur.chars.push(it.str[i]);
        cur.u.push(u0 + acc, u0 + acc + wi);
        acc += wi;
      }
      cur.vMin = Math.min(cur.vMin, desc * size);
      cur.vMax = Math.max(cur.vMax, asc * size);
      cur.size = Math.max(cur.size, size);
    }
    if (it.hasEOL) finish();
  }
  finish();
  const lines = merge ? mergeBaselineLines(raw) : raw;
  // blocks (paragraph breaks): baseline moved up (new column / region), gap > 1.75 line heights, direction change,
  // or a large jump along the baseline
  let block = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i],
      prev = lines[i - 1];
    if (prev) {
      const rx = line.ox - prev.ox,
        ry = line.oy - prev.oy;
      const along = rx * prev.dx + ry * prev.dy;
      const down = -(-rx * prev.dy + ry * prev.dx);
      const lh = Math.max(prev.size, line.size);
      if (
        line.dx * prev.dx + line.dy * prev.dy < 0.99 ||
        down < 0.3 * lh ||
        down > 1.75 * lh ||
        Math.abs(along) > 20 * lh
      )
        block++;
    }
    line.block = block;
  }
  return { lines, rawLines: raw.length, items: tc.items.length };
}

const IMG_OPS = new Set([
  "paintImageXObject",
  "paintInlineImageXObject",
  "paintImageMaskXObject",
  "paintImageXObjectRepeat",
  "paintInlineImageXObjectGroup",
  "paintSolidColorImageMask",
]);

/** Image coverage of a pdf.js page (fraction of page area) by walking the operator list with a CTM stack. */
export async function pdfjsImageCoverage(pdfjs, page) {
  const OPS = pdfjs.OPS;
  const names = Object.fromEntries(Object.entries(OPS).map(([k, v]) => [v, k]));
  const ol = await page.getOperatorList({ annotationMode: pdfjs.AnnotationMode.DISABLE });
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const mul = (m, n) => [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
  let area = 0,
    count = 0;
  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i],
      args = ol.argsArray[i];
    const name = names[fn];
    if (name === "save") stack.push(ctm);
    else if (name === "restore") ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
    else if (name === "transform") ctm = mul(args, ctm);
    else if (name === "paintFormXObjectBegin") {
      stack.push(ctm);
      if (Array.isArray(args?.[0]) && args[0].length === 6) ctm = mul(args[0], ctm);
    } else if (name === "paintFormXObjectEnd") ctm = stack.pop() ?? [1, 0, 0, 1, 0, 0];
    else if (IMG_OPS.has(name)) {
      count++;
      const pts = [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ].map(([x, y]) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]]);
      const xs = pts.map((p) => p[0]),
        ys = pts.map((p) => p[1]);
      area += (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
    }
  }
  const [x0, y0, x1, y1] = page.view;
  return { imageCoverage: Math.min(1, area / ((x1 - x0) * (y1 - y0))), images: count, ops: ol.fnArray.length };
}
