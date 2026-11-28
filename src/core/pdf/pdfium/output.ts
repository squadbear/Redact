// Output documents built from an already redacted source document.
//
// Clean output (the core security property of the export): a new document whose pages are built from scratch, each
// holding the source page's content as ONE form XObject. Only content and resources are carried over, so nothing
// document-level (Info values, XMP, outline, named destinations, attachments including /AF, JavaScript, AcroForm,
// structure tree, page labels, viewer preferences, encryption) and nothing page-level besides the boxes and /Rotate
// (annotations, /Thumb, /PieceInfo, /Metadata, /AA, /B) can survive, and the writer only sees objects of the new
// document (no earlier revision, no orphan of the source). FPDF_ImportPages is NOT used: it clones every key of the
// page dictionary.
//
// How the XObjects are made: FPDF_NewXObjectFromPage would do it per page, but every call has its own object map, so
// resources shared by the pages (fonts) were deep-copied once per page (a 4-page file grew from 395 KB to 1.3 MB).
// FPDF_ImportNPagesToOne makes all XObjects with ONE exporter, so shared resources are copied once; its 1×1 mode is a
// plain page import, so it runs as 2-up over the source with a blank page inserted after every page.
//
// Geometry without regenerating content: FPDFPage_GenerateContent costs grow with the document (11 ms per page at
// 500 pages: quadratic overall), so output pages are not edited. Instead every source page is set, temporarily, to
// one common box (the union of the MediaBoxes) without rotation: the 2-up exporter then places each page at scale 1
// with its box corner at the origin, so output user space is source user space shifted by that corner (no shift
// when the MediaBoxes start at 0 0, the usual case). Each output page then gets the source MediaBox, CropBox and
// /Rotate (shifted) through the box setters, which only edit the page dictionary. The blank half of each sheet lies
// outside the new MediaBox and draws nothing. The blank pages are deleted from the source again; its normalised boxes
// are left (restoring them would cost another page load each), so the source must not be saved afterwards. /UserUnit cannot be carried over (PDFium has no API for it and ignores it when rendering);
// callers can detect it with hasUserUnit() and warn.
//
// Raster output: every redacted page rendered to a bitmap (white background, annotations off), encoded as JPEG by an
// injected encoder (OffscreenCanvas in the worker) or losslessly (Flate) without one, and written as an image-only PDF
// in JS. Not assembled with PDFium: at 500 pages the JPEGs (150 MB at 150 dpi) sat in the WASM heap, were copied twice
// on save, and the heap reached 719 MB in the browser. Here PDFium holds one page bitmap at a time.
import { decompressSync, zlibSync } from "fflate";
import { PdfDoc, pageFrame } from "./document.ts";
import { BITMAP, PdfEngineError, type Pdfium, RENDER } from "./runtime.ts";

/** Encodes RGBA pixels (alpha ignored, rows tightly packed: stride = 4 × width) as JPEG; quality 0..100. */
export type JpegEncoder = (
  rgba: Uint8ClampedArray<ArrayBuffer>,
  width: number,
  height: number,
  quality: number,
) => Promise<Uint8Array>;

export interface RasterOptions {
  dpi: number;
  /** Without an encoder the page images are stored losslessly (Flate), which is larger but needs no browser API. */
  encodeJpeg?: JpegEncoder;
  /** JPEG quality, default 82. */
  quality?: number;
  onPage?: (done: number, total: number) => void;
}

/** Removes every Info entry of a new document (PDFium writes Creator "PDFium"; FPDF_ImportPages adds Producer). */
function clearInfo(pdfium: Pdfium, doc: PdfDoc): void {
  const m = pdfium.m;
  for (let n = m.EPDF_GetMetaKeyCount(doc.handle, false); n > 0; n = m.EPDF_GetMetaKeyCount(doc.handle, false)) {
    const key = pdfium.readUtf8((b, l) => m.EPDF_GetMetaKeyName(doc.handle, 0, false, b, l));
    if (!key || !m.EPDF_SetMetaText(doc.handle, key, 0))
      throw new PdfEngineError("failed", "The new document's information dictionary could not be cleared.");
  }
}

/**
 * A new document holding the pages of `src` as form XObjects; see the file header. Consumes `src`'s page geometry
 * (boxes normalised, rotation 0): call it last, then close `src`.
 */
