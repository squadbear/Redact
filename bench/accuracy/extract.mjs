// Text extraction from the real corpus files, the way a browser app would do it:
//  - PDF: pdfjs-dist (legacy build in Node), page.getTextContent(), items concatenated, "\n" after every item with
//    hasEOL. Pages are joined with "\f". PDF Info Author (if any) is appended as "Author: X" to the last page
//    (same convention as the GT).
//  - DOCX: fflate + a small streaming XML scanner over word/document.xml: paragraphs -> "\n", table cells -> "\t",
//    rows -> "\n", <w:tab/> -> "\t", <w:br/> -> "\n", page breaks -> "\f". Tracked insertions (w:ins) and
//    deletions (w:delText) are both kept ("All Markup"), as in the GT. After the body: headers, footers, footnotes,
//    comments and metadata lines (comment/revision author, creator, lastModifiedBy), as in the GT.
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

const decodeXml = (s) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&");

export async function extractPdf(path) {
  const buf = readFileSync(path);
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf),
    verbosity: 0,
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
  });
  const doc = await task.promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    let s = "";
    for (const it of tc.items) {
      if (!("str" in it)) continue;
      s += it.str;
      if (it.hasEOL) s += "\n";
    }
    pages.push(s.replace(/\n+$/, ""));
    page.cleanup();
  }
  const meta = await doc.getMetadata().catch(() => ({ info: {} }));
  const author = meta.info?.Author;
  if (author) pages[pages.length - 1] += `\nAuthor: ${author}`;
  await task.destroy();
  return pages;
}

/** Text of one WordprocessingML part. Returns pages split on explicit page breaks. */
function wmlText(xml) {
  const pages = [""];
  const add = (s) => {
    pages[pages.length - 1] += s;
  };
  let inCell = 0;
  let cellParas = 0;
  const re =
    /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:delText(?:\s[^>]*)?>([^<]*)<\/w:delText>|<w:tab\/>|<w:br(\s[^>]*)?\/>|<w:pageBreakBefore\/>|<\/w:p>|<w:tc[ >]|<\/w:tc>|<\/w:tr>|<w:footnote [^>]*w:type="(separator|continuationSeparator)"[^>]*>[\s\S]*?<\/w:footnote>/g;
  for (const m of xml.matchAll(re)) {
    const tag = m[0];
    if (m[1] != null) add(decodeXml(m[1]));
    else if (m[2] != null) add(decodeXml(m[2]));
    else if (m[4] != null)
      continue; // separator footnotes
    else if (tag === "<w:tab/>") add("\t");
    else if (tag === "<w:pageBreakBefore/>") {
      if (pages[pages.length - 1].length) add("\f");
    } else if (tag.startsWith("<w:br")) add(/w:type="page"/.test(m[3] ?? "") ? "\f" : "\n");
    else if (tag === "</w:p>") {
      if (inCell) {
        cellParas++;
        add(" ");
      } else add("\n");
    } else if (tag.startsWith("<w:tc")) {
      inCell++;
      cellParas = 0;
    } else if (tag === "</w:tc>") {
      inCell = Math.max(0, inCell - 1);
      const p = pages[pages.length - 1];
      pages[pages.length - 1] = p.replace(/ $/, "") + "\t";
    } else if (tag === "</w:tr>") {
      const p = pages[pages.length - 1];
      pages[pages.length - 1] = p.replace(/\t$/, "") + "\n";
    }
  }
  // "\f" was appended inline; split into pages
  const out = pages
    .join("")
    .split("\f")
    .map((p) =>
      p
        .replace(/[ \t]+\n/g, "\n")
        .replace(/^\n+/, "")
        .replace(/\n+$/, ""),
    );
  return out;
}

export function extractDocx(path) {
  const files = unzipSync(new Uint8Array(readFileSync(path)));
  const get = (f) => (files[f] ? strFromU8(files[f]) : "");
  const pages = wmlText(get("word/document.xml"));
  const tail = [];
  const sorted = (re) =>
    Object.keys(files)
      .filter((f) => re.test(f))
      .sort();
  for (const f of sorted(/^word\/header\d*\.xml$/)) tail.push(...wmlText(get(f)));
  for (const f of sorted(/^word\/footer\d*\.xml$/)) tail.push(...wmlText(get(f)));
  for (const f of ["word/footnotes.xml", "word/endnotes.xml"]) if (files[f]) tail.push(...wmlText(get(f)));
  if (files["word/comments.xml"]) tail.push(...wmlText(get("word/comments.xml")));
  // metadata: authors of comments and revisions, core properties
  const meta = [];
  const seen = new Set();
  const push = (k, v) => {
    v = decodeXml(v).trim();
    if (v && !seen.has(k + v)) {
      seen.add(k + v);
      meta.push(`${k}: ${v}`);
    }
  };
  for (const m of get("word/comments.xml").matchAll(/w:author="([^"]*)"/g)) push("comment author", m[1]);
  for (const m of get("word/document.xml").matchAll(/<w:(?:ins|del)\b[^>]*w:author="([^"]*)"/g))
    push("revision author", m[1]);
  const core = get("docProps/core.xml");
  for (const m of core.matchAll(/<dc:creator>([^<]*)</g)) push("creator", m[1]);
  for (const m of core.matchAll(/<cp:lastModifiedBy>([^<]*)</g)) push("lastModifiedBy", m[1]);
  const extra = [...tail.filter((t) => t.trim()), ...meta].join("\n");
  if (extra) pages[pages.length - 1] += "\n" + extra;
  return pages;
}

export async function extractFile(path, format) {
  return format === "pdf" ? extractPdf(path) : extractDocx(path);
}
