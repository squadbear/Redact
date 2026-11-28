// PDFium text page -> engine-neutral RawLine[] (pagetext.ts) -> page text + PageGeometry, plus image coverage for the
// OCR hint (ExtractedPage).
//
// PDFium facts this code depends on (each produced a wrong result on the corpus before it was handled):
//  - The loose character box is the font bounding box: about 20% taller than the glyph cell, reaching into the
//    neighbouring lines of dense text. Vertical extent therefore comes from the font's ascent / descent
//    (FPDFFont_GetAscent/GetDescent at size 1) times the em height of the character matrix.
//  - FPDFText_GetFontSize is the Tf operand without the text matrix: for "1 Tf" with a scaled Tm it returns 1. The em
//    height used for every threshold is Tf × the matrix's height perpendicular to the baseline.
//  - Slanted text: the loose box is the upright bounding box of a rotated glyph cell, so its projection on the
//    baseline is too wide. The advance is recovered from the box size: adv = (W·c − H·s) / (c² − s²), with a
//    fallback near 45°, starting at the glyph origin.
//  - A hyphen that ends a line arrives as U+0002. Generated characters (FPDFText_IsGenerated): spaces mark word
//    gaps; PDFium's generated line breaks are ignored: lines are formed here (`LineRule`).
//  - There is no paragraph (block) structure. After lines are formed and merged, assignParagraphs
//    (../paragraphs.ts) decides the blocks, which is where buildPageText emits "\n\n" for the detection model. Both
//    rules are this project's own, tuned on its ground truth (the corpus and the LaTeX fixtures).
//  - A ligature's components ("ffl" -> f, f, l) arrive as separate characters with the ligature glyph's origin and
//    box: they become one glyph entry.
//  - A character drawn again over itself, slightly shifted ("fake bold"), is reported once by PDFium's text page
//    already (tests/unit/paragraphs.test.ts).
//  - PDFium's text page sorts the text objects of one line by position. Boxed form fields (one digit per object,
//    drawn out of order) therefore arrive in order and would read "4 4 0 5 ..."; splitCombRuns marks such runs.
// Speed: per-character calls dominate. Font metrics, matrix and size are read once per text object (constant
// within one), and the raw WASM exports are used (no ccall conversion): about 4 ms per page.
import type { Matrix, PageGeometry, Rect } from "../geometry.ts";
import { type BuildOptions, buildPageText, mergeBaselineLines, mergeCombRuns, type RawLine } from "../pagetext.ts";
import { assignParagraphs, DEFAULT_PARAGRAPH_RULE, type ParagraphRule } from "../paragraphs.ts";
import { pageBox } from "./document.ts";
import { PAGEOBJ, type Pdfium } from "./runtime.ts";

/** One page as extraction stores it: geometry, page text and the OCR hint. */
export interface ExtractedPage {
  geom: PageGeometry;
  /** CropBox ∩ MediaBox in PDF user space. */
  box: Rect;
  /** /Rotate (0, 90, 180, 270). */
  rotate: number;
  /** Fraction of the page area covered by images. */
  imageCoverage: number;
  images: number;
  /** Little or no text but images: the page needs OCR before PII detection. */
  needsOcr: boolean;
}

export const OCR_MIN_CHARS = 25;
export const OCR_MIN_IMAGE_COVERAGE = 0.25;

/**
 * When a glyph continues the current line: same direction, and its origin close to the pen position (the end of the
 * previous glyph's advance) across the baseline and along it. Lengths in em of the glyph. Within wide ranges these
 * values do not change the corpus text (across 0.2-0.8 em, ahead 0.5 em to unlimited, back 0.1-4 em); `across` is
 * set by probes: a superscript raised by 0.64 of its own size needs at least 0.7, and lines are at least 1 em apart.
 */
export interface LineRule {
  /** Largest offset across the baseline: superscripts and subscripts stay on their line, the next line does not. */
  across: number;
  /** Largest jump ahead of the pen along the baseline (wider gaps on one baseline are joined by mergeBaselineLines). */
  ahead: number;
  /** Largest step back behind the pen along the baseline (kerning, accents drawn over the previous letter). */
  back: number;
  /** Treat PDFium's generated spaces as word gaps (they mark gaps PDFium judged to be spaces). */
  generatedSpaces: boolean;
}

export const DEFAULT_LINE_RULE: LineRule = {
  across: 0.75,
  ahead: 2,
  back: 1,
  generatedSpaces: true,
};

