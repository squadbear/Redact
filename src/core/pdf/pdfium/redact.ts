// True redaction with PDFium, in an opened (and flattened) source document: glyphs and picture pixels under the
// removal quads are removed from the content (EPDFText_RedactInQuads, recursing into form XObjects), area items also
// remove the drawings they mostly cover, whole pages are emptied; then boxes and replacement texts are inserted as
// page objects and the page content is regenerated. Building the output file is output.ts.
//
// Constraints:
//  - EPDFText_RedactInQuads removes a glyph when its tight glyph box intersects a quad's bounding box (touching edges
//    do not count) and removes path objects lying entirely inside a quad. A quad whose bounding box is empty makes the
//    whole call fail, so quads are checked before the call (sanitizeQuad).
//  - Removal quads (`quads`) are not the drawn boxes (`draw`): removal quads are shrunk along the baseline
//    (removalQuads) so that a neighbouring glyph whose box reaches into the mention is kept; drawn boxes are not.
//    PDFium draws no boxes itself (draw_black_boxes = false).
//  - The replacement font is embedded whole (PDFium does not subset). Its bytes must stay allocated until the
//    document is closed; PdfDoc.keep() frees them in close().
import { type PageGeometry, type Quad, type Rect, spanToQuads } from "../geometry.ts";
import type { PdfDoc } from "./document.ts";
import { pageFrame } from "./document.ts";
import type { FontMetrics } from "./font.ts";
import { parseTrueType } from "./font.ts";
import { FPDF_FILLMODE_WINDING, FPDF_FONT_TRUETYPE, PAGEOBJ, PdfEngineError, type Pdfium } from "./runtime.ts";
import { objectBounds, walkObjects } from "./text.ts";

export type RedactStyle = "box" | "label" | "text";

export interface RedactionItem {
  /** 0-based page index. */
  page: number;
  /** Removal quads in PDF user space (removalQuads(); area items: the rectangle itself). */
  quads: Quad[];
  /** Drawn boxes in user space (spanToQuads with padU 0). Defaults to `quads`. */
  draw?: Quad[];
  /** Replacement text drawn into the first box ("[PERSON_NAME]", "Osoba 3"). */
  label?: string;
  /** Overrides RedactOptions.style for this item. */
  style?: RedactStyle;
  /** Redact the whole page: every page object is removed and the page is filled; `quads` may be empty. */
  fullPage?: boolean;
  /**
   * Area redaction (a box the user drew): glyphs and picture pixels under the quads are removed, and drawings: a path
   * or shading whose bounds lie at least AREA_COVER (half) under the area goes (a long table line or a page
   * background that is only touched stays); a form XObject is removed whole only when fully covered, otherwise its
   * contents are judged one by one. Quads are used as given (no removal padding); always drawn as a black box,
   * after the other items of the page, never with a label.
   */
  area?: boolean;
}

/** The bundled replacement font: file bytes (embedded by PDFium) and metrics (label fitting). */
export interface ReplacementFont {
  data: Uint8Array;
  metrics: FontMetrics;
}

export interface RedactOptions {
  /** box: black box; label: dark box + white label; text: white box + black text. Default "label". */
  style?: RedactStyle;
  /** For labels and plain text (needsReplacementFont()); default: the instance's fallback font (createPdfium). */
  font?: ReplacementFont;
  /** Smallest replacement font size before truncating with "…". Default 4 pt. */
  minFontSize?: number;
  /** Called after each redacted page (done, total pages with redactions). */
  onPage?: (done: number, total: number) => void;
  /**
   * Draw boxes and replacement texts (default true). False only for checks of what removal alone leaves behind:
   * an export always draws them.
   */
  drawBoxes?: boolean;
}

/**
 * Removal quads are the drawn boxes shrunk along the baseline at both ends by this fraction of the line height
 * (about 0.13 em: line heights are ascent - descent, about 1.15 em), and by at least REMOVAL_PAD_MIN. PDFium removes a
 * glyph whose tight box touches a quad, and a ")" after a mention ending in "." reaches 1.3 pt into the period's
 * advance at 12 pt, so a fixed 0.5 pt removed it (11 characters on the corpus). Swept on the corpus: 0.12-0.14 em
 * removes nothing extra and leaves no mention character that 0.5 pt removed; 0.16 em starts leaving the ends of
 * mentions (narrow glyphs such as "." in small fonts).
 */
