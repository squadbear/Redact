// PDFium browser proof: the app's vite.config.ts (unchanged; worker format "es", isolation headers, `?url` assets)
// with this folder as root. @embedpdf/pdfium is pre-bundled up front so Vite never re-optimizes mid-run.

import { tmpdir } from "node:os";
import { resolve } from "node:path";
import base from "../../../vite.config.ts";

const TMP = process.env.PDF_TMP ?? resolve(tmpdir(), "pseudoano-bench/pdfium");

export default {
  ...base,
  cacheDir: resolve(TMP, "vite-cache"),
  optimizeDeps: { ...base.optimizeDeps, include: ["@embedpdf/pdfium"], entries: ["index.html", "worker.js"] },
  server: { ...base.server, hmr: false, watch: null, fs: { allow: [resolve(import.meta.dirname, "../../.."), TMP] } },
  build: { outDir: resolve(TMP, "dist"), emptyOutDir: true },
};
