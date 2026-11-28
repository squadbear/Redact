// Node-side readers of exported PDFs for the end-to-end specs, with the app's own PDF engine (PDFium, the build in
// node_modules) so the checks see what the app's ingest would see. Nothing here prints document text.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Pdfium } from "../../../src/core/pdf/pdfium";

const ROOT = resolve(import.meta.dirname, "../../..");
let engine: Promise<Pdfium> | null = null;

/** One PDFium instance per worker process, configured as in the app (bundled fallback font). */
export function pdfiumNode(): Promise<Pdfium> {
  engine ??= (async () => {
    const { createPdfium } = await import("../../../src/core/pdf/pdfium");
    return createPdfium(readFileSync(resolve(ROOT, "node_modules/@embedpdf/pdfium/dist/pdfium.wasm")), {
      fallbackFont: new Uint8Array(readFileSync(resolve(ROOT, "src/assets/fonts/LiberationSans-Regular.ttf"))),
    });
  })();
  return engine;
}

export interface PdfPageStats {
  images: number;
  textChars: number;
  meanLuminance: number;
}

/**
 * Per page: image objects drawn (at any depth), non-space text characters and the mean luminance of a low-resolution
 * render (0 = black, 255 = white). A blacked-out page has no image, no text and is dark.
 */
export async function pdfPageStats(bytes: Uint8Array): Promise<PdfPageStats[]> {
  const pdfium = await pdfiumNode();
  const E = await import("../../../src/core/pdf/pdfium");
  const { walkObjects } = await import("../../../src/core/pdf/pdfium/text");
  return E.withDocument(pdfium, bytes, (doc) => {
    const out: PdfPageStats[] = [];
    for (let i = 0; i < doc.pageCount; i++) {
      const { images, textChars } = doc.withPage(i, (page) => {
        let n = 0;
        walkObjects(pdfium, page, (_obj, type) => {
          if (type === E.PAGEOBJ.IMAGE) n++;
        });
        return { images: n, textChars: E.extractPage(pdfium, page).geom.text.replace(/\s+/g, "").length };
      });
      const { rgba } = E.renderPageRgba(pdfium, doc, i, 0.2);
      let sum = 0;
      for (let k = 0; k < rgba.length; k += 4) sum += 0.299 * rgba[k] + 0.587 * rgba[k + 1] + 0.114 * rgba[k + 2];
      out.push({ images, textChars, meanLuminance: Math.round(sum / Math.max(1, rgba.length / 4)) });
    }
    return out;
  });
}

/** Page text of every page, as the app extracts it. */
export async function pdfPageTexts(bytes: Uint8Array): Promise<string[]> {
  const pdfium = await pdfiumNode();
  const E = await import("../../../src/core/pdf/pdfium");
  return E.withDocument(pdfium, bytes, (doc) => E.documentTexts(pdfium, doc));
}

/** Pixels of all images drawn on a page (decoded, at any depth) that `match` (r, g, b, 0..255). */
export async function imagePixelsMatching(
  bytes: Uint8Array,
  pageIndex: number,
  match: (r: number, g: number, b: number) => boolean,
): Promise<number> {
  const pdfium = await pdfiumNode();
  const E = await import("../../../src/core/pdf/pdfium");
  const { walkObjects } = await import("../../../src/core/pdf/pdfium/text");
  const x = pdfium.x;
  return E.withDocument(pdfium, bytes, (doc) =>
    doc.withPage(pageIndex, (page) => {
      let count = 0;
      walkObjects(pdfium, page, (obj, type) => {
        if (type !== E.PAGEOBJ.IMAGE) return;
        const bmp = x.FPDFImageObj_GetBitmap(obj);
        if (!bmp) return;
        try {
          const w = x.FPDFBitmap_GetWidth(bmp),
            h = x.FPDFBitmap_GetHeight(bmp),
            stride = x.FPDFBitmap_GetStride(bmp),
            format = x.FPDFBitmap_GetFormat(bmp);
          const bpp = format === 1 ? 1 : format === 2 ? 3 : 4; // gray, BGR, BGRx / BGRA
          const buf = x.FPDFBitmap_GetBuffer(bmp);
          const u8 = pdfium.heap().u8;
          for (let y = 0; y < h; y++) {
            for (let k = 0; k < w; k++) {
              const p = buf + y * stride + k * bpp;
              const [b, g, r] = bpp === 1 ? [u8[p], u8[p], u8[p]] : [u8[p], u8[p + 1], u8[p + 2]];
              if (match(r, g, b)) count++;
            }
          }
        } finally {
          x.FPDFBitmap_Destroy(bmp);
        }
      });
      return count;
    }),
  );
}

/** Grey render of a page at 1 px per point: luminance per pixel, row by row from the top. */
export async function renderGray(bytes: Uint8Array, pageIndex: number): Promise<{ px: Uint8Array; width: number }> {
  const pdfium = await pdfiumNode();
  const E = await import("../../../src/core/pdf/pdfium");
  return E.withDocument(pdfium, bytes, (doc) => {
    const { rgba, width } = E.renderPageRgba(pdfium, doc, pageIndex, 1);
    const px = new Uint8Array(rgba.length / 4);
    for (let i = 0; i < px.length; i++)
      px[i] = Math.round(0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2]);
    return { px, width };
  });
}
