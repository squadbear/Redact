// Second PDF producer: pdfkit with an embedded (subsetted) Unicode TTF. Own measurement + pagination.
// Blocks are measured by actually drawing them on a very tall scratch page, so pagination matches rendering.
import PDFDocument from "pdfkit";
import { runsText } from "./model.mjs";
import { materialize, paginate } from "./paginate.mjs";
import { wrapLines } from "./render-html.mjs";

const PT_PER_MM = 72 / 25.4;
const FONT_DIR = "/System/Library/Fonts/Supplemental/";
const FAMILIES = {
  arial: { reg: FONT_DIR + "Arial.ttf", bold: FONT_DIR + "Arial Bold.ttf", it: FONT_DIR + "Arial Italic.ttf" },
  times: {
    reg: FONT_DIR + "Times New Roman.ttf",
    bold: FONT_DIR + "Times New Roman Bold.ttf",
    it: FONT_DIR + "Times New Roman Italic.ttf",
  },
  georgia: { reg: FONT_DIR + "Georgia.ttf", bold: FONT_DIR + "Georgia Bold.ttf", it: FONT_DIR + "Georgia Italic.ttf" },
};

function newDoc(family, info, size = "A4") {
  const pdf = new PDFDocument({
    size,
    autoFirstPage: false,
    margins: { top: 10, bottom: 5, left: 10, right: 10 },
    info,
    pdfVersion: "1.7",
    compress: true,
  });
  const f = FAMILIES[family];
  pdf.registerFont("reg", f.reg);
  pdf.registerFont("bold", f.bold);
  pdf.registerFont("it", f.it);
  return pdf;
}

function geom(st) {
  const W = 595.28,
    H = 841.89;
  const x0 = st.ml * PT_PER_MM,
    w = W - (st.ml + st.mr) * PT_PER_MM;
  const hdrY = st.mt * PT_PER_MM,
    mainY = (st.mt + st.hdrH + 3) * PT_PER_MM;
  const ftrY = H - (st.mb + st.ftrH) * PT_PER_MM;
  return { W, H, x0, w, hdrY, mainY, ftrY, cap: ftrY - mainY - 6 };
}

function pStyle(b, st) {
  const size = b.style === "title" ? st.size + 4 : b.style === "h1" ? st.size + 1 : b.small ? st.size - 2.5 : st.size;
  const bold = ["title", "h1", "h2", "subtitle"].includes(b.style);
  const align =
    b.style === "title" || b.style === "subtitle" || b.align === "center"
      ? "center"
      : b.align === "right" || b.style === "sig"
        ? "right"
        : "left";
  return {
    size,
    bold,
    align,
    lineGap: size * (st.lh - 1.15),
    gapAfter: st.paraGap + (b.style === "h1" ? 4 : 0),
    padTop: b.style === "h1" ? 6 : b.style === "sig" ? 10 : 0,
  };
}

const fontOf = (r, s) => (r.b || s.bold ? "bold" : r.i ? "it" : "reg");

/** split runs at "\n" into lines of runs */
function lines(runs) {
  const out = [[]];
  for (const r of runs) {
    const parts = r.t.split("\n");
    parts.forEach((p, i) => {
      if (i) out.push([]);
      if (p) out.at(-1).push({ ...r, t: p });
    });
  }
  return out;
}

/** draw a paragraph of runs starting at (x,y); returns y after the last line */
function drawRuns(pdf, runs, x, y, width, s, align = "left", lineGap = 0) {
  pdf.y = y;
  for (const line of lines(runs)) {
    if (!line.length) {
      pdf.font("reg").fontSize(s.size).text(" ", x, pdf.y, { width, lineGap });
      continue;
    }
    const uniform = line.every((r) => fontOf(r, s) === fontOf(line[0], s));
    if (uniform || align !== "left") {
      pdf
        .font(fontOf(line[0], s))
        .fontSize(s.size)
        .text(line.map((r) => r.t).join(""), x, pdf.y, { width, align, lineGap });
    } else {
      line.forEach((r, i) => {
        pdf.font(fontOf(r, s)).fontSize(s.size);
        const o = { width, lineGap, continued: i < line.length - 1 };
        if (i === 0) pdf.text(r.t, x, pdf.y, o);
        else pdf.text(r.t, o);
      });
    }
  }
  return pdf.y;
}

function colWidths(b, g) {
  return (b.widths ?? b.rows[0].map(() => 1 / b.rows[0].length)).map((x) => x * g.w);
}

function drawRow(pdf, b, row, head, y, g, st, draw) {
  const size = b.small ? 6 : st.size - 1.5;
  const ws = colWidths(b, g);
  // measure: height of tallest cell (drawn invisibly first only when draw=false)
  const hs = row.map((c, ci) => {
    pdf.font(head ? "bold" : "reg").fontSize(size);
    return pdf.heightOfString(runsText(c) || " ", { width: ws[ci] - 6 });
  });
  const h = Math.max(...hs) + 5;
  if (draw) {
    let x = g.x0;
    row.forEach((c, ci) => {
      if (head && !b.plain) pdf.rect(x, y, ws[ci], h).fillColor("#e9e9e9").fill();
      if (!b.plain) pdf.rect(x, y, ws[ci], h).lineWidth(0.5).strokeColor("#555").stroke();
      pdf.fillColor("#111");
      drawRuns(pdf, c, x + 3, y + 2.5, ws[ci] - 6, { size, bold: head }, b.numCols?.includes(ci) ? "right" : "left");
      x += ws[ci];
    });
  }
  return h;
}

