/// <reference types="vitest/config" />

import { execFileSync } from "node:child_process";
import {
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, dirname, extname, join, normalize, resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { type Connect, defineConfig, type Plugin } from "vite";
import { agentDocumentHeaders } from "./deploy/cloudflare/headers.js";
import { renderAgentFiles, renderPages } from "./site/pages.mjs";

const ROOT = import.meta.dirname;
// Model weights live outside /public so they are not duplicated into dist/ (1.5 GB). Served at /models/.
const MODELS_DIR = resolve(ROOT, "models");

/**
 * Where Node finds package `name` when it is imported from a file in `from`: the nearest node_modules that has it,
 * walking up. A dependency of a dependency is therefore looked up from that dependency's own (real) directory, which
 * is the only place pnpm puts it.
 */
function packageDir(name: string, from: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = basename(dir) === "node_modules" ? join(dir, name) : join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dirname(dir) === dir) return null;
  }
}

function installedDir(name: string, from: string): string {
  const dir = packageDir(name, from);
  if (!dir) throw new Error(`${name} is not installed: run \`pnpm install\`.`);
  return dir;
}

// transformers.js pins its own onnxruntime-web build; its WASM must match exactly, so it is the copy transformers.js
// itself resolves, not the one in package.json. Served at /ort/.
const ORT_DIR = join(installedDir("onnxruntime-web", installedDir("@huggingface/transformers", ROOT)), "dist");

// pdf.js static assets (standard fonts, CMaps, ICC profiles, image-decoder WASM). Served at /pdfjs/.
const PDFJS_DIR = installedDir("pdfjs-dist", ROOT);
const PDFJS_ASSET_DIRS = ["standard_fonts", "cmaps", "iccs", "wasm"];

const ISOLATION_HEADERS = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

const MIME: Record<string, string> = {
  ".json": "application/json",
  ".onnx": "application/octet-stream",
  ".wasm": "application/wasm",
  ".mjs": "text/javascript",
  ".js": "text/javascript",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".bcmap": "application/octet-stream",
  ".pfb": "application/octet-stream",
  ".ttf": "font/ttf",
  ".icc": "application/vnd.iccprofile",
};

type Mountable = { middlewares: Connect.Server };
function staticMount(prefix: string, dir: string): (server: Mountable) => void {
  return (server) => {
    server.middlewares.use((req, res, next) => {
      if (!req.url?.startsWith(prefix)) return next();
      const rel = decodeURIComponent(req.url.slice(prefix.length).split("?")[0]);
      const file = normalize(join(dir, rel));
      if (!file.startsWith(dir) || !existsSync(file) || !statSync(file).isFile()) {
        res.statusCode = 404;
        return res.end();
      }
      const st = statSync(file);
      res.setHeader("Content-Type", MIME[extname(file)] ?? "application/octet-stream");
      res.setHeader("Content-Length", String(st.size));
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      for (const [k, v] of Object.entries(ISOLATION_HEADERS)) res.setHeader(k, v);
      createReadStream(file).pipe(res);
    });
  };
}

// ---- build provenance and licences (shown in Settings → About; see src/config/brand.ts) ----

const PKG = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")) as {
  version: string;
  repository?: string | { url?: string };
  dependencies?: Record<string, string>;
};

/** Public repository of this build: VITE_SOURCE_URL, else `repository` in package.json. */
function sourceUrl(): string {
  const raw =
    process.env.VITE_SOURCE_URL ?? (typeof PKG.repository === "string" ? PKG.repository : PKG.repository?.url) ?? "";
  return raw
    .replace(/^git\+/, "")
    .replace(/^github:/, "https://github.com/")
    .replace(/\.git$/, "")
    .replace(/\/$/, "");
}

function sourceCommit(): string {
  if (process.env.VITE_SOURCE_COMMIT) return process.env.VITE_SOURCE_COMMIT;
  try {
    return execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: ROOT, stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return "";
  }
}

const NOTICES_FILE = "THIRD-PARTY-LICENSES.txt";
const RULE = "=".repeat(100);

/**
 * Licence texts of every package a production install brings in: `dependencies` in package.json and everything they
 * depend on. Optional dependencies (platform-specific binaries) and optional peers are left out. The packages are
 * read from node_modules, so this does not depend on the lockfile format.
 */