export interface PageLinesOptions {
  /** Apply mergeCombRuns + mergeBaselineLines, then assignParagraphs (default true). */
  merge?: boolean;
  line?: Partial<LineRule>;
  paragraph?: Partial<ParagraphRule>;
}

interface Run {
  ox: number;
  oy: number;
  dx: number;
  dy: number;
  vMin: number;
  vMax: number;
  chars: string[];
  u: number[];
  /** Per glyph: its text object holds no other glyph (boxed form fields draw one digit per object). */
  iso: boolean[];
  size: number;
}

/** A run of at least this many single-glyph text objects... */
const COMB_MIN_RUN = 3;
/** ...each at least this far (em) from the previous glyph and at most COMB_MAX_STEP em from its start... */
const COMB_MIN_GAP = 0.3;
const COMB_MAX_STEP = 3;

/**
 * Boxed ("comb") form fields: one digit per text object, often drawn out of order. Read in content order they give
 * one line per digit, which mergeCombRuns joins. PDFium's text page sorts objects of one line by position, so
 * the digits arrive in order and, being 0.5-1 em apart, would form one line with a space between every digit. This
 * cuts such runs out of a line and marks them with their pitch, which buildPageText joins without spaces.
 */
function splitCombRuns(run: Run, out: RawLine[]): void {
  const base = {
    ox: run.ox,
    oy: run.oy,
    dx: run.dx,
    dy: run.dy,
    vMin: run.vMin,
    vMax: run.vMax,
    block: 0,
    size: run.size,
  };
  const glyphs: number[] = []; // indices of non-space glyphs
  for (let k = 0; k < run.chars.length; k++) if (run.chars[k] !== " ") glyphs.push(k);
  const em = run.size || 1;
  const pieces: { from: number; to: number; pitch?: number }[] = []; // [from, to) in glyph-list indices
  let from = 0;
  for (let a = 0; a < glyphs.length; ) {
    let b = a;
    if (run.iso[glyphs[a]]) {
      while (b + 1 < glyphs.length && run.iso[glyphs[b + 1]]) {
        const p = glyphs[b],
          q = glyphs[b + 1];
        const gap = run.u[2 * q] - run.u[2 * p + 1],
          step = run.u[2 * q] - run.u[2 * p];
        if (gap < COMB_MIN_GAP * em || step > COMB_MAX_STEP * em) break;
        b++;
      }
    }
    if (b - a + 1 >= COMB_MIN_RUN) {
      if (a > from) pieces.push({ from, to: a });
      let pitch = Infinity;
      for (let k = a + 1; k <= b; k++) pitch = Math.min(pitch, run.u[2 * glyphs[k]] - run.u[2 * glyphs[k - 1]]);
      pieces.push({ from: a, to: b + 1, pitch });
      from = b + 1;
    }
    a = b + 1;
  }
  if (!pieces.length) {
    out.push({ ...base, chars: run.chars, u: Float32Array.from(run.u) });
    return;
  }
  if (from < glyphs.length) pieces.push({ from, to: glyphs.length });
  for (const pc of pieces) {
    // a comb piece keeps glyphs only; other pieces keep their spaces (from the first glyph to the last)
    const first = glyphs[pc.from],
      last = glyphs[pc.to - 1];
    const chars: string[] = [];
    const u: number[] = [];
    for (let k = first; k <= last; k++) {
      if (pc.pitch !== undefined && run.chars[k] === " ") continue;
      chars.push(run.chars[k]);
      u.push(run.u[2 * k], run.u[2 * k + 1]);
    }
    out.push({ ...base, chars, u: Float32Array.from(u), ...(pc.pitch !== undefined ? { pitch: pc.pitch } : {}) });
  }
}

/** Text object state read once per object. */
interface ObjInfo {
  dx: number;
  dy: number;
  /** Em height in user space (Tf × matrix height perpendicular to the baseline). */
  em: number;
  /** Font ascent / descent in user space relative to the baseline; valid when `metrics` (else the loose box is used). */
  hi: number;
  lo: number;
  metrics: boolean;
}

