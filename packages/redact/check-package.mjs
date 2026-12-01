import { access } from "node:fs/promises";
import { join } from "node:path";

// npm can pack a manifest without its build output. Require the launcher and browser assets before packing.
for (const path of [
  "cli.mjs",
  "index.mjs",
  "index.d.ts",
  "LICENSE",
  "NOTICE",
  "ui/app/index.html",
  "ui/ort/ort-wasm-simd-threaded.asyncify.wasm",
  "ui/pdfjs/standard_fonts",
  "ui/THIRD-PARTY-LICENSES.txt",
]) {
  try {
    await access(join(import.meta.dirname, "dist", path));
  } catch {
    throw new Error(`Missing dist/${path}. Run pnpm run build:local at the repository root before packing the CLI.`);
  }
}