export const REMOVAL_PAD_LINE = 0.113;
export const REMOVAL_PAD_MIN = 0.5;

/** Shrinks a quad (ul, ur, ll, lr) along its baseline by `pad` at both ends. */
function shrinkAlong(q: Quad, pad: number): Quad {
  const w = Math.hypot(q[6] - q[4], q[7] - q[5]) || 1;
  const ux = ((q[6] - q[4]) / w) * pad,
    uy = ((q[7] - q[5]) / w) * pad;
  return [q[0] + ux, q[1] + uy, q[2] - ux, q[3] - uy, q[4] + ux, q[5] + uy, q[6] - ux, q[7] - uy];
}

/** Removal quads for the text span [start, end) of a page: spanToQuads, shrunk as described at REMOVAL_PAD_LINE. */
export function removalQuads(g: PageGeometry, start: number, end: number): Quad[] {
  return spanToQuads(g, start, end).map((q) =>
    shrinkAlong(q, Math.max(REMOVAL_PAD_MIN, REMOVAL_PAD_LINE * Math.hypot(q[0] - q[4], q[1] - q[5]))),
  );
}

/** Share of a drawing's bounds that an area item must cover for the drawing to be removed. */
export const AREA_COVER = 0.5;
/** Fill grey levels (0..255) of the styles. */
const FILL = { box: 0, label: 31, text: 255 } as const;
/** Reserve vertical padding inside the redaction box. */
const MAX_FONT_HEIGHT_RATIO = 0.78;
/** Smallest extent of a removal quad's bounding box; PDFium rejects empty ones. */
const MIN_QUAD_EXTENT = 0.05;

export function loadReplacementFont(data: Uint8Array): ReplacementFont {
  return { data, metrics: parseTrueType(data) };
}

const defaultFonts = new WeakMap<Pdfium, ReplacementFont>();

/** The instance's fallback font (createPdfium `fallbackFont`) as replacement font, parsed once; null without one. */
export function defaultReplacementFont(pdfium: Pdfium): ReplacementFont | null {
  if (!pdfium.fontBytes) return null;
  let f = defaultFonts.get(pdfium);
  if (!f) defaultFonts.set(pdfium, (f = loadReplacementFont(pdfium.fontBytes)));
  return f;
}

/** Does redacting these items draw replacement text (and so need the font)? */
export function needsReplacementFont(items: readonly RedactionItem[], baseStyle: RedactStyle = "label"): boolean {
  return items.some((it) => !it.area && !it.fullPage && it.label && (it.style ?? baseStyle) !== "box");
}

/** Letters without a Unicode decomposition, and the plain letters they fall back to. */
const BASE_LETTER: Record<string, string> = {
  ł: "l",
  Ł: "L",
  đ: "d",
  Đ: "D",
  ø: "o",
  Ø: "O",
  ß: "ss",
  æ: "ae",
  Æ: "AE",
  œ: "oe",
  Œ: "OE",
  ı: "i",
  ħ: "h",
  Ħ: "H",
  ŧ: "t",
  Ŧ: "T",
  þ: "th",
  Þ: "Th",
  ð: "d",
  Ð: "D",
};

/**
 * Text that the font can draw: a character without a glyph becomes its decomposition without accents ("ǻ" -> "a")
 * or its plain letter ("ł" -> "l") when the font has those, otherwise "?". An empty box (".notdef") would look like a
 * rendering fault in a redacted document. The bundled Liberation Sans covers Latin, Greek and Cyrillic, so this only
 * matters for other scripts.
 */
export function drawableText(metrics: FontMetrics, text: string): string {
  const has = (s: string) => [...s].every((b) => metrics.hasGlyph(b.codePointAt(0) ?? 0));
  let out = "";
  for (const ch of text) {
    if (metrics.hasGlyph(ch.codePointAt(0) ?? 0x3f) || /\s/.test(ch)) {
      out += ch;
      continue;
    }
    const base = BASE_LETTER[ch] ?? ch.normalize("NFKD").replace(/\p{M}/gu, "");
    out += base && base !== ch && has(base) ? base : "?";
  }
  return out;
}

