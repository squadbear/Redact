// Quick functional check: node bench/docx/quick.mjs <file.docx>

import { readFileSync } from "node:fs";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { openDocx } = await jiti.import("../../src/core/docx/extract.ts");
const f = process.argv[2];
const doc = await openDocx(new Uint8Array(readFileSync(f)));
const ex = doc.extraction;
console.log(ex.text);
console.log("---- stories", ex.stories.map((s) => `${s.kind}:${s.part}[${s.start},${s.end})`).join(" "));
console.log("---- stats", JSON.stringify(ex.stats));
console.log("---- warnings", ex.warnings);
console.log("---- metadata", JSON.stringify(ex.metadata));
// verify each segment maps to its XML
let bad = 0;
const { decodeXml } = await jiti.import("../../src/core/docx/xml.ts");
for (const s of ex.segments) {
  const xml = doc.parts[s.part].xml;
  const t = ex.text.slice(s.start, s.end);
  if (s.kind === "char") continue;
  const v = decodeXml(xml.slice(s.xs, s.xe)).replace(/[\t\n\r]/g, " ");
  if (v !== t) {
    bad++;
    if (bad < 5) console.log("MISMATCH", JSON.stringify(t), JSON.stringify(v));
  }
}
console.log("segments", ex.segments.length, "mismatches", bad);