function objectInfo(pdfium: Pdfium, tp: number, i: number, obj: number): ObjInfo {
  const x = pdfium.x;
  const o = pdfium.out;
  const tf = x.FPDFText_GetFontSize(tp, i) || 1;
  let a = 1,
    b = 0,
    c = 0,
    d = 1;
  if (x.FPDFText_GetMatrix(tp, i, o)) {
    const f = pdfium.heap().f32;
    const q = o >> 2;
    a = f[q];
    b = f[q + 1];
    c = f[q + 2];
    d = f[q + 3];
  }
  const len = Math.hypot(a, b);
  let dx = 1,
    dy = 0,
    h = Math.hypot(c, d);
  if (len > 1e-9) {
    dx = a / len;
    dy = b / len;
    // height of the glyph cell perpendicular to the baseline (equals hypot(c, d) unless the matrix is skewed)
    h = Math.abs(a * d - b * c) / len;
  }
  const em = tf * (h > 1e-9 ? h : 1);
  const info: ObjInfo = { dx, dy, em, hi: 0, lo: 0, metrics: false };
  const font = obj ? x.FPDFTextObj_GetFont(obj) : 0;
  if (font && x.FPDFFont_GetAscent(font, 1, o) && x.FPDFFont_GetDescent(font, 1, o + 4)) {
    const f = pdfium.heap().f32;
    const asc = f[o >> 2],
      desc = f[(o >> 2) + 1];
    // fonts with broken descriptors report 0 or absurd values: fall back to the loose box then
    if (asc > 0.3 && asc < 1.4 && desc <= 0 && desc > -0.7) {
      info.hi = asc * em;
      info.lo = desc * em;
      info.metrics = true;
    }
  }
  return info;
}

/** PDFium text page of an open page -> RawLine[] in PDF user space. */
export function pageLines(
  pdfium: Pdfium,
  page: number,
  opts: PageLinesOptions = {},
): { lines: RawLine[]; imageCoverage: number; images: number } {
  const x = pdfium.x;
  const rule = { ...DEFAULT_LINE_RULE, ...opts.line };
  const tp = x.FPDFText_LoadPage(page);
  const lines: RawLine[] = [];
  try {
    if (tp) collectLines(pdfium, tp, rule, lines);
  } finally {
    if (tp) x.FPDFText_ClosePage(tp);
  }
  const { coverage, images } = imageCoverage(pdfium, page);
  return {
    lines:
      opts.merge === false
        ? lines
        : assignParagraphs(mergeBaselineLines(mergeCombRuns(lines)), { ...DEFAULT_PARAGRAPH_RULE, ...opts.paragraph }),
    imageCoverage: coverage,
    images,
  };
}