/** draw (or just measure) a block at y; returns { h } or table metrics */
function drawBlock(pdf, b, y, g, st, draw = true) {
  if (b.type === "pagebreak") return { h: 0 };
  if (b.type === "spacer") return { h: b.h * st.size * 1.2 };
  if (b.type === "p") {
    const s = pStyle(b, st);
    pdf.fillColor("#111");
    const runs = b.wrap ? [{ t: wrapLines(b.runs, b.wrap).join("\n") }] : b.runs;
    const end = drawRuns(pdf, runs, g.x0, y + s.padTop, g.w, s, s.align, s.lineGap);
    return { h: end - y + s.gapAfter };
  }
  if (b.type === "table") {
    let yy = y;
    const hs = [];
    b.rows.forEach((row, ri) => {
      const h = drawRow(pdf, b, row, b.header && ri === 0, yy, g, st, draw);
      hs.push(h);
      yy += h;
    });
    return {
      table: true,
      headH: b.header ? hs[0] : 0,
      rowHs: b.header ? hs.slice(1) : hs,
      mb: st.paraGap + 2,
      h: yy - y + st.paraGap + 2,
    };
  }
  throw new Error("pdfkit: unsupported block " + b.type);
}

export function toItems(blocks, ms) {
  const items = [];
  let brk = false;
  blocks.forEach((b, i) => {
    if (b.type === "pagebreak") {
      brk = true;
      return;
    }
    const m = ms[i];
    items.push(
      m.table
        ? { kind: "table", headH: m.headH, rowHs: m.rowHs, marginB: m.mb, ref: b, header: b.header, breakBefore: brk }
        : {
            kind: "block",
            h: m.h,
            keepNext: b.keepNext,
            ref: b,
            breakBefore: brk,
            debug: b.runs ? runsText(b.runs) : b.type,
          },
    );
    brk = false;
  });
  return items;
}

/** Paginate + render. Returns { pages (materialized), buffer }. */
export async function renderPdfkit(doc, st, family = "arial") {
  const g = geom(st);
  const info = Object.fromEntries(
    Object.entries({
      Title: doc.title ?? doc.id,
      Author: doc.pdf?.author?.text,
      Creator: doc.pdf?.creatorApp ?? "Fakturownik 3.2 (pdfkit)",
      Producer: "PDFKit",
      CreationDate: new Date(Date.UTC(2025, 0, 1)),
    }).filter(([, v]) => v != null),
  );
  // measure on a tall scratch page
  const scratch = newDoc(family, info, [595.28, 14400]);
  scratch.addPage();
  const ms = doc.blocks.map((b) => drawBlock(scratch, b, 20, g, st, true));
  const pages = materialize(paginate(toItems(doc.blocks, ms), g.cap));
  const pdf = newDoc(family, info);
  let added = 0;
  pdf.on("pageAdded", () => added++);
  const chunks = [];
  pdf.on("data", (c) => chunks.push(c));
  const done = new Promise((res) => pdf.on("end", res));
  pages.forEach((blocks, pi) => {
    pdf.addPage();
    const hdr = doc.header?.(pi + 1, pages.length),
      ftr = doc.footer?.(pi + 1, pages.length);
    if (hdr) {
      let y = g.hdrY;
      for (const line of hdr) y = drawRuns(pdf, line, g.x0, y, g.w, { size: 8.5 });
      pdf
        .moveTo(g.x0, g.mainY - 6)
        .lineTo(g.x0 + g.w, g.mainY - 6)
        .lineWidth(0.5)
        .strokeColor("#888")
        .stroke();
    }
    if (ftr) {
      let y = g.ftrY + 6;
      pdf
        .moveTo(g.x0, g.ftrY + 2)
        .lineTo(g.x0 + g.w, g.ftrY + 2)
        .lineWidth(0.5)
        .strokeColor("#888")
        .stroke();
      for (const line of ftr) y = drawRuns(pdf, line, g.x0, y, g.w, { size: 8 });
    }
    let y = g.mainY;
    for (const b of blocks) {
      const m = drawBlock(pdf, b, y, g, st, true);
      y += m.h;
    }
    if (y > g.ftrY + 4) throw new Error(`pdfkit overflow on page ${pi + 1} of ${doc.id}`);
  });
  pdf.end();
  await done;
  if (added !== pages.length) throw new Error(`pdfkit auto-added pages in ${doc.id}: ${added} vs ${pages.length}`);
  return { pages, buffer: Buffer.concat(chunks) };
}
