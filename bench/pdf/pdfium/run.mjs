#!/usr/bin/env node
// PDFium browser proof: Vite dev server with the app's config, headless Chromium, PDFium in a module Web Worker
// (production loader). Extraction, true redaction (clean output, replacement labels) and raster output (OffscreenCanvas
// JPEG) on corpus documents; outputs are checked in Node with poppler's pdftotext and the Node build of the engine.
//
//   PDF_PORT=5441 PDF_TMP=<scratch> node scripts/with-lock.mjs node bench/pdf/pdfium/run.mjs [--docs=a,b] [--dpi=150]
// Writes <PDF_TMP>/pdfium-browser.json.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright";

const ROOT = resolve(import.meta.dirname, "../../..");
const PORT = Number(process.env.PDF_PORT ?? 5441);
const TMP = process.env.PDF_TMP ?? resolve(tmpdir(), "pseudoano-bench/pdfium");
const CORPUS = resolve(ROOT, "tests/corpus/out");
mkdirSync(TMP, { recursive: true });
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? true];
  }),
);
const DOCS = (
  args.docs ?? "scale-001p-pdf,ck-08-wyrok-z-uzasadnieniem,scale-025p-pdf,scale-100p-pdf,scale-500p-pdf"
).split(",");
const DPI = Number(args.dpi ?? 150);
const log = (...a) => console.log(`[pdfium ${new Date().toISOString().slice(11, 19)}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stripWs = (s) => s.replace(/\s+/g, "");

async function startVite() {
  const proc = spawn(
    "npx",
    [
      "vite",
      "bench/pdf/pdfium",
      "--config",
      "bench/pdf/pdfium/vite.config.mjs",
      "--port",
      String(PORT),
      "--strictPort",
    ],
    {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
      env: { ...process.env, PDF_TMP: TMP },
    },
  );
  let out = "";
  proc.stdout.on("data", (d) => (out += d));
  proc.stderr.on("data", (d) => (out += d));
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(`http://localhost:${PORT}/index.html`)).ok)
        return { stop: () => process.kill(-proc.pid, "SIGTERM") };
    } catch {}
    if (proc.exitCode !== null) throw new Error(`vite exited: ${out}`);
    await sleep(200);
  }
  throw new Error(`vite did not start: ${out}`);
}

/** Distinct text-layer mention texts (>= 4 characters) that never occur outside mentions: safe to search for. */
function needlesOf(id) {
  const gt = JSON.parse(readFileSync(resolve(CORPUS, "gt", `${id}.json`), "utf8"));
  const ms = gt.mentions.filter((m) => m.part !== "image-only" && m.part !== "metadata");
  let blanked = "",
    last = 0;
  for (const m of [...gt.mentions].sort((a, b) => a.start - b.start)) {
    blanked += gt.plainText.slice(last, m.start) + "\u0001";
    last = m.end;
  }
  blanked = stripWs(blanked + gt.plainText.slice(last));
  return [...new Set(ms.map((m) => m.text))].filter((t) => stripWs(t).length >= 4 && !blanked.includes(stripWs(t)));
}

function pdftotext(file) {
  return execFileSync("pdftotext", ["-enc", "UTF-8", file, "-"], { encoding: "utf8", maxBuffer: 1 << 28 });
}

