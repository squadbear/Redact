#!/usr/bin/env node
// Deterministic synthetic corpus generator (PDF + DOCX + ground truth) for pseudoano.
// Usage: node scripts/corpus/generate.mjs [--only=<collection>[,<collection>]] [--seed=<seed>] [--jobs=<n>] [--out=<dir>]
// Output: tests/corpus/out/{pdf,docx,gt}/ + manifest.json   (see scripts/corpus/README.md)
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Chrome } from "./chrome.mjs";
import { EntityRegistry } from "./model.mjs";
import { produce } from "./pipeline.mjs";
import { Rng } from "./rng.mjs";
import { caseKowalski } from "./templates/case-kowalski.mjs";
import { edgeDocs } from "./templates/edge.mjs";
import { invoices2025 } from "./templates/invoices2025.mjs";
import { scaleDocs } from "./templates/scale.mjs";
import { World } from "./world.mjs";

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split("=")));
const SEED = args.seed ?? process.env.CORPUS_SEED ?? "pseudoano-corpus-v1";
const ONLY = args.only ? new Set(args.only.split(",")) : null;
const JOBS = Number(args.jobs ?? 3);
if (ONLY && !args.out) {
  console.error("--only writes a partial manifest; pass --out=<dir> so the shared tests/corpus/out stays complete");
  process.exit(2);
}
const ROOT = resolve(import.meta.dirname, "..", "..");
const FINAL = args.out ? resolve(args.out) : resolve(ROOT, "tests/corpus/out");
// Build into a sibling temp dir and swap it in at the end, so readers never see a half-written corpus.
const OUT = `${FINAL}.tmp-${process.pid}`;

const t0 = performance.now();
rmSync(OUT, { recursive: true, force: true });
for (const d of ["pdf", "docx", "gt"]) mkdirSync(join(OUT, d), { recursive: true });

const rng = new Rng(SEED);
const reg = new EntityRegistry();
const world = new World(rng.fork("world"), reg);

// Spec construction is deterministic and independent of --only (every collection uses its own forked stream).
const collections = {
  "case-kowalski": () => caseKowalski(world, rng.fork("case-kowalski")),
  "invoices-2025": () => invoices2025(world, rng.fork("invoices-2025")),
  edge: () => edgeDocs(world, rng.fork("edge")),
  scale: () => scaleDocs(world, rng.fork("scale")),
};
const specs = [];
for (const [name, make] of Object.entries(collections)) {
  const docs = make();
  if (!ONLY || ONLY.has(name)) specs.push(...docs);
}
// Header/footer callbacks may create entities lazily; call them once here, in spec order, so ids stay deterministic.
for (const s of specs)
  for (const f of [s.header, s.footer])
    if (f) {
      f(1, 2);
      f(null, 2);
    }

// Chrome workers: each owns a page; docs are distributed round-robin by descending size so the big ones start first.
const chromes = await Promise.all(
  [...Array(JOBS)].map(async () => {
    const c = new Chrome();
    await c.start();
    return c;
  }),
);
const queue = specs.map((s, i) => ({ s, i })).sort((a, b) => (b.s.targetPages ?? 1) - (a.s.targetPages ?? 1));
const results = new Array(specs.length);
await Promise.all(
  chromes.map(async (c) => {
    for (let job; (job = queue.shift()); ) {
      const ts = performance.now();
      try {
        results[job.i] = await produce(job.s, c, OUT);
      } catch (e) {
        console.error(`FAILED ${job.s.id}: ${e.stack}`);
        process.exitCode = 1;
        results[job.i] = [];
      }
      const r = results[job.i];
      console.log(
        `${job.s.id.padEnd(40)} ${r.map((x) => `${x.entry.format}:${x.entry.pages}p ${(x.entry.bytes / 1e6).toFixed(2)}MB ${x.entry.mentions}m`).join("  ")}  ${((performance.now() - ts) / 1000).toFixed(1)}s`,
      );
    }
  }),
);
await Promise.all(chromes.map((c) => c.stop()));

const documents = results.flat().map((r) => r.entry);
const manifest = { version: 1, seed: SEED, generatedAt: new Date().toISOString(), documents, entities: reg.toJSON() };
writeFileSync(join(OUT, "manifest.json"), JSON.stringify(manifest, null, 1));
const secs = (performance.now() - t0) / 1000;
if (process.exitCode) {
  console.error(`\nGeneration had failures; previous corpus left untouched, partial output in ${OUT}`);
  process.exit(1);
}
if (existsSync(FINAL)) renameSync(FINAL, `${FINAL}.old-${process.pid}`);
renameSync(OUT, FINAL);
rmSync(`${FINAL}.old-${process.pid}`, { recursive: true, force: true });
console.log(
  `\n${documents.length} files, ${manifest.entities.length} entities, ${documents.reduce((a, d) => a + d.mentions, 0)} mentions, ${(documents.reduce((a, d) => a + d.bytes, 0) / 1e6).toFixed(1)} MB in ${secs.toFixed(1)}s → ${FINAL}`,
);
