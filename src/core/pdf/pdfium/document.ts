// Open / save / close PDF documents with PDFium, page access, page boxes. Every handle is closed in `finally`.
//
// Constraint: FPDF_LoadMemDocument does not copy the file. The buffer holding the bytes must stay allocated until
// FPDF_CloseDocument; PdfDoc owns it and frees it in close().
import type { Rect } from "../geometry.ts";
import { FPDF_ERR, PdfEngineError, type Pdfium } from "./runtime.ts";

/** Page frame as PDFium computes it (CPDF_Page::UpdateDimensions), in PDF user space. */
export interface PageFrame {
  /** Visible area: CropBox intersected with MediaBox (MediaBox when there is no CropBox). */
  box: Rect;
  mediaBox: Rect;
  /** CropBox as stored (inherited), or null when the page has none. */
  cropBox: Rect | null;
  /** /Rotate normalised to 0, 90, 180, 270. */
  rotate: number;
}

/** Readable message for an FPDF_LoadMemDocument failure. */
export function openError(code: number): PdfEngineError {
  switch (code) {
    case FPDF_ERR.PASSWORD:
      return new PdfEngineError(
        "password",
        "Password-protected PDF: open it with the password, save or print it to a new PDF without a password and add that file.",
      );
    case FPDF_ERR.SECURITY:
      return new PdfEngineError("security", "The PDF uses an unsupported security handler and cannot be opened.");
    case FPDF_ERR.FILE:
    case FPDF_ERR.FORMAT:
      return new PdfEngineError("format", "The file is not a readable PDF (it may be damaged or truncated).");
    default:
      return new PdfEngineError("failed", `The PDF could not be opened (PDF engine error ${code}).`);
  }
}

export class PdfDoc {
  readonly pdfium: Pdfium;
  /** FPDF_DOCUMENT. 0 after close(). */
  handle: number;
  #file: number;
  /** Heap copies that PDFium references until the document is closed (embedded font files). */
  #kept: number[] = [];

  private constructor(pdfium: Pdfium, handle: number, file: number) {
    this.pdfium = pdfium;
    this.handle = handle;
    this.#file = file;
  }

  /** Opens `bytes` (an empty password opens files that only have an owner password). */
  static open(pdfium: Pdfium, bytes: Uint8Array, password = ""): PdfDoc {
    if (pdfium.dead)
      throw new PdfEngineError("crashed", "The PDF engine stopped earlier. Reload the page and try again.");
    const file = pdfium.malloc(Math.max(1, bytes.length));
    let handle = 0;
    try {
      pdfium.heap().u8.set(bytes, file);
      handle = pdfium.m.FPDF_LoadMemDocument(file, bytes.length, password);
      if (!handle) throw openError(pdfium.m.FPDF_GetLastError());
      return new PdfDoc(pdfium, handle, file);
    } catch (e) {
      pdfium.free(file);
      throw pdfium.crashed(e);
    }
  }

  /** Takes ownership of a document handle PDFium created (no file buffer). */
  static adopt(pdfium: Pdfium, handle: number): PdfDoc {
    return new PdfDoc(pdfium, handle, 0);
  }

  /** A new, empty document (no file buffer). */
  static create(pdfium: Pdfium): PdfDoc {
    const handle = pdfium.x.FPDF_CreateNewDocument();
    if (!handle) throw new PdfEngineError("memory", "The PDF engine could not create a document.");
    return new PdfDoc(pdfium, handle, 0);
  }

  get pageCount(): number {
    return this.pdfium.x.FPDF_GetPageCount(this.handle);
  }

  /** Loads page `index`, runs `fn`, closes the page (also on error). */
  withPage<T>(index: number, fn: (page: number) => T): T {
    const page = this.pdfium.x.FPDF_LoadPage(this.handle, index);
    if (!page) throw new PdfEngineError("page", `Page ${index + 1} of the PDF could not be read.`);
    try {
      return fn(page);
    } catch (e) {
      throw this.pdfium.crashed(e); // runs before `finally`, so a trap is known there
    } finally {
      if (!this.pdfium.dead) this.pdfium.x.FPDF_ClosePage(page);
    }
  }

  /** Copies `data` into the heap and keeps it allocated until close(); returns the pointer. */
  keep(data: Uint8Array): number {
    const p = this.pdfium.malloc(Math.max(1, data.length));
    this.pdfium.heap().u8.set(data, p);
    this.#kept.push(p);
    return p;
  }