const vite = await startVite();
const ctx = await chromium.launchPersistentContext(resolve(TMP, "profile"), { headless: true, channel: "chromium" });
const results = { date: new Date().toISOString(), port: PORT, dpi: DPI, docs: [] };
try {
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  const consoleLines = [];
  page.on("console", (m) => consoleLines.push(`[${m.type()}] ${m.text().slice(0, 300)}`));
  page.on("pageerror", (e) => consoleLines.push(`[pageerror] ${e.message}`));
  page.on("response", (r) => {
    if (r.status() >= 400) consoleLines.push(`[http ${r.status()}] ${r.url()}`);
  });
  await page.goto(`http://localhost:${PORT}/index.html`);
  await page.waitForFunction(() => window.bench?.ready === true, null, { timeout: 60_000 });
  page.setDefaultTimeout(0);
  const call = (cmd, a = {}) => page.evaluate(([c, x]) => window.bench.call(c, x), [cmd, a]);
  const pull = async (key) => {
    const n = await page.evaluate((k) => window.bench.blobSize(k), key);
    const parts = [];
    for (let off = 0; off < n; off += 8 << 20)
      parts.push(
        Buffer.from(await page.evaluate(([k, o]) => window.bench.blobChunk(k, o, 8 << 20), [key, off]), "base64"),
      );
    await page.evaluate((k) => window.bench.blobDrop(k), key);
    return Buffer.concat(parts);
  };
  results.crossOriginIsolated = await page.evaluate(() => window.bench.crossOriginIsolated);
  await page.evaluate(() => window.bench.spawn());
  results.init = await call("init");
  log("engine loaded in the worker:", JSON.stringify(results.init));

  // the Node build of the same engine, for comparing extraction and reading the outputs
  const E = await import(resolve(ROOT, "src/core/pdf/pdfium/index.ts"));
  const font = new Uint8Array(readFileSync(resolve(ROOT, "src/assets/fonts/LiberationSans-Regular.ttf")));
  const node = await E.createPdfium(readFileSync(resolve(ROOT, "node_modules/@embedpdf/pdfium/dist/pdfium.wasm")), {
    fallbackFont: font,
  });
  const manifest = JSON.parse(readFileSync(resolve(CORPUS, "manifest.json"), "utf8"));

  for (const id of DOCS) {
    const d = manifest.documents.find((x) => x.id === id);
    const url = `/@fs${resolve(CORPUS, d.file)}`;
    const bytes = new Uint8Array(readFileSync(resolve(CORPUS, d.file)));
    const row = { id, pages: d.pages };
    const ex = await call("extract", { url });
    const nodeTexts = E.withDocument(node, bytes, (doc) => E.documentTexts(node, doc));
    row.extract = {
      ms: Math.round(ex.ms),
      msPerPage: +(ex.ms / ex.pages).toFixed(2),
      chars: ex.chars,
      heapMB: ex.heapMB,
    };
    row.sameTextAsNode = ex.texts.every((t, i) => t === nodeTexts[i]);
    const needles = needlesOf(id);
    for (const output of ["clean", "raster"]) {
      const r = await call("redact", { url, needles, output, dpi: DPI });
      const out = await pull(r.blobKey);
      const file = resolve(TMP, `${id}.${output}.pdf`);
      writeFileSync(file, out);
      const texts = [stripWs(pdftotext(file)), stripWs(E.outputText(node, new Uint8Array(out)))];
      const leaked = needles.filter((n) => texts.some((t) => t.includes(stripWs(n))));
      row[output] = {
        ms: Math.round(r.ms),
        msPerPage: +(r.ms / d.pages).toFixed(2),
        exportMs: Math.round(r.exportMs),
        items: r.items,
        needles: needles.length,
        leaked: leaked.length,
        outKB: Math.round(out.length / 1024),
        inKB: Math.round(bytes.length / 1024),
        heapMB: r.heapMB,
        ...(output === "raster"
          ? { textLeft: texts[1].length, jpegImages: (out.toString("latin1").match(/\/DCTDecode/g) ?? []).length }
          : {}),
      };
    }
    results.docs.push(row);
    log(JSON.stringify(row));
  }
  results.console = consoleLines.filter((l) => !l.startsWith("[log]")).slice(0, 40);
} finally {
  writeFileSync(resolve(TMP, "pdfium-browser.json"), JSON.stringify(results, null, 1));
  await ctx.close();
  vite.stop();
}
log(`wrote ${resolve(TMP, "pdfium-browser.json")}`);