export function buildCleanDocument(
  pdfium: Pdfium,
  src: PdfDoc,
  onPage?: (done: number, total: number) => void,
): Uint8Array {
  const x = pdfium.x;
  const n = src.pageCount;
  if (!n) throw new PdfEngineError("failed", "The PDF has no pages.");
  const frames = Array.from({ length: n }, (_, i) => pageFrame(pdfium, src.handle, i));
  // common box, in float32 like PDFium stores it, so that the exporter's scale comes out as exactly 1
  const f = Math.fround;
  let ux0 = Infinity,
    uy0 = Infinity,
    ux1 = -Infinity,
    uy1 = -Infinity;
  for (const fr of frames) {
    ux0 = Math.min(ux0, f(fr.mediaBox[0]));
    uy0 = Math.min(uy0, f(fr.mediaBox[1]));
    ux1 = Math.max(ux1, f(fr.mediaBox[2]));
    uy1 = Math.max(uy1, f(fr.mediaBox[3]));
  }
  const W = f(ux1 - ux0),
    H = f(uy1 - uy0);
  let blanks = 0;
  let out: PdfDoc | null = null;
  try {
    for (let i = 0; i < n; i++) {
      src.withPage(i, (p) => {
        x.FPDFPage_SetMediaBox(p, ux0, uy0, ux1, uy1);
        x.FPDFPage_SetCropBox(p, ux0, uy0, ux1, uy1);
        x.FPDFPage_SetRotation(p, 0);
      });
    }
    for (let i = n - 1; i >= 0; i--) {
      const blank = x.FPDFPage_New(src.handle, i + 1, 10, 10);
      if (!blank) throw new PdfEngineError("memory", "The PDF engine could not prepare the exported file.");
      x.FPDF_ClosePage(blank);
      blanks++;
    }
    const handle = x.FPDF_ImportNPagesToOne(src.handle, 2 * W, H, 2, 1);
    if (!handle) throw new PdfEngineError("failed", "The pages could not be copied into the exported file.");
    out = PdfDoc.adopt(pdfium, handle);
    if (out.pageCount !== n) throw new PdfEngineError("failed", "The exported file has the wrong number of pages.");
    clearInfo(pdfium, out);
    for (let i = 0; i < n; i++) {
      const fr = frames[i];
      out.withPage(i, (p) => {
        // output user space = source user space - (ux0, uy0); the blank half of the sheet falls outside the MediaBox
        const [mx0, my0, mx1, my1] = fr.mediaBox;
        x.FPDFPage_SetMediaBox(p, mx0 - ux0, my0 - uy0, mx1 - ux0, my1 - uy0);
        if (fr.cropBox) x.FPDFPage_SetCropBox(p, fr.box[0] - ux0, fr.box[1] - uy0, fr.box[2] - ux0, fr.box[3] - uy0);
        if (fr.rotate) x.FPDFPage_SetRotation(p, fr.rotate / 90);
      });
      onPage?.(i + 1, n);
    }
    return out.save();
  } finally {
    out?.close();
    if (!pdfium.dead) {
      // Blanks were inserted after pages n-1, n-2, ...: after page j (j >= n - blanks) the blank sits at index
      // 2j - (n - blanks) + 1. Deleting from the highest index keeps the lower ones valid.
      for (let j = n - 1; j >= n - blanks; j--) x.FPDFPage_Delete(src.handle, 2 * j - (n - blanks) + 1);
    }
  }
}

/** Saves the edited source document itself, without encryption (export with metadata scrubbing off). */
export function saveDirect(pdfium: Pdfium, src: PdfDoc): Uint8Array {
  if (pdfium.m.EPDF_IsEncrypted(src.handle) && !pdfium.m.EPDF_RemoveEncryption(src.handle))
    throw new PdfEngineError("security", "The PDF's encryption could not be removed for the exported copy.");
  return src.save();
}

interface RasterPage {
  /** Page size in points (as displayed: rotation applied). */
  w: number;
  h: number;
  /** Image size in pixels. */
  pw: number;
  ph: number;
  data: Uint8Array;
  filter: "DCTDecode" | "FlateDecode";
}

/** Image-only document: every page of `src` rendered at `dpi`; see the file header. */
export async function buildRasterDocument(pdfium: Pdfium, src: PdfDoc, opts: RasterOptions): Promise<Uint8Array> {
  const n = src.pageCount;
  const scale = opts.dpi / 72;
  const quality = opts.quality ?? 82;
  const pages: RasterPage[] = [];
  for (let i = 0; i < n; i++) {
    // render synchronously (page and bitmap are closed before the encoder awaits)
    const { rgba, width, height, w, h } = renderPage(pdfium, src, i, scale);
    if (opts.encodeJpeg) {
      pages.push({
        w,
        h,
        pw: width,
        ph: height,
        data: await opts.encodeJpeg(rgba, width, height, quality),
        filter: "DCTDecode",
      });
    } else {
      const rgb = new Uint8Array(width * height * 3);
      for (let k = 0, j = 0; k < rgba.length; k += 4, j += 3) {
        rgb[j] = rgba[k];
        rgb[j + 1] = rgba[k + 1];
        rgb[j + 2] = rgba[k + 2];
      }
      pages.push({ w, h, pw: width, ph: height, data: zlibSync(rgb, { level: 6 }), filter: "FlateDecode" });
    }
    opts.onPage?.(i + 1, n);
  }
  return imagePdf(pages);
}

const num = (v: number) => String(Math.round(v * 1000) / 1000);

