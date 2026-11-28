// Lazy pdf.js loader for the viewer (main thread + pdf.js' own worker). Loaded on first PDF view only.
import type { PDFDocumentLoadingTask } from "pdfjs-dist";

type PdfJs = typeof import("pdfjs-dist");
let mod: Promise<PdfJs> | undefined;

export function loadPdfJs(): Promise<PdfJs> {
  mod ??= (async () => {
    const [pdfjs, worker] = await Promise.all([
      import("pdfjs-dist"),
      import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
    ]);
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    return pdfjs;
  })();
  mod.catch(() => {
    mod = undefined;
  });
  return mod;
}

/** Opens a PDF for rendering. The buffer is transferred to pdf.js' worker (detached afterwards). */
export async function openPdf(bytes: ArrayBuffer): Promise<PDFDocumentLoadingTask> {
  const pdfjs = await loadPdfJs();
  return pdfjs.getDocument({
    data: new Uint8Array(bytes),
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
    iccUrl: "/pdfjs/iccs/",
    wasmUrl: "/pdfjs/wasm/",
    enableXfa: false,
    verbosity: 0,
  });
}