function collectLines(pdfium: Pdfium, tp: number, rule: LineRule, lines: RawLine[]): void {
  const x = pdfium.x;
  const o = pdfium.out;
  const n = x.FPDFText_CountChars(tp);
  let cur: Run | null = null;
  let pendingSpace = false;
  let infoObj = -1;
  let info: ObjInfo | null = null;
  // pen: end of the previous character's advance
  let penX = 0,
    penY = 0;
  // previous character: object, origin and loose-box edges (ligature components)
  let prevObj = 0,
    prevX = 0,
    prevY = 0,
    prevL = 0,
    prevR = 0;

  const close = () => {
    if (cur?.chars.length) splitCombRuns(cur, lines);
    cur = null;
  };

  // pre-pass: text object of every character (0 for generated ones) and glyphs per object
  const objs = new Int32Array(n);
  const glyphsPerObj = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    if (x.FPDFText_IsGenerated(tp, i) === 1) continue;
    const obj = x.FPDFText_GetTextObject(tp, i) || -1; // -1: a real character without an object (0 means generated)
    objs[i] = obj;
    glyphsPerObj.set(obj, (glyphsPerObj.get(obj) ?? 0) + 1);
  }

  for (let i = 0; i < n; i++) {
    const code = x.FPDFText_GetUnicode(tp, i);
    if (!objs[i]) {
      // PDFium's own line breaks are ignored (the rule below decides); its generated spaces mark word gaps
      if (code !== 13 && code !== 10 && rule.generatedSpaces) pendingSpace = true;
      continue;
    }
    if (code === 0 || code === 0xfffe || code === 0xffff) continue;
    if (!x.FPDFText_GetCharOrigin(tp, i, o, o + 8)) continue;
    let h = pdfium.heap();
    const px = h.f64[o >> 3],
      py = h.f64[(o >> 3) + 1];
    if (!x.FPDFText_GetLooseCharBox(tp, i, o + 16)) continue;
    h = pdfium.heap();
    const q = (o + 16) >> 2;
    const l = h.f32[q],
      t = h.f32[q + 1],
      r = h.f32[q + 2],
      b = h.f32[q + 3];
    // PDFium reports a hyphen that ends a line as U+0002; the page-text builder decides what to do with it
    let ch = code === 2 ? "-" : String.fromCodePoint(code);
    if (x.FPDFText_HasUnicodeMapError(tp, i) === 1) ch = "\uFFFD";
    const obj = objs[i];
    if (obj !== infoObj || !info) {
      infoObj = obj;
      info = objectInfo(pdfium, tp, i, Math.max(obj, 0)); // -1 (no object) reads no font
    }
    const { dx, dy, em: size } = info;
    const slanted = Math.abs(dy) > 0.02 && Math.abs(dx) > 0.02;
    if (
      cur &&
      obj === prevObj &&
      Math.abs(px - prevX) < 0.01 &&
      Math.abs(py - prevY) < 0.01 &&
      l === prevL &&
      r === prevR
    ) {
      // a ligature's components ("ffl" -> f, f, l) share the glyph's origin and box: one glyph entry, whose advance
      // buildPageText splits between the code units
      const cc = cur as Run;
      cc.chars[cc.chars.length - 1] += ch;
      continue;
    }
    prevObj = obj;
    prevX = px;
    prevY = py;
    prevL = l;
    prevR = r;

    // advance of this character along its baseline: the loose box spans origin .. origin + advance (upright text);
    // slanted text: recovered from the upright box (see the file header)
    let adv: number;
    if (slanted) {
      const cs = Math.abs(dx),
        sn = Math.abs(dy),
        W = r - l,
        H = Math.abs(t - b);
      const det = cs * cs - sn * sn;
      const hEst = info.metrics ? info.hi - info.lo : 1.2 * size;
      adv = Math.abs(det) > 0.2 ? (W * cs - H * sn) / det : (W + H) / (cs + sn) - hEst;
      if (!(adv > 0)) adv = 0.5 * size;
    } else {
      let hi = -Infinity;
      for (let k = 0; k < 4; k++) {
        const pu = ((k & 1 ? r : l) - px) * dx + ((k & 2 ? t : b) - py) * dy;
        if (pu > hi) hi = pu;
      }
      adv = Math.max(0, hi);
    }

    // does this glyph continue the current line? (same direction, origin close to the pen)
    let newLine = true;
    if (cur && cur.dx * dx + cur.dy * dy > 0.999) {
      const ddx = px - penX,
        ddy = py - penY;
      const along = (dx * ddx + dy * ddy) / size;
      const across = (-dy * ddx + dx * ddy) / size;
      newLine = !(Math.abs(across) <= rule.across && along <= rule.ahead && along >= -rule.back);
    }
    if (newLine) {
      close();
      cur = { ox: px, oy: py, dx, dy, vMin: 0, vMax: 0, chars: [], u: [], iso: [], size };
      pendingSpace = false;
    }
    const c: Run = cur as unknown as Run;

    // extent of the glyph along the line (and across it when the font has no usable metrics)
    const ou = (px - c.ox) * c.dx + (py - c.oy) * c.dy;
    const ov = -(px - c.ox) * c.dy + (py - c.oy) * c.dx;
    let u0 = Infinity,
      u1 = -Infinity;
    if (slanted) {
      u0 = ou;
      u1 = ou + adv;
    } else {
      for (let k = 0; k < 4; k++) {
        const ex = (k & 1 ? r : l) - c.ox,
          ey = (k & 2 ? t : b) - c.oy;
        const pu = ex * c.dx + ey * c.dy;
        if (pu < u0) u0 = pu;
        if (pu > u1) u1 = pu;
        if (!info.metrics) {
          const pv = -ex * c.dy + ey * c.dx;
          if (pv < c.vMin) c.vMin = pv;
          if (pv > c.vMax) c.vMax = pv;
        }
      }
    }
    if (info.metrics) {
      if (ov + info.lo < c.vMin) c.vMin = ov + info.lo;
      if (ov + info.hi > c.vMax) c.vMax = ov + info.hi;
    } else if (slanted) {
      const hEst = 1.2 * size;
      c.vMin = Math.min(c.vMin, ov - 0.25 * hEst);
      c.vMax = Math.max(c.vMax, ov + 0.75 * hEst);
    }
    if (pendingSpace && c.chars.length) {
      const e = c.u[c.u.length - 1];
      c.chars.push(" ");
      c.u.push(e, Math.max(e, u0));
      c.iso.push(false);
    }
    pendingSpace = false;
    c.chars.push(ch);
    c.u.push(u0, u1);
    c.iso.push(obj > 0 && glyphsPerObj.get(obj) === 1);
    if (size > c.size) c.size = size;
    penX = px + dx * adv;
    penY = py + dy * adv;
  }
  close();
}