/** A minimal image-only PDF: catalog, page tree, and per page a page, its content stream and its image. No Info. */
function imagePdf(pages: RasterPage[]): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let len = 0;
  const push = (b: Uint8Array | string) => {
    const u = typeof b === "string" ? enc.encode(b) : b;
    chunks.push(u);
    len += u.length;
  };
  const obj = (num_: number, body: string, stream?: Uint8Array) => {
    offsets[num_] = len;
    push(`${num_} 0 obj\n${body}`);
    if (stream) {
      push("\nstream\n");
      push(stream);
      push("\nendstream");
    }
    push("\nendobj\n");
  };
  push("%PDF-1.7\n%\u00e2\u00e3\u00cf\u00d3\n");
  const kids = pages.map((_, i) => `${3 + 3 * i} 0 R`).join(" ");
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  pages.forEach((p, i) => {
    const pageNum = 3 + 3 * i;
    const content = enc.encode(`q ${num(p.w)} 0 0 ${num(p.h)} 0 0 cm /Im0 Do Q`);
    obj(
      pageNum,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(p.w)} ${num(p.h)}] /Resources << /XObject << /Im0 ${pageNum + 2} 0 R >> >> /Contents ${pageNum + 1} 0 R >>`,
    );
    obj(pageNum + 1, `<< /Length ${content.length} >>`, content);
    obj(
      pageNum + 2,
      `<< /Type /XObject /Subtype /Image /Width ${p.pw} /Height ${p.ph} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /${p.filter} /Length ${p.data.length} >>`,
      p.data,
    );
  });
  const size = 3 + 3 * pages.length;
  const xref = len;
  let table = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let k = 1; k < size; k++) table += `${String(offsets[k]).padStart(10, "0")} 00000 n \n`;
  push(`${table}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(len);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

/** Renders page `index` at `scale` as RGBA (alpha 255) with white background and annotations off. */
function renderPage(pdfium: Pdfium, doc: PdfDoc, index: number, scale: number) {
  const x = pdfium.x;
  return doc.withPage(index, (page) => {
    const w = x.FPDF_GetPageWidthF(page);
    const h = x.FPDF_GetPageHeightF(page);
    const width = Math.max(1, Math.round(w * scale));
    const height = Math.max(1, Math.round(h * scale));
    const bitmap = x.FPDFBitmap_CreateEx(width, height, BITMAP.BGRA, 0, 0);
    if (!bitmap) throw new PdfEngineError("memory", "The PDF engine ran out of memory while rendering a page.");
    try {
      x.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
      // annotations off: what is left after flattening (links) has no visible content worth keeping
      x.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, RENDER.REVERSE_BYTE_ORDER);
      const stride = x.FPDFBitmap_GetStride(bitmap);
      const buf = x.FPDFBitmap_GetBuffer(bitmap);
      const u8 = pdfium.heap().u8;
      const rgba = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++)
        rgba.set(u8.subarray(buf + y * stride, buf + y * stride + 4 * width), 4 * width * y);
      for (let k = 3; k < rgba.length; k += 4) rgba[k] = 255;
      return { rgba, width, height, w, h };
    } finally {
      x.FPDFBitmap_Destroy(bitmap);
    }
  });
}

/** Renders one page of an open document as RGBA (alpha 255), e.g. to check what a redacted page shows. */
export function renderPageRgba(
  pdfium: Pdfium,
  doc: PdfDoc,
  index: number,
  scale: number,
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const { rgba, width, height } = renderPage(pdfium, doc, index, scale);
  return { rgba, width, height };
}

/** Does the file declare a /UserUnit (in plain objects or Flate object streams)? Best effort, for a warning. */
export function hasUserUnit(bytes: Uint8Array): boolean {
  const needle = [0x2f, 0x55, 0x73, 0x65, 0x72, 0x55, 0x6e, 0x69, 0x74]; // "/UserUnit"
  const find = (b: Uint8Array) => {
    outer: for (let i = b.indexOf(0x2f); i >= 0 && i + needle.length <= b.length; i = b.indexOf(0x2f, i + 1)) {
      for (let k = 1; k < needle.length; k++) if (b[i + k] !== needle[k]) continue outer;
      return true;
    }
    return false;
  };
  if (find(bytes)) return true;
  for (const s of flateStreams(bytes, /\/Type\s*\/ObjStm/)) {
    if (find(s)) return true;
  }
  return false;
}

const latin1 = new TextDecoder("latin1");

/**
 * Inflated data of the Flate streams whose dictionary matches `dictTest` (raw byte scan, no PDF parser; best effort:
 * streams that fail to inflate are skipped). The scan stops after `limit` bytes of inflated data.
 */
export function flateStreams(bytes: Uint8Array, dictTest: RegExp, limit = 64 << 20): Uint8Array[] {
  const text = latin1.decode(bytes);
  const out: Uint8Array[] = [];
  let total = 0;
  const re = /stream\r?\n/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const start = m.index + m[0].length;
    const dictStart = text.lastIndexOf("obj", m.index);
    if (dictStart < 0 || m.index - dictStart > 4096) continue;
    const dict = text.slice(dictStart, m.index);
    const end = text.indexOf("endstream", start);
    if (end < 0) break;
    re.lastIndex = end + 9;
    if (!/\/FlateDecode/.test(dict) || !dictTest.test(dict)) continue;
    try {
      const data = decompressSync(bytes.subarray(start, end));
      total += data.length;
      out.push(data);
      if (total > limit) break;
    } catch {
      /* not inflatable: skipped */
    }
  }
  return out;
}
