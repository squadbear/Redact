#!/usr/bin/env node --expose-gc
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
// One measurement in a fresh Node process (so maxRSS is the peak of exactly this operation).
//   node --expose-gc bench/docx/node-child.mjs <file.docx> <op> [gt.json] [runs]
// op: extract | rewrite | rewrite-only (gt.json = precomputed replacements) | mammoth | xmldom | fflate-unzip
// Prints one JSON line: { op, runs: [ms...], peakRssMB, baseRssMB, retainedMB, ... }
import { createJiti } from "jiti";

const ROOT = resolve(import.meta.dirname, "../..");
const jiti = createJiti(import.meta.url);
const [file, op, gtFile, runsArg] = process.argv.slice(2);
const runs = Number(runsArg ?? 3);
const { openDocx } = await jiti.import(resolve(ROOT, "src/core/docx/extract.ts"));
const { rewriteDocx } = await jiti.import(resolve(ROOT, "src/core/docx/rewrite.ts"));
const { fflateInflater, fflateDeflater } = await jiti.import(resolve(ROOT, "src/core/docx/zip.ts"));
const { gtReplacements } = await jiti.import(resolve(ROOT, "tests/unit/docx-gt.ts"));
const mammoth = (await import("mammoth")).default;
const { DOMParser } = await import("@xmldom/xmldom");
const { unzipSync, strFromU8 } = await import("fflate");

const bytes = new Uint8Array(readFileSync(file));
const gt = gtFile ? JSON.parse(readFileSync(gtFile, "utf8")) : null;
const inflater = process.env.INFLATER === "fflate" ? fflateInflater : undefined;
const deflater = process.env.DEFLATER === "fflate" ? fflateDeflater : undefined;
const mb = (b) => Math.round((b / 1048576) * 10) / 10;
globalThis.gc();
const base = process.memoryUsage();
const baseRss = process.resourceUsage().maxRSS * 1024;
const times = [];
let keep = null;
let info = {};
for (let i = 0; i < runs; i++) {
  keep = null;
  globalThis.gc();
  const t0 = performance.now();
  if (op === "extract") {
    keep = await openDocx(bytes, { inflater });
    info = {
      chars: keep.extraction.text.length,
      segments: keep.extraction.segments.length,
      paragraphs: keep.extraction.paragraphs.length,
      timings: keep.extraction.stats.timings,
    };
  } else if (op === "rewrite") {
    const doc = await openDocx(bytes, { inflater });
    const t1 = performance.now();
    const reps = gtReplacements(doc.extraction.text, gt.mentions);
    const t2 = performance.now();
    const res = await rewriteDocx(doc, reps, { deflater });
    keep = res.bytes;
    info = {
      openMs: t1 - t0,
      matchMs: t2 - t1,
      rewriteMs: performance.now() - t2,
      editMs: res.timings.editMs,
      zipMs: res.timings.zipMs,
      replacements: reps.length,
      outBytes: res.bytes.length,
    };
  } else if (op === "rewrite-only") {
    // gtFile = precomputed replacements JSON
    const reps = gt;
    const doc = await openDocx(bytes, { inflater });
    const res = await rewriteDocx(doc, reps, { deflater });
    keep = res.bytes;
    (info.open ??= []).push(res.timings.openMs + (performance.now() - t0 - res.timings.totalMs));
    (info.edit ??= []).push(res.timings.editMs);
    (info.zip ??= []).push(res.timings.zipMs);
    info.replacements = reps.length;
    info.outBytes = res.bytes.length;
  } else if (op === "mammoth") {
    keep = (await mammoth.extractRawText({ buffer: Buffer.from(bytes) })).value;
    info = { chars: keep.length };
  } else if (op === "xmldom") {
    const files = unzipSync(bytes, { filter: (f) => f.name === "word/document.xml" });
    const xml = strFromU8(files["word/document.xml"]);
    const t1 = performance.now();
    keep = new DOMParser().parseFromString(xml, "application/xml");
    const ts = keep.getElementsByTagName("w:t");
    let n = 0;
    for (let k = 0; k < ts.length; k++) n += ts[k].textContent.length;
    info = { unzipMs: t1 - t0, parseAndWalkMs: performance.now() - t1, chars: n };
  } else if (op === "fflate-unzip") {
    keep = unzipSync(bytes);
    info = { entries: Object.keys(keep).length };
  } else throw new Error(`unknown op ${op}`);
  times.push(performance.now() - t0);
}
globalThis.gc();
const after = process.memoryUsage();
console.log(
  JSON.stringify({
    op,
    runs: times,
    info,
    baseRssMB: mb(baseRss),
    peakRssMB: mb(process.resourceUsage().maxRSS * 1024),
    peakDeltaMB: mb(process.resourceUsage().maxRSS * 1024 - baseRss),
    retainedHeapMB: mb(after.heapUsed - base.heapUsed),
    retainedBuffersMB: mb(after.arrayBuffers - base.arrayBuffers),
    keepAlive: keep ? 1 : 0,
  }),
);