/** Affine product: first `a`, then `b` (row-vector convention, as PDF). */
function mul(a: Matrix, b: Matrix): Matrix {
  return [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4],
    a[4] * b[1] + a[5] * b[3] + b[5],
  ];
}

/** Bounds of a page object in page user space. Objects inside a form report bounds in the form's space. */
export function objectBounds(
  pdfium: Pdfium,
  obj: number,
  toPage: Matrix | null,
): [number, number, number, number] | null {
  const o = pdfium.out;
  if (!pdfium.x.FPDFPageObj_GetBounds(obj, o, o + 4, o + 8, o + 12)) return null;
  const f = pdfium.heap().f32;
  const q = o >> 2;
  const l = f[q],
    b = f[q + 1],
    r = f[q + 2],
    t = f[q + 3];
  if (!toPage) return [l, b, r, t];
  const xs: number[] = [],
    ys: number[] = [];
  for (const [px, py] of [
    [l, b],
    [r, b],
    [l, t],
    [r, t],
  ]) {
    xs.push(toPage[0] * px + toPage[2] * py + toPage[4]);
    ys.push(toPage[1] * px + toPage[3] * py + toPage[5]);
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Matrix of a form object (its cm combined with the form's /Matrix): form space -> containing space. */
export function formMatrix(pdfium: Pdfium, formObj: number): Matrix {
  const o = pdfium.out;
  if (!pdfium.x.FPDFPageObj_GetMatrix(formObj, o)) return [1, 0, 0, 1, 0, 0];
  const f = pdfium.heap().f32;
  const q = o >> 2;
  return [f[q], f[q + 1], f[q + 2], f[q + 3], f[q + 4], f[q + 5]];
}

/** Visits every page object, descending into form XObjects; `toPage` maps the object's space to page space. */
export function walkObjects(
  pdfium: Pdfium,
  page: number,
  visit: (obj: number, type: number, toPage: Matrix | null, parentForm: number) => void,
  maxDepth = 8,
): void {
  const x = pdfium.x;
  const walk = (parent: number, toPage: Matrix | null, depth: number) => {
    const n = parent ? x.FPDFFormObj_CountObjects(parent) : x.FPDFPage_CountObjects(page);
    for (let i = 0; i < n; i++) {
      const obj = parent ? x.FPDFFormObj_GetObject(parent, i) : x.FPDFPage_GetObject(page, i);
      if (!obj) continue;
      const type = x.FPDFPageObj_GetType(obj);
      visit(obj, type, toPage, parent);
      if (type === PAGEOBJ.FORM && depth < maxDepth) {
        const fm = formMatrix(pdfium, obj);
        walk(obj, toPage ? mul(fm, toPage) : fm, depth + 1);
      }
    }
  };
  walk(0, null, 0);
}

/** Share of the page box covered by images (sum of image bounds, capped at 1), and the number of images. */
export function imageCoverage(pdfium: Pdfium, page: number): { coverage: number; images: number } {
  let images = 0,
    area = 0;
  walkObjects(pdfium, page, (obj, type, toPage) => {
    if (type !== PAGEOBJ.IMAGE) return;
    images++;
    const r = objectBounds(pdfium, obj, toPage);
    if (r) area += Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]);
  });
  const { box } = pageBox(pdfium, page);
  const pageArea = (box[2] - box[0]) * (box[3] - box[1]) || 1;
  return { coverage: Math.min(1, area / pageArea), images };
}

/** Text + geometry + OCR flag of one open page. */
export function extractPage(
  pdfium: Pdfium,
  page: number,
  opts: BuildOptions & { line?: Partial<LineRule>; paragraph?: Partial<ParagraphRule> } = {},
): ExtractedPage {
  const r = pageLines(pdfium, page, { line: opts.line, paragraph: opts.paragraph });
  const geom = buildPageText(r.lines, opts);
  const { box, rotate } = pageBox(pdfium, page);
  const nonWs = geom.text.replace(/\s+/g, "").length;
  return {
    geom,
    box,
    rotate,
    imageCoverage: r.imageCoverage,
    images: r.images,
    needsOcr: nonWs < OCR_MIN_CHARS && r.imageCoverage >= OCR_MIN_IMAGE_COVERAGE,
  };
}