/** Font size (and possibly truncated text) so that `text` fits in w×h; null if not even "…" fits. */
export function fitText(
  metrics: FontMetrics,
  text: string,
  w: number,
  h: number,
  minSize = 4,
): { text: string; size: number } | null {
  const adv = (s: string) => {
    let a = 0;
    for (const ch of s) a += metrics.advance(ch.codePointAt(0) ?? 0);
    return a;
  };
  const total = adv(text);
  let size = Math.min(h * MAX_FONT_HEIGHT_RATIO, total > 0 ? (w * 0.96) / total : h);
  if (size >= minSize) return { text, size };
  size = Math.min(minSize, h * MAX_FONT_HEIGHT_RATIO);
  const max = (w * 0.96) / size;
  let acc = adv("…"),
    cut = "";
  if (acc > max) return null;
  for (const ch of text) {
    const g = adv(ch);
    if (acc + g > max) break;
    acc += g;
    cut += ch;
  }
  return { text: cut + "…", size };
}

/** Frame of a user-space quad: origin at lower-left, unit baseline direction (ll -> lr), unit "up" normal, size. */
function quadFrame(q: Quad) {
  const bx = q[6] - q[4],
    by = q[7] - q[5];
  const w = Math.hypot(bx, by) || 1;
  const ux = q[0] - q[4],
    uy = q[1] - q[5];
  const h = Math.hypot(ux, uy) || 1;
  return { ox: q[4], oy: q[5], dx: bx / w, dy: by / w, nx: ux / h, ny: uy / h, w, h };
}

/** Bounding box of a quad. */
function quadRect(q: Quad): Rect {
  return [
    Math.min(q[0], q[2], q[4], q[6]),
    Math.min(q[1], q[3], q[5], q[7]),
    Math.max(q[0], q[2], q[4], q[6]),
    Math.max(q[1], q[3], q[5], q[7]),
  ];
}

/**
 * A removal quad PDFium accepts: finite, with a bounding box of at least MIN_QUAD_EXTENT in both directions (a very
 * narrow glyph shrunk by the padding can collapse to a line). Null for a quad that cannot be repaired.
 */
export function sanitizeQuad(q: Quad): Quad | null {
  if (q.some((v) => !Number.isFinite(v))) return null;
  const [x0, y0, x1, y1] = quadRect(q);
  if (x1 - x0 >= MIN_QUAD_EXTENT && y1 - y0 >= MIN_QUAD_EXTENT) return q;
  const cx = (x0 + x1) / 2,
    cy = (y0 + y1) / 2;
  const hx = Math.max(x1 - x0, MIN_QUAD_EXTENT) / 2,
    hy = Math.max(y1 - y0, MIN_QUAD_EXTENT) / 2;
  return [cx - hx, cy + hy, cx + hx, cy + hy, cx - hx, cy - hy, cx + hx, cy - hy];
}

function insertFill(pdfium: Pdfium, page: number, q: Quad, grey: number): void {
  const x = pdfium.x;
  const path = x.FPDFPageObj_CreateNewPath(q[0], q[1]);
  if (!path) throw new PdfEngineError("memory", "The PDF engine could not create a redaction box.");
  try {
    x.FPDFPath_LineTo(path, q[2], q[3]);
    x.FPDFPath_LineTo(path, q[6], q[7]);
    x.FPDFPath_LineTo(path, q[4], q[5]);
    x.FPDFPath_Close(path);
    x.FPDFPath_SetDrawMode(path, FPDF_FILLMODE_WINDING, 0);
    x.FPDFPageObj_SetFillColor(path, grey, grey, grey, 255);
  } catch (e) {
    x.FPDFPageObj_Destroy(path);
    throw e;
  }
  x.FPDFPage_InsertObject(page, path); // the page owns it from here
}

