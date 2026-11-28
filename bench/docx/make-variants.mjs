#!/usr/bin/env node
// Builds stress variants of the corpus scale DOCX files for the performance benchmark.
//
//   node bench/docx/make-variants.mjs [--out=<dir>]
//
//   lean-NNNNp   corpus scale document (docx-lib output, ~5.6 bytes of XML per text char); 1000p/2000p are the 500p
//                body repeated 2x/4x
//   word-NNNNp   "Word-like" XML: rsid/paraId attributes, per-run rFonts/sz/lang, runs split every 2-6 words,
//                proofErr/bookmark noise (what Word writes after a few editing sessions; ~4x the XML per char)
//   img-NNNNp    lean document + 24 MB of incompressible "images" in word/media (scanned annexes, logos)
//
// Output: <out>/<id>.docx + <out>/variants.json ({ id, pages, gt, kind, bytes, xmlBytes }).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

const ROOT = resolve(import.meta.dirname, "../..");
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? true];
  }),
);
const OUT = resolve(args.out ?? process.env.DOCX_TMP ?? resolve(tmpdir(), "pseudoano-bench/docx/variants"));
mkdirSync(OUT, { recursive: true });

let seed = 7;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const hex8 = () =>
  Math.floor(rnd() * 0xffffffff)
    .toString(16)
    .toUpperCase()
    .padStart(8, "0");
const rsids = Array.from({ length: 40 }, () => `00${hex8().slice(0, 6)}`);
const rsid = () => rsids[Math.floor(rnd() * rsids.length)];

function load(id) {
  return unzipSync(new Uint8Array(readFileSync(resolve(ROOT, `tests/corpus/out/docx/${id}.docx`))));
}

function repeatBody(xml, times) {
  const a = xml.indexOf("<w:body>") + "<w:body>".length;
  const b = xml.lastIndexOf("<w:sectPr");
  const body = xml.slice(a, b);
  return xml.slice(0, a) + body.repeat(times) + xml.slice(b);
}

const WORD_RPR =
  '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/><w:color w:val="000000" w:themeColor="text1"/><w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="pl-PL" w:eastAsia="en-US"/>';

/** Rewrites docx-lib runs into Word-like fragmented, attribute-heavy runs (text content unchanged). */
function wordify(xml) {
  xml = xml.replace(
    /<w:p>/g,
    () =>
      `<w:p w14:paraId="${hex8()}" w14:textId="${hex8()}" w:rsidR="${rsid()}" w:rsidRDefault="${rsid()}" w:rsidP="${rsid()}">`,
  );
  return xml.replace(
    /<w:r>(?:<w:rPr>(.*?)<\/w:rPr>)?<w:t xml:space="preserve">([^<]*)<\/w:t><\/w:r>/g,
    (_m, rPr = "", text) => {
      const words = text.split(/(?<= )/);
      const out = [];
      let i = 0;
      while (i < words.length) {
        const n = 2 + Math.floor(rnd() * 5);
        const chunk = words.slice(i, i + n).join("");
        i += n;
        const noise =
          rnd() < 0.08
            ? '<w:proofErr w:type="spellStart"/>'
            : rnd() < 0.02
              ? `<w:bookmarkStart w:id="${Math.floor(rnd() * 1e6)}" w:name="_Hlk${Math.floor(rnd() * 1e9)}"/><w:bookmarkEnd w:id="0"/>`
              : "";
        out.push(
          `${noise}<w:r w:rsidR="${rsid()}" w:rsidRPr="${rsid()}"><w:rPr>${rPr}${WORD_RPR}</w:rPr><w:t xml:space="preserve">${chunk}</w:t></w:r>`,
        );
      }
      return out.join("");
    },
  );
}

function write(id, files, meta, variants) {
  const bytes = zipSync(files, { level: 6 });
  writeFileSync(resolve(OUT, `${id}.docx`), bytes);
  const xmlBytes = files["word/document.xml"].length;
  variants.push({ id, ...meta, bytes: bytes.length, xmlBytes });
  console.log(id, (bytes.length / 1e6).toFixed(2), "MB zip,", (xmlBytes / 1e6).toFixed(1), "MB document.xml");
}

const variants = [];
const SIZES = [
  ["001", 1],
  ["010", 1],
  ["050", 1],
  ["100", 1],
  ["200", 1],
  ["500", 1],
  ["500", 2],
  ["500", 4],
];
for (const [src, times] of SIZES) {
  const pages = Number(src) * times;
  const tag = String(pages).padStart(4, "0");
  const gt = `scale-${src}p-docx`;
  const base = load(gt);
  const doc = strFromU8(base["word/document.xml"]);
  const lean = times === 1 ? doc : repeatBody(doc, times);
  write(`lean-${tag}p`, { ...base, "word/document.xml": strToU8(lean) }, { pages, gt, kind: "lean" }, variants);
  write(
    `word-${tag}p`,
    { ...base, "word/document.xml": strToU8(wordify(lean)) },
    { pages, gt, kind: "word" },
    variants,
  );
  if (pages === 50 || pages === 500) {
    const media = {};
    for (let k = 0; k < 8; k++) {
      const img = new Uint8Array(3 << 20);
      for (let j = 0; j < img.length; j++) img[j] = (rnd() * 256) | 0; // incompressible, like JPEG data
      media[`word/media/image${k + 1}.jpeg`] = [img, { level: 0 }];
    }
    const ct = strFromU8(base["[Content_Types].xml"]);
    write(
      `img-${tag}p`,
      {
        ...base,
        "word/document.xml": strToU8(lean),
        "[Content_Types].xml": strToU8(
          ct.includes('Extension="jpeg"')
            ? ct
            : ct
                .replace("<Types ", "<Types ")
                .replace(/(<Types[^>]*>)/, '$1<Default Extension="jpeg" ContentType="image/jpeg"/>'),
        ),
        ...media,
      },
      { pages, gt, kind: "img" },
      variants,
    );
  }
}
writeFileSync(resolve(OUT, "variants.json"), JSON.stringify(variants, null, 1));
console.log("wrote", variants.length, "variants to", OUT);