function thirdPartyNotices(): string {
  type Manifest = {
    name: string;
    version: string;
    license?: unknown;
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  };
  const installed = new Map<string, { dir: string; license: string }>();
  const visit = (name: string, from: string): void => {
    const dir = packageDir(name, from);
    if (!dir) return;
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest;
    const id = `${manifest.name} ${manifest.version}`;
    if (installed.has(id)) return;
    installed.set(id, { dir, license: typeof manifest.license === "string" ? manifest.license : "see package" });
    const peers = Object.keys(manifest.peerDependencies ?? {}).filter(
      (peer) => !manifest.peerDependenciesMeta?.[peer]?.optional,
    );
    for (const dependency of [...Object.keys(manifest.dependencies ?? {}), ...peers]) visit(dependency, dir);
  };
  for (const name of Object.keys(PKG.dependencies ?? {})) visit(name, ROOT);

  const groups = new Map<string, { license: string; names: string[] }>();
  for (const [name, { dir, license }] of [...installed].sort((x, y) => x[0].localeCompare(y[0]))) {
    // every licence file: @embedpdf/pdfium ships LICENSE (its wrapper, MIT) and LICENSE.pdfium (PDFium itself)
    const files = readdirSync(dir)
      .filter((f) => /^(licen[cs]e|copying)([.-]|$)/i.test(f))
      .sort();
    const text = files.length
      ? files
          .map((f) => readFileSync(join(dir, f), "utf8").replace(/\r\n/g, "\n").trim())
          .join(`\n\n${"-".repeat(40)}\n\n`)
      : `(The package ships no licence file; it declares "${license}".)`;
    const key = `${license}\n${text}`;
    const group = groups.get(key) ?? { license, names: [] };
    group.names.push(name);
    groups.set(key, group);
  }
  const sections = [...groups.entries()]
    .sort((a, b) => a[1].names[0].localeCompare(b[1].names[0]))
    .map(
      ([key, g]) =>
        `${RULE}\n${g.names.join(", ")}\nLicence: ${g.license}\n${RULE}\n\n${key.slice(g.license.length + 1)}`,
    );
  // files bundled from this repository under their own licence
  for (const [name, licence, file] of [
    ["Liberation Sans 2.1.5 (src/assets/fonts)", "OFL-1.1", "src/assets/fonts/LiberationSans-LICENSE.txt"],
  ]) {
    const text = readFileSync(resolve(ROOT, file), "utf8").replace(/\r\n/g, "\n").trim();
    sections.push(`${RULE}\n${name}\nLicence: ${licence}\n${RULE}\n\n${text}`);
  }
  const header = readFileSync(resolve(ROOT, "NOTICE"), "utf8").trim();
  return `${header}\n\n\nThird-party packages in this build\n\n${sections.join("\n\n\n")}\n`;
}

function localAssets(): Plugin {
  return {
    name: "pseudoano-local-assets",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: NOTICES_FILE, source: thirdPartyNotices() });
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split("?")[0] !== `/${NOTICES_FILE}`) return next();
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end(thirdPartyNotices());
      });
      staticMount("/models/", MODELS_DIR)(server);
      staticMount("/ort/", ORT_DIR)(server);
      for (const d of PDFJS_ASSET_DIRS) staticMount(`/pdfjs/${d}/`, join(PDFJS_DIR, d))(server);
    },
    configurePreviewServer(server) {
      staticMount("/models/", MODELS_DIR)(server);
      staticMount("/ort/", ORT_DIR)(server);
      for (const d of PDFJS_ASSET_DIRS) staticMount(`/pdfjs/${d}/`, join(PDFJS_DIR, d))(server);
    },
    writeBundle(opts, bundle) {
      // ORT's WASM is loaded from /ort/ (wasmPaths in the inference worker). The 27 MB copy Rollup emits for ORT's
      // `new URL(..., import.meta.url)` fallback is never fetched, so it is dropped from the output.
      for (const name of Object.keys(bundle)) {
        if (/(^|\/)ort-wasm-simd-threaded[^/]*\.wasm$/.test(name))
          rmSync(resolve(opts.dir ?? "dist", name), { force: true });
      }
      // Ship ORT runtime files with the build; model weights are deployed separately (see scripts/fetch-model.mjs).
      const out = resolve(opts.dir ?? "dist", "ort");
      mkdirSync(out, { recursive: true });
      // Only the asyncify build: it is the one `onnxruntime-web/webgpu` (what transformers.js imports) loads, for
      // the WebGPU and the WASM backend alike. The jsep and plain builds (41 MiB) were never fetched.
      for (const f of ["ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.wasm"]) {
        if (existsSync(join(ORT_DIR, f))) cpSync(join(ORT_DIR, f), join(out, f));
      }
      for (const d of PDFJS_ASSET_DIRS) {
        if (existsSync(join(PDFJS_DIR, d)))
          cpSync(join(PDFJS_DIR, d), resolve(opts.dir ?? "dist", "pdfjs", d), { recursive: true });
      }
    },
  };
}

