#!/usr/bin/env node
// Runs the reference decoder (q8, onnxruntime-node) over the corpus and caches the spans per document.
//
//   node scripts/with-lock.mjs node bench/accuracy/infer.mjs --source=gt --mode=page [--docs=<regex>] [--force]
//
//   --source=gt    GT plainText (pages split on "\f")
//   --source=ext   text extracted from the real PDF/DOCX (bench/accuracy/extract.mjs)
//   --mode=page    one predict() call per page (offsets shifted into the "\f"-joined document text)
//   --mode=doc     one predict() call for the whole document ("\f" replaced by "\n", same length -> same offsets)
//
// Cache: $ACC_CACHE (default <os tmpdir>/pseudoano-bench/accuracy/cache)/<source>-<mode>/<docId>.json
//   { id, source, mode, text, pageStarts, spans: [{start,end,label,score,margin}], stats }
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { extractFile } from "./extract.mjs";
import { PIIDetector } from "./ref-decoder.mjs";

export const ROOT = resolve(import.meta.dirname, "..", "..");
export const CORPUS = resolve(ROOT, "tests/corpus/out");
export const CACHE = process.env.ACC_CACHE ?? resolve(tmpdir(), "pseudoano-bench/accuracy/cache");

/** Documents evaluated by default: everything except the 100/200/500-page scale documents (same generator as the
 *  smaller ones; they are used for throughput/memory, not accuracy). */
export const DEFAULT_DOCS = /^(?!scale-(100|200|500)p)/;

export async function loadPages(d, source) {
  if (source === "gt") return JSON.parse(readFileSync(join(CORPUS, d.gt), "utf8")).plainText.split("\f");
  return extractFile(join(CORPUS, d.file), d.format);
}

export function cachePath(source, mode, id) {
  return join(CACHE, `${source}-${mode}`, `${id}.json`);
}

async function main() {
  const args = Object.fromEntries(
    process.argv.slice(2).map((a) => {
      const [k, v] = a.replace(/^--/, "").split("=");
      return [k, v ?? true];
    }),
  );
  const source = args.source ?? "gt";
  const mode = args.mode ?? "page";
  const filter = args.docs ? new RegExp(args.docs) : DEFAULT_DOCS;
  const manifest = JSON.parse(readFileSync(join(CORPUS, "manifest.json"), "utf8"));
  const docs = manifest.documents.filter((d) => filter.test(d.id));
  mkdirSync(join(CACHE, `${source}-${mode}`), { recursive: true });
  const todo = docs.filter((d) => args.force || !existsSync(cachePath(source, mode, d.id)));
  console.log(`[infer] source=${source} mode=${mode}: ${todo.length}/${docs.length} documents to run`);
  if (!todo.length) return;
  const t0 = performance.now();
  const det = await PIIDetector.load({ dtype: "q8" });
  console.log(`[infer] model loaded in ${Math.round(performance.now() - t0)} ms`);
  const tot = { chars: 0, contentTokens: 0, positions: 0, calls: 0, modelMs: 0, wallMs: 0 };
  for (const d of todo) {
    const pages = await loadPages(d, source);
    const text = pages.join("\f");
    const pageStarts = [];
    {
      let o = 0;
      for (const p of pages) {
        pageStarts.push(o);
        o += p.length + 1;
      }
    }
    const before = { ...det.stats };
    const w0 = performance.now();
    let spans = [];
    if (mode === "page") {
      for (let p = 0; p < pages.length; p++) {
        const sp = await det.predict(pages[p]);
        for (const s of sp)
          spans.push({
            start: s.start + pageStarts[p],
            end: s.end + pageStarts[p],
            label: s.label,
            score: s.score,
            margin: s.margin,
          });
      }
    } else {
      const sp = await det.predict(text.replaceAll("\f", "\n"));
      spans = sp.map((s) => ({ start: s.start, end: s.end, label: s.label, score: s.score, margin: s.margin }));
    }
    const wallMs = performance.now() - w0;
    const stats = Object.fromEntries(Object.keys(det.stats).map((k) => [k, det.stats[k] - before[k]]));
    stats.wallMs = wallMs;
    stats.chars = text.length;
    stats.pages = pages.length;
    for (const k of Object.keys(tot)) tot[k] += stats[k] ?? 0;
    writeFileSync(
      cachePath(source, mode, d.id),
      JSON.stringify({ id: d.id, source, mode, text, pageStarts, spans, stats }),
    );
    console.log(
      `[infer] ${d.id.padEnd(40)} ${String(pages.length).padStart(3)}p ${String(text.length).padStart(7)} ch ${String(stats.contentTokens).padStart(6)} tok ${String(stats.calls).padStart(4)} win ${(wallMs / 1000).toFixed(1).padStart(6)} s  ${spans.length} spans`,
    );
  }
  console.log(
    `[infer] total ${tot.chars} chars, ${tot.contentTokens} tokens, ${tot.calls} windows (${tot.positions} positions), model ${(tot.modelMs / 1000).toFixed(1)} s, wall ${(tot.wallMs / 1000).toFixed(1)} s, ` +
      `${Math.round(tot.positions / (tot.modelMs / 1000))} positions/s, ${Math.round(tot.contentTokens / (tot.wallMs / 1000))} text tokens/s`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