function insertLabel(
  pdfium: Pdfium,
  doc: PdfDoc,
  page: number,
  font: number,
  metrics: FontMetrics,
  q: Quad,
  label: string,
  grey: number,
  minSize: number,
): boolean {
  const f = quadFrame(q);
  const fitted = fitText(metrics, drawableText(metrics, label), f.w, f.h, minSize);
  if (!fitted) return false;
  const x = pdfium.x;
  // A review token must fit in full. Use spare height to increase its letter height,
  // limiting condensation to 2/3 width and keeping the original horizontal footprint.
  const size = minSize === 0 ? Math.min(f.h * MAX_FONT_HEIGHT_RATIO, fitted.size * 1.5) : fitted.size;
  const scaleX = fitted.size / size;
  const up = (f.h - size) / 2 + size * 0.22;
  const ox = f.ox + f.dx * f.w * 0.02 + f.nx * up,
    oy = f.oy + f.dy * f.w * 0.02 + f.ny * up;
  const obj = x.FPDFPageObj_CreateTextObj(doc.handle, font, size);
  if (!obj) throw new PdfEngineError("memory", "The PDF engine could not create a replacement text.");
  try {
    const ok = pdfium.scoped((s) => x.FPDFText_SetText(obj, s.wide(fitted.text)));
    if (!ok) throw new PdfEngineError("failed", "The PDF engine could not set a replacement text.");
    x.FPDFPageObj_SetFillColor(obj, grey, grey, grey, 255);
    x.FPDFPageObj_Transform(obj, f.dx * scaleX, f.dy * scaleX, f.nx, f.ny, ox, oy);
  } catch (e) {
    x.FPDFPageObj_Destroy(obj);
    throw e;
  }
  x.FPDFPage_InsertObject(page, obj);
  return true;
}

/** Removes every object of an open page (whole-page redaction). */
function removeAllObjects(pdfium: Pdfium, page: number): void {
  const x = pdfium.x;
  for (let i = x.FPDFPage_CountObjects(page) - 1; i >= 0; i--) {
    const obj = x.FPDFPage_GetObject(page, i);
    if (obj && x.FPDFPage_RemoveObject(page, obj)) x.FPDFPageObj_Destroy(obj);
  }
  if (x.FPDFPage_CountObjects(page) !== 0)
    throw new PdfEngineError("failed", "A page could not be emptied for whole-page redaction.");
}

const area = (r: Rect) => Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]);
const covered = (r: Rect, by: readonly Rect[]) => {
  let a = 0;
  for (const b of by)
    a += area([Math.max(r[0], b[0]), Math.max(r[1], b[1]), Math.min(r[2], b[2]), Math.min(r[3], b[3])]);
  return a;
};

/**
 * Area items: removes paths and shadings whose bounds lie at least AREA_COVER under the areas, and form XObjects
 * lying entirely under them, at any depth. Returns the number of removed objects.
 */
function removeCoveredDrawings(pdfium: Pdfium, page: number, areas: readonly Rect[]): number {
  const x = pdfium.x;
  const doomed: { obj: number; parent: number }[] = [];
  const doomedForms = new Set<number>();
  walkObjects(pdfium, page, (obj, type, toPage, parent) => {
    if (parent && doomedForms.has(parent)) {
      doomedForms.add(obj); // inside a form that goes anyway
      return;
    }
    if (type !== PAGEOBJ.PATH && type !== PAGEOBJ.SHADING && type !== PAGEOBJ.FORM) return;
    const r = objectBounds(pdfium, obj, toPage);
    if (!r) return;
    const a = area(r);
    const c =
      a > 0
        ? covered(r, areas) / a
        : areas.some((b) => r[0] >= b[0] && r[2] <= b[2] && r[1] >= b[1] && r[3] <= b[3])
          ? 1
          : 0;
    if (type === PAGEOBJ.FORM ? c >= 0.999 : c >= AREA_COVER) {
      doomed.push({ obj, parent });
      if (type === PAGEOBJ.FORM) doomedForms.add(obj);
    }
  });
  let removed = 0;
  // children before their forms would be wasted work: only remove objects whose parent is not removed itself
  for (const { obj, parent } of doomed) {
    if (parent && doomedForms.has(parent)) continue;
    const ok = parent ? x.FPDFFormObj_RemoveObject(parent, obj) : x.FPDFPage_RemoveObject(page, obj);
    if (!ok) throw new PdfEngineError("failed", "A drawing under an area box could not be removed.");
    x.FPDFPageObj_Destroy(obj);
    removed++;
  }
  return removed;
}

/**
 * Applies redactions to an open document in place (no save). Pages are processed in order; each page with items is
 * loaded once. Returns the number of pages changed and whether the replacement font was embedded.
 */
