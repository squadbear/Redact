// Document and collection limits. PROVISIONAL: derived from partial benchmark results (2026-11-27, Apple M1 Max,
// headless Chromium 159). Re-run bench/* and the e2e performance suite and update these numbers.
//
// Evidence (research/*.json; PDF numbers from bench/pdf):
//  - Inference is the bottleneck. WebGPU fp16 (batch 8): ~5,400 model positions/s. WASM q8 (8 threads): ~700/s.
//    Polish legal text: ~2.76 chars/token, ~2,700 chars/page -> ~980 tokens/page -> ~1,300 positions/page with
//    512/128 windows. => WebGPU ~4 pages/s, WASM ~0.5 pages/s.
//  - PDF extraction (PDFium, worker): ~4 ms/page; 500 pages ~1.9 s. pdf.js render: ~20 ms/page at 1.5x.
//  - PDF true redaction (PDFium, clean output): ~10 ms/page up to 100 pages, ~17 ms/page at 500 (the engine re-checks
//    shared resources on every changed page); raster ~35-41 ms/page (150 dpi, OffscreenCanvas JPEG). WASM heap ~110 MB
//    for a 500-page export including the raster output (bench/pdf/pdfium/run.mjs).
//  - DOCX: 500-page Word-like file (30 MB XML) extracts in ~0.3 s, rewrites in ~0.7 s; 1,000 pages lean ~0.2 s.
//  - Corpus scale tests verified end-to-end up to 500 pages (1.38 M chars, ~19k mentions).
//  - Memory: model load peak (renderer) ~3.4 GB WebGPU fp16 (external-data), ~2.1 GB WASM q8 (external-data);
//    steady state ~1.6 GB / ~1.2 GB. Page geometry ~12 bytes/char (500 pages ~17 MB) -> kept in IndexedDB, not RAM.

export const LIMITS = {
  /** Hard cap: largest size verified end-to-end. Larger files are rejected with an explanation. */
  maxPagesPerDocument: 500,
  /** Hard cap on characters per document (500 dense pages ~1.4 M chars). */
  maxCharsPerDocument: 1_600_000,
  /** File-size hard caps (bytes). PDFs with many scanned images get big quickly; PDFium loads the whole file in WASM. */
  maxPdfBytes: 200 * 1024 * 1024,
  maxDocxBytes: 100 * 1024 * 1024,
  /** Soft warning: estimated processing time above ~60 s. Depends on the backend actually in use. */
  warnPagesWebGpu: 250,
  warnPagesWasm: 40,
  /** Collection-level soft warning (total pages queued in one project). */
  warnProjectPages: 5_000,
  /** Approximate throughput used for ETA estimates (pages/second). Updated at runtime from measured speed. */
  pagesPerSecondWebGpu: 4,
  pagesPerSecondWasm: 0.5,
  /** Viewer: max rendered PDF page bitmaps kept in memory (LRU). 1.5x page bitmap ~17 MB. */
  maxRenderedPages: 8,
  /** Unload the model after this much idle time to give back ~1.5-3 GB of memory (0 = never). */
  modelIdleUnloadMs: 10 * 60 * 1000,
} as const;

export type Limits = typeof LIMITS;
