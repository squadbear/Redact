// Quick roundtrip check: node bench/docx/quick-rt.mjs <id> [--accept] [--remove-comments]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { openDocx } = await jiti.import("../../src/core/docx/extract.ts");
const { rewriteDocx } = await jiti.import("../../src/core/docx/rewrite.ts");
const { validateDocxPackage } = await jiti.import("../../src/core/docx/validate.ts");
const H = await jiti.import("../../tests/unit/docx-gt.ts");
const id = process.argv[2];
const gt = JSON.parse(readFileSync(`tests/corpus/out/gt/${id}.json`, "utf8"));
const bytes = new Uint8Array(readFileSync(`tests/corpus/out/docx/${id}.docx`));
const doc = await openDocx(bytes);
const reps = H.gtReplacements(doc.extraction.text, gt.mentions);
const res = await rewriteDocx(doc, reps, {
  acceptRevisions: process.argv.includes("--accept"),
  removeComments: process.argv.includes("--remove-comments"),
});
const out = process.env.OUT ?? resolve(tmpdir(), "pseudoano-bench/docx/rt");
mkdirSync(out, { recursive: true });
writeFileSync(`${out}/${id}.docx`, res.bytes);
console.log(
  "applied",
  res.applied,
  "skipped",
  res.skipped.length,
  "changed",
  res.partsChanged,
  "removed",
  res.partsRemoved,
  "scrubbed",
  res.scrubbed,
  res.timings,
);
console.log("validate", await validateDocxPackage(res.bytes));
const doc2 = await openDocx(res.bytes);
const core = [...new Set(gt.mentions.filter((m) => m.core).map((m) => m.text))];
const left = H.countForms(doc2.extraction.text, core);
console.log("residue in re-extracted text:", [...left]);
const r = H.residueTexts(doc2.parts);
console.log("residue stripped:", [...H.countForms(r.stripped, core)], "raw:", [...H.countForms(r.raw, core)]);
if (process.argv.includes("--print")) console.log(doc2.extraction.text);