export function applyRedactions(
  pdfium: Pdfium,
  doc: PdfDoc,
  items: readonly RedactionItem[],
  opts: RedactOptions = {},
): { pages: number; fontUsed: boolean; drawingsRemoved: number } {
  const x = pdfium.x;
  const baseStyle = opts.style ?? "label";
  const minSize = opts.minFontSize ?? 4;
  const n = doc.pageCount;
  const perPage = new Map<number, RedactionItem[]>();
  // area boxes last on their page, so their black boxes are drawn over every replacement
  const ordered = [...items.filter((it) => !it.area), ...items.filter((it) => it.area)];
  for (const it of ordered) {
    if (!it.quads.length && !it.fullPage) continue;
    if (!(it.page >= 0 && it.page < n))
      throw new PdfEngineError("failed", `A redaction refers to page ${it.page + 1}, but the PDF has ${n} pages.`);
    let list = perPage.get(it.page);
    if (!list) perPage.set(it.page, (list = []));
    list.push(it);
  }
  let font = 0;
  // the given font, else the instance's bundled fallback font
  const replacement = opts.font ?? defaultReplacementFont(pdfium);
  if (needsReplacementFont(items, baseStyle)) {
    if (!replacement) throw new PdfEngineError("failed", "The replacement font is needed to draw replacement texts.");
    const ptr = doc.keep(replacement.data);
    font = x.FPDFText_LoadFont(doc.handle, ptr, replacement.data.length, FPDF_FONT_TRUETYPE, 1);
    if (!font) throw new PdfEngineError("failed", "The PDF engine could not load the replacement font.");
  }
  let fontUsed = false,
    drawingsRemoved = 0,
    done = 0;
  try {
    for (const pi of [...perPage.keys()].sort((a, b) => a - b)) {
      const list = perPage.get(pi) as RedactionItem[];
      doc.withPage(pi, (page) => {
        const full = list.find((it) => it.fullPage);
        if (full) {
          removeAllObjects(pdfium, page);
          const [x0, y0, x1, y1] = pageFrame(pdfium, doc.handle, pi).mediaBox;
          // 1 pt beyond the MediaBox, so no hairline of the page edge stays light
          const q: Quad = [x0 - 1, y1 + 1, x1 + 1, y1 + 1, x0 - 1, y0 - 1, x1 + 1, y0 - 1];
          insertFill(pdfium, page, q, FILL[full.area ? "box" : (full.style ?? baseStyle)]);
        } else {
          const removal: Quad[] = [];
          for (const it of list) {
            for (const q of it.quads) {
              const s = sanitizeQuad(q);
              if (!s) throw new PdfEngineError("failed", `A redaction box on page ${pi + 1} has invalid coordinates.`);
              removal.push(s);
            }
          }
          if (removal.length) {
            // The return value is false both on failure and when nothing was under the quads (no glyph, no picture).
            // Leaks are caught by the export's output check, which re-extracts the text.
            pdfium.scoped((s) => x.EPDFText_RedactInQuads(page, s.f32(removal.flat()), removal.length, 1, 0));
          }
          const areas = list.filter((it) => it.area).flatMap((it) => it.quads.map(quadRect));
          if (areas.length) drawingsRemoved += removeCoveredDrawings(pdfium, page, areas);
          for (const it of opts.drawBoxes === false ? [] : list) {
            const style: RedactStyle = it.area ? "box" : (it.style ?? baseStyle);
            const draw = it.area ? it.quads : (it.draw ?? it.quads);
            draw.forEach((q, qi) => {
              insertFill(pdfium, page, q, FILL[style]);
              if (!font || qi !== 0 || !it.label || style === "box" || it.area) return;
              if (
                insertLabel(
                  pdfium,
                  doc,
                  page,
                  font,
                  (replacement as ReplacementFont).metrics,
                  q,
                  it.label,
                  style === "text" ? 0 : 255,
                  minSize,
                )
              )
                fontUsed = true;
            });
          }
        }
        if (!x.FPDFPage_GenerateContent(page))
          throw new PdfEngineError("failed", `Page ${pi + 1} could not be rewritten after redaction.`);
      });
      opts.onPage?.(++done, perPage.size);
    }
  } finally {
    if (font) x.FPDFFont_Close(font);
  }
  return { pages: perPage.size, fontUsed, drawingsRemoved };
}
