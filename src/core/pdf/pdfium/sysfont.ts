// Fallback for fonts a PDF names but does not embed. PDFium in WebAssembly has no system fonts, only its built-in
// substitutes for the 14 standard fonts, which lack most Central European letters: a non-embedded "Calibri" or
// "Helvetica" with ą, ę, ś ... renders those letters as nothing, which would silently damage raster exports (text
// extraction and redaction are not affected: they use the PDF's own encodings and widths).
//
// This installs an FPDF_SYSFONTINFO (version 1) whose MapFont answers every non-symbolic request with the bundled
// Liberation Sans (metric-compatible with Arial / Helvetica). Symbol and Dingbats requests get no answer, so PDFium
// keeps its built-in faces for them. Install once per instance, before any document is opened: PDFium caches the
// substitute it picked, and ingest and export must see the same fonts.
//
// Verified with @embedpdf/pdfium 2.15.1: MapFont is asked for the standard-14 names too ("Helvetica", "Times-Roman"),
// so they render with every letter as well (Times then draws in a sans face, positioned by the PDF's own widths).
// Newer fork sources always keep the built-in face for standard fonts with a Latin code page; re-check on upgrade
// (tests/unit/pdfium-raster-fonts.test.ts). missingGlyphPages() finds pages that would still lose letters (scripts
// Liberation Sans lacks, such as CJK) so the raster export can warn.
// Imports from runtime.ts are type-only: runtime.ts imports this file (createPdfium installs the fallback).
import type { Pdfium } from "./runtime.ts";

/** FPDF_SYSFONTINFO layout on wasm32: version + 8 function pointers. */
const STRUCT_SIZE = 36;
const SYMBOL_CHARSET = 2;

interface Runtime {
  addFunction(fn: (...args: number[]) => number | undefined, sig: string): number;
  removeFunction(index: number): void;
}

export interface FontFallback {
  /** How many times PDFium asked for a substitute and got the fallback font. */
  mapped: number;
  /** Uninstalls (FPDF_SetSystemFontInfo(NULL)) and frees the struct and the callbacks. */
  dispose(): void;
}

/** Installs `font` (TrueType bytes) as the answer to every non-symbolic font request of this instance. */
export function installFontFallback(pdfium: Pdfium, font: Uint8Array): FontFallback {
  const rt = pdfium.m.pdfium as unknown as Runtime;
  if (typeof rt.addFunction !== "function")
    throw new Error("This PDF engine build cannot install a font fallback (no addFunction).");
  const data = font.slice();
  const fns: number[] = [];
  const add = (fn: (...a: number[]) => number | undefined, sig: string) => {
    const p = rt.addFunction(fn, sig);
    fns.push(p);
    return p;
  };
  const state: FontFallback = {
    mapped: 0,
    dispose() {
      pdfium.x.FPDF_SetSystemFontInfo(0);
      pdfium.free(struct);
      for (const f of fns) rt.removeFunction(f);
      fns.length = 0;
    },
  };
  const HANDLE = 1; // one font: any non-zero handle
  const struct = pdfium.malloc(STRUCT_SIZE);
  try {
    const release = add(() => undefined, "vi");
    const enumFonts = add(() => undefined, "vii");
    // MapFont(pThis, weight, bItalic, charset, pitch_family, face, bExact)
    const mapFont = add((_this, _weight, _italic, charset, _pitch, facePtr, exactPtr) => {
      const face = facePtr ? pdfium.m.pdfium.UTF8ToString(facePtr) : "";
      if (charset === SYMBOL_CHARSET || /symbol|dingbat/i.test(face)) return 0;
      if (exactPtr) pdfium.heap().i32[exactPtr >> 2] = 0;
      state.mapped++;
      return HANDLE;
    }, "iiiiiiii");
    const getFont = add((_this, facePtr) => {
      const face = facePtr ? pdfium.m.pdfium.UTF8ToString(facePtr) : "";
      return /symbol|dingbat/i.test(face) ? 0 : HANDLE;
    }, "iii");
    // GetFontData(pThis, hFont, table, buffer, size): table 0 = the whole file; tables are not served one by one
    const getFontData = add((_this, handle, table, buffer, size) => {
      if (handle !== HANDLE || table !== 0) return 0;
      if (buffer && size >= data.length) pdfium.heap().u8.set(data, buffer);
      return data.length;
    }, "iiiiii");
    const getFaceName = add(() => 0, "iiiii");
    const getCharset = add(() => 0, "iii");
    const deleteFont = add(() => undefined, "vii");
    const i32 = pdfium.heap().i32;
    const o = struct >> 2;
    i32[o] = 1; // version 1: EnumFonts is called, MapFont decides
    [release, enumFonts, mapFont, getFont, getFontData, getFaceName, getCharset, deleteFont].forEach((p, k) => {
      i32[o + 1 + k] = p;
    });
    pdfium.x.FPDF_SetSystemFontInfo(struct);
    return state;
  } catch (e) {
    state.dispose();
    throw e;
  }
}

/**
 * Pages of an open document that draw characters the renderer has no glyph for (a non-embedded font whose substitute
 * lacks them). Checked per (font, character) with FPDFFont_GetGlyphPath; whitespace and control characters are
 * skipped. Returns 0-based page indices and up to `maxSamples` sample characters (single letters, not document text).
 */
export function missingGlyphPages(
  pdfium: Pdfium,
  doc: { pageCount: number; withPage<T>(i: number, fn: (page: number) => T): T },
  maxSamples = 5,
): { pages: number[]; samples: string[] } {
  const x = pdfium.x;
  const drawable = new Map<number, Map<number, boolean>>(); // font -> code point -> has a glyph
  const embedded = new Map<number, boolean>();
  const pages: number[] = [];
  const samples = new Set<string>();
  for (let i = 0; i < doc.pageCount; i++) {
    const missing = doc.withPage(i, (page) => {
      const tp = x.FPDFText_LoadPage(page);
      if (!tp) return false;
      let found = false;
      try {
        const n = x.FPDFText_CountChars(tp);
        for (let k = 0; k < n; k++) {
          const cp = x.FPDFText_GetUnicode(tp, k);
          if (cp <= 0x20 || cp === 0xa0 || cp === 0xfffe || cp === 0xffff || x.FPDFText_IsGenerated(tp, k) === 1)
            continue;
          const obj = x.FPDFText_GetTextObject(tp, k);
          const font = obj ? x.FPDFTextObj_GetFont(obj) : 0;
          if (!font) continue;
          let emb = embedded.get(font);
          if (emb === undefined) embedded.set(font, (emb = x.FPDFFont_GetIsEmbedded(font) === 1));
          if (emb) continue;
          let perFont = drawable.get(font);
          if (!perFont) drawable.set(font, (perFont = new Map()));
          let ok = perFont.get(cp);
          if (ok === undefined) {
            const path = x.FPDFFont_GetGlyphPath(font, cp, 12);
            ok = !!path && x.FPDFGlyphPath_CountGlyphSegments(path) > 0;
            perFont.set(cp, ok);
          }
          if (!ok) {
            found = true;
            if (samples.size < maxSamples) samples.add(String.fromCodePoint(cp));
          }
        }
      } finally {
        x.FPDFText_ClosePage(tp);
      }
      return found;
    });
    if (missing) pages.push(i);
  }
  return { pages, samples: [...samples] };
}