  /** Writes the whole document (not incremental: no earlier revision is kept). */
  save(): Uint8Array {
    const x = this.pdfium.x;
    const w = x.PDFiumExt_OpenFileWriter();
    if (!w) throw new PdfEngineError("memory", "The PDF engine could not start writing the file.");
    try {
      if (!x.PDFiumExt_SaveAsCopy(this.handle, w)) throw new PdfEngineError("failed", "The PDF could not be written.");
      const size = x.PDFiumExt_GetFileWriterSize(w);
      return this.pdfium.scoped((s) => {
        const p = s.alloc(Math.max(1, size));
        x.PDFiumExt_GetFileWriterData(w, p, size);
        return this.pdfium.copyOut(p, size);
      });
    } finally {
      x.PDFiumExt_CloseFileWriter(w);
    }
  }

  close(): void {
    // After a trap the module state is undefined: do not call into it again (the instance is replaced).
    if (this.handle && !this.pdfium.dead) this.pdfium.x.FPDF_CloseDocument(this.handle);
    this.handle = 0;
    if (this.pdfium.dead) return;
    this.pdfium.free(this.#file);
    this.#file = 0;
    for (const p of this.#kept) this.pdfium.free(p);
    this.#kept.length = 0;
  }
}

/** Opens a document, runs `fn`, closes it (also on error). WebAssembly traps mark the instance dead. */
export function withDocument<T>(pdfium: Pdfium, bytes: Uint8Array, fn: (doc: PdfDoc) => T, password = ""): T {
  const doc = PdfDoc.open(pdfium, bytes, password);
  try {
    return fn(doc);
  } catch (e) {
    throw pdfium.crashed(e);
  } finally {
    doc.close();
  }
}

const normRect = (l: number, b: number, r: number, t: number): Rect => [
  Math.min(l, r),
  Math.min(b, t),
  Math.max(l, r),
  Math.max(b, t),
];

const EPDF_PAGE_BOX_MEDIA = 0;
const EPDF_PAGE_BOX_CROP = 1;

const isEmpty = (r: Rect | null) => !r || !(r[2] - r[0] > 0) || !(r[3] - r[1] > 0);

/** Reads the FS_RECTF at pdfium.out (left, top, right, bottom). */
function readRectF(pdfium: Pdfium): Rect {
  const f = pdfium.heap().f32;
  const q = pdfium.out >> 2;
  return normRect(f[q], f[q + 1], f[q + 2], f[q + 3]);
}

/**
 * Media / crop boxes and rotation of page `index`, the way PDFium computes them (CPDF_Page), without
 * loading the page (loading parses its content: about 0.8 ms per page).
 *
 * Constraint: FPDFPage_GetMediaBox / GetCropBox read only the page's own dictionary, but both boxes are inheritable
 * from the page tree (XeTeX writes /MediaBox on the Pages node). Using them gave Letter-sized pages for A4 files and
 * moved content out of the visible area. EPDF_GetPageBoxByIndex resolves inheritance; the visible box is
 * CropBox ∩ MediaBox (MediaBox when there is no usable CropBox), as in CPDF_Page::UpdateDimensions.
 */
export function pageFrame(pdfium: Pdfium, doc: number, index: number): PageFrame {
  const x = pdfium.x;
  const o = pdfium.out;
  const media = x.EPDF_GetPageBoxByIndex(doc, index, EPDF_PAGE_BOX_MEDIA, o) ? readRectF(pdfium) : null;
  const mediaBox: Rect = media && !isEmpty(media) ? media : [0, 0, 612, 792];
  const crop = x.EPDF_GetPageBoxByIndex(doc, index, EPDF_PAGE_BOX_CROP, o) ? readRectF(pdfium) : null;
  const cropBox = crop && !isEmpty(crop) ? crop : null;
  let box: Rect = mediaBox;
  if (cropBox) {
    const c: Rect = [
      Math.max(cropBox[0], mediaBox[0]),
      Math.max(cropBox[1], mediaBox[1]),
      Math.min(cropBox[2], mediaBox[2]),
      Math.min(cropBox[3], mediaBox[3]),
    ];
    if (!isEmpty(c)) box = c;
  }
  return { box, mediaBox, cropBox, rotate: (x.EPDF_GetPageRotationByIndex(doc, index) & 3) * 90 };
}

/** Visible box (CropBox ∩ MediaBox, inheritance resolved) and rotation of an open page. */
export function pageBox(pdfium: Pdfium, page: number): { box: Rect; rotate: number } {
  const x = pdfium.x;
  let box: Rect = [0, 0, 612, 792];
  if (x.FPDF_GetPageBoundingBox(page, pdfium.out)) {
    const b = readRectF(pdfium);
    if (!isEmpty(b)) box = b;
  }
  return { box, rotate: (x.FPDFPage_GetRotation(page) & 3) * 90 };
}
