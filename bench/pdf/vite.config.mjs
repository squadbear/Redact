// Bench-only wrapper around the app's vite.config.ts (unchanged): pre-bundles the PDF dependencies so Vite never
// re-optimizes (and reloads the page) in the middle of a run, and uses a private dep cache so parallel benches
// (other roots) do not invalidate each other's cache.

import { tmpdir } from "node:os";
import { resolve } from "node:path";
import base from "../../vite.config.ts";

const TMP = process.env.PDF_TMP ?? resolve(tmpdir(), "pseudoano-bench/pdf");

export default {
  ...base,
  cacheDir: resolve(TMP, "vite-cache"),
  optimizeDeps: {
    ...base.optimizeDeps,
    include: ["pdfjs-dist", "pdf-lib", "@pdf-lib/fontkit"],
    entries: ["index.html", "worker.js"],
  },
  server: { ...base.server, hmr: false, watch: null, fs: { allow: [resolve(import.meta.dirname, "../.."), TMP] } },
};
