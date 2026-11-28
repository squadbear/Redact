// Fits the build in dist/ to Cloudflare Workers static assets. wrangler.jsonc runs it before every deploy, after
// `pnpm run build`. Running it twice is harmless.
//  - gzips the ONNX runtime WASM (over the 25 MiB asset limit as it is); worker.js serves the compressed file
//  - writes dist/_headers: cross-origin isolation for every static asset, long caching for the hashed ones
//  - fails if any file is still over the limit
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { IMMUTABLE, ISOLATION_HEADERS } from "./headers.js";

const DIST = resolve(import.meta.dirname, "../../dist");
const ASSET_LIMIT = 25 * 1024 * 1024;
const mib = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`;

if (!existsSync(join(DIST, "index.html"))) {
  console.error("dist/index.html not found: run `pnpm run build` first.");
  process.exit(1);
}

const ort = join(DIST, "ort");
for (const name of readdirSync(ort).filter((f) => f.endsWith(".wasm"))) {
  const file = join(ort, name);
  const packed = gzipSync(readFileSync(file), { level: 9 });
  writeFileSync(`${file}.gz`, packed);
  rmSync(file);
  console.log(`ort/${name}: ${mib(statSync(`${file}.gz`).size)} gzipped`);
}

const rule = (path, headers) => [path, ...Object.entries(headers).map(([k, v]) => `  ${k}: ${v}`)].join("\n");
writeFileSync(
  join(DIST, "_headers"),
  `${rule("/*", ISOLATION_HEADERS)}\n${rule("/assets/*", { "Cache-Control": IMMUTABLE })}\n`,
);

const tooLarge = readdirSync(DIST, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name))
  .filter((file) => statSync(file).size > ASSET_LIMIT);
for (const file of tooLarge) console.error(`${relative(DIST, file)} is ${mib(statSync(file).size)}: over 25 MiB.`);
if (tooLarge.length > 0) process.exit(1);
