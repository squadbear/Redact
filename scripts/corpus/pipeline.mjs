// Doc spec → measured pagination → files (PDF via Chrome or pdfkit, DOCX via docx-lib) + ground truth.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { degrees, PDFDocument } from "pdf-lib";
import { buildGT } from "./gt.mjs";
import { fitToPages, materialize, paginate } from "./paginate.mjs";
import { renderDocx } from "./render-docx.mjs";
import { defaultStyle, docHtml, pageHtml } from "./render-html.mjs";
import { renderPdfkit, toItems } from "./render-pdfkit.mjs";

function chromeItems(blocks, ms) {
  return toItems(blocks, ms);
}

async function chromePages(doc, st, chrome) {
  const all = doc.tail ? [...doc.blocks, ...doc.tail] : doc.blocks;
  const ms = await chrome.measure(st, all, doc.lang);
  const cap = chrome.capacityPx(st);
  if (doc.targetPages) {
    const nb = doc.blocks.length;
    const pagesFor = (k) =>
      paginate(chromeItems([...doc.blocks.slice(0, k), ...doc.tail], [...ms.slice(0, k), ...ms.slice(nb)]), cap).length;
    const k = fitToPages(doc.targetPages, nb, pagesFor);
    const blocks = [...doc.blocks.slice(0, k), ...doc.tail];
    const pages = materialize(paginate(chromeItems(blocks, [...ms.slice(0, k), ...ms.slice(nb)]), cap));
    if (pages.length !== doc.targetPages)
      throw new Error(
        `${doc.id}: could not hit ${doc.targetPages} pages (got ${pages.length}; generate more body blocks)`,
      );
    return pages;
  }
  return materialize(paginate(chromeItems(all, ms), cap));
}

function htmlFor(doc, st, pages) {
  const inner = pages
    .map((blocks, i) => pageHtml(st, doc.header?.(i + 1, pages.length), doc.footer?.(i + 1, pages.length), blocks))
    .join("\n");
  return docHtml(st, inner, { lang: doc.lang, title: doc.title ?? doc.id });
}

async function postPdf(doc, bytes, html, chrome, nPages) {
  const p = doc.pdf ?? {};
  if (!p.imagePages?.length && !p.imageOnly && !p.rotate && !p.author && !p.title) return bytes;
  if (p.imageOnly) {
    const scans = await chrome.scans(
      html,
      [...Array(nPages)].map((_, i) => i + 1),
    );
    const out = await PDFDocument.create({ updateMetadata: false });
    out.setProducer("ScanFlow 4.1 (synthetic scanner)");
    out.setCreator("ScanFlow");
    for (let i = 1; i <= nPages; i++) {
      const img = await out.embedJpg(scans[i]);
      const pg = out.addPage([595.28, 841.89]);
      pg.drawImage(img, { x: 0, y: 0, width: 595.28, height: 841.89 });
    }
    return out.save();
  }
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  if (p.imagePages?.length) {
    const scans = await chrome.scans(html, p.imagePages);
    for (const n of p.imagePages) {
      const img = await pdf.embedJpg(scans[n]);
      const pg = pdf.insertPage(n - 1, [595.28, 841.89]);
      pg.drawImage(img, { x: 0, y: 0, width: 595.28, height: 841.89 });
      pdf.removePage(n);
    }
  }
  for (const [n, deg] of Object.entries(p.rotate ?? {})) pdf.getPage(Number(n) - 1).setRotation(degrees(deg));
  if (p.author) pdf.setAuthor(p.author.text);
  if (p.title) pdf.setTitle(p.title);
  return pdf.save();
}

/** Produce all files for one doc spec. Returns manifest entries + GT objects. */
export async function produce(doc, chrome, outDir) {
  const st = defaultStyle(doc.style);
  const results = [];
  const formats = doc.formats ?? [doc.generator === "docx-lib" ? "docx" : "pdf"];
  let pages, pdfkitBuf;
  if (doc.generator === "pdfkit")
    ({ pages, buffer: pdfkitBuf } = await renderPdfkit(doc, st, doc.style?.pdfkitFamily ?? "arial"));
  else pages = await chromePages(doc, st, chrome);
  if (doc.expectPages && pages.length !== doc.expectPages)
    throw new Error(`${doc.id}: expected ${doc.expectPages} pages, layout produced ${pages.length}`);
  for (const fmt of formats) {
    const id = formats.length > 1 ? `${doc.id}-${fmt}` : doc.id;
    const gt = buildGT(doc, pages, fmt);
    let buf, generator;
    if (fmt === "pdf") {
      if (doc.generator === "pdfkit") {
        buf = pdfkitBuf;
        generator = "pdfkit";
      } else {
        const html = htmlFor(doc, st, pages);
        buf = await chrome.pdf(html);
        buf = await postPdf(doc, buf, html, chrome, pages.length);
        generator = "chrome-html";
      }
    } else {
      buf = await renderDocx(doc, pages, st);
      if (doc.docxPost) buf = await doc.docxPost(buf);
      generator = "docx-lib";
    }
    const file = `${fmt}/${id}.${fmt}`;
    writeFileSync(join(outDir, file), buf);
    writeFileSync(
      join(outDir, "gt", `${id}.json`),
      JSON.stringify({ id, plainText: gt.plainText, mentions: gt.mentions, decoys: gt.decoys }),
    );
    const features = [...(doc.features ?? []), ...(fmt === "pdf" ? (doc.pdfFeatures ?? []) : (doc.docxFeatures ?? []))];
    results.push({
      entry: {
        id,
        file,
        format: fmt,
        lang: doc.lang,
        docType: doc.docType,
        collection: doc.collection,
        pages: pages.length,
        generator,
        features,
        gt: `gt/${id}.json`,
        chars: gt.plainText.length,
        bytes: buf.length,
        mentions: gt.mentions.length,
      },
      gt,
    });
  }
  return results;
}