function publicPages(): Plugin {
  const pages = renderPages();
  const agentFiles = renderAgentFiles();
  const previousWalkthrough = "/guides/review-two-documents-with-a-local-model";
  const walkthrough = "/guides/review-documents-with-a-hosted-ai-agent/";
  const home = pages.get("/");
  if (!home) throw new Error("The public site needs a homepage.");
  const sitemap = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...Array.from(pages.keys(), (route) => `  <url><loc>https://redact.squadbear.com${route}</loc></url>`),
    "</urlset>",
    "",
  ].join("\n");
  return {
    name: "redact-public-pages",
    transformIndexHtml: {
      order: "pre",
      handler(_, context) {
        if (context.filename !== resolve(ROOT, "index.html")) return;
        return {
          html: home,
          tags: [{ tag: "script", attrs: { type: "module", src: "/site/legacy-session.ts" }, injectTo: "head" }],
        };
      },
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url || (req.method !== "GET" && req.method !== "HEAD")) return next();
        const { pathname, search } = new URL(req.url, "http://localhost");
        const markdown = agentFiles.get(pathname);
        if (markdown !== undefined) {
          res.writeHead(200, { ...ISOLATION_HEADERS, ...agentDocumentHeaders(pathname) });
          return res.end(req.method === "HEAD" ? undefined : markdown);
        }
        if (pathname === previousWalkthrough || pathname === previousWalkthrough + "/") {
          res.writeHead(308, { ...ISOLATION_HEADERS, Location: walkthrough + search });
          return res.end();
        }
        if (pathname === "/sitemap.xml") {
          res.writeHead(200, { ...ISOLATION_HEADERS, "Content-Type": "application/xml; charset=utf-8" });
          return res.end(sitemap);
        }
        if (pathname === "/") return next();
        if (pages.has(`${pathname}/`) || pathname === "/app") {
          res.writeHead(308, { ...ISOLATION_HEADERS, Location: `${pathname}/${search}` });
          return res.end();
        }
        const html = pages.get(pathname);
        if (!html) return next();
        res.writeHead(200, { ...ISOLATION_HEADERS, "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = new URL(req.url ?? "/", "http://localhost").pathname;
        if (agentFiles.has(path)) {
          for (const [key, value] of Object.entries(agentDocumentHeaders(path))) res.setHeader(key, value);
        }
        next();
      });
    },
    generateBundle() {
      for (const [path, markdown] of agentFiles) {
        this.emitFile({ type: "asset", fileName: path.slice(1), source: markdown });
      }
      for (const [path, html] of pages) {
        if (path !== "/") this.emitFile({ type: "asset", fileName: `${path.slice(1)}index.html`, source: html });
      }
      this.emitFile({ type: "asset", fileName: "sitemap.xml", source: sitemap });
      this.emitFile({
        type: "asset",
        fileName: "_redirects",
        source: [previousWalkthrough, previousWalkthrough + "/"].map((path) => `${path} ${walkthrough} 301\n`).join(""),
      });
    },
  };
}

/** The packaged workspace has no public site links and its loopback CSP allows only external scripts. */
function launcherPage(): Plugin {
  return {
    name: "redact-launcher-page",
    transformIndexHtml: {
      order: "pre",
      handler: (html) => html.replace(/<!-- hosted-only -->[\s\S]*?<!-- \/hosted-only -->/g, ""),
    },
  };
}

export default defineConfig(({ mode }) => {
  const local = mode === "localhost";
  const version = local
    ? JSON.parse(readFileSync(resolve(ROOT, "packages/redact/package.json"), "utf8")).version
    : PKG.version;
  return {
    appType: "mpa",
    plugins: [react(), tailwindcss(), localAssets(), local ? launcherPage() : publicPages()],
    publicDir: local ? false : "public",
    resolve: { alias: { "@": resolve(ROOT, "src") } },
    define: {
      __APP_VERSION__: JSON.stringify(version),
      __APP_COMMIT__: JSON.stringify(sourceCommit()),
      __SOURCE_URL__: JSON.stringify(sourceUrl()),
    },
    server: { port: Number(process.env.PORT ?? 5173), strictPort: false, headers: ISOLATION_HEADERS },
    preview: { port: Number(process.env.PORT ?? 4173), headers: ISOLATION_HEADERS },
    worker: { format: "es" },
    // Served as they are, not pre-bundled: a dependency the dev server discovers late (the document worker imports PDFium
    // on the first PDF) would otherwise make it re-optimise and reload the page.
    optimizeDeps: { exclude: ["@huggingface/transformers", "@embedpdf/pdfium", "onnxruntime-web"] },
    build: {
      outDir: local ? "packages/redact/dist/ui" : "dist",
      target: "es2023",
      sourcemap: true,
      chunkSizeWarningLimit: 4000,
      rolldownOptions: {
        input: local
          ? [resolve(ROOT, "app/index.html")]
          : [resolve(ROOT, "app/index.html"), resolve(ROOT, "index.html")],
      },
    },
    // Unit tests only; browser end-to-end specs in tests/e2e run under Playwright (playwright.config.ts).
    test: { include: ["tests/unit/**/*.test.ts"] },
  };
});
