#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import v8 from "node:v8";
// Structured-clone size (v8.serialize = the format postMessage uses) of the viewer model vs the full extraction.
//   node bench/docx/clone-size.mjs  -> prints JSON rows (sizes only, not timed)
import { createJiti } from "jiti";

const ROOT = resolve(import.meta.dirname, "../..");
const VAR = process.env.DOCX_TMP
  ? resolve(process.env.DOCX_TMP, "variants")
  : resolve(tmpdir(), "pseudoano-bench/docx/variants");
const jiti = createJiti(import.meta.url);
const { openDocx, toViewerModel } = await jiti.import(resolve(ROOT, "src/core/docx/extract.ts"));
const rows = [];
for (const id of ["lean-0050p", "lean-0200p", "lean-0500p", "word-0500p", "lean-2000p"]) {
  const f = resolve(VAR, `${id}.docx`);
  if (!existsSync(f)) continue;
  const doc = await openDocx(new Uint8Array(readFileSync(f)));
  const ex = doc.extraction;
  const mb = (n) => Math.round((n / 1048576) * 100) / 100;
  rows.push({
    id,
    chars: ex.text.length,
    viewerModelMB: mb(v8.serialize(toViewerModel(ex)).length),
    fullExtractionMB: mb(v8.serialize(ex).length),
    segmentsMB: mb(v8.serialize(ex.segments).length),
    textMB: mb(v8.serialize(ex.text).length),
    xmlStringsMB: mb(doc.parts.reduce((a, p) => a + p.xml.length * (/[^\u0000-ÿ]/.test(p.xml) ? 2 : 1), 0)),
  });
}
console.log(JSON.stringify(rows));
