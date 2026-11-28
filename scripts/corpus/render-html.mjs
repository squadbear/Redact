// HTML rendering (Chrome page.pdf path + measurement for pagination of every doc, incl. DOCX estimates).
export const MM = 96 / 25.4; // css px per mm

export const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function defaultStyle(s = {}) {
  return {
    font: s.font ?? "'Times New Roman', Times, serif",
    size: s.size ?? 12,
    lh: s.lh ?? 1.3,
    mt: s.mt ?? 14,
    mb: s.mb ?? 12,
    ml: s.ml ?? 25,
    mr: s.mr ?? 20,
    hdrH: s.hdrH ?? 12,
    ftrH: s.ftrH ?? 10,
    justify: s.justify ?? true,
    paraGap: s.paraGap ?? 6,
    docxFont: s.docxFont ?? "Times New Roman",
  };
}
export function contentWidthMm(st) {
  return 210 - st.ml - st.mr;
}
export function mainHeightMm(st) {
  return 297 - st.mt - st.mb - st.hdrH - st.ftrH;
}

export function css(st) {
  return `
@page { size: A4; margin: 0 }
html, body { margin: 0; padding: 0; background: #fff }
body { font-family: ${st.font}; font-size: ${st.size}pt; line-height: ${st.lh}; color: #111; font-variant-ligatures: none; -webkit-print-color-adjust: exact; print-color-adjust: exact }
.page { width: 210mm; height: 297mm; padding: ${st.mt}mm ${st.mr}mm ${st.mb}mm ${st.ml}mm; box-sizing: border-box; display: flex; flex-direction: column; overflow: hidden; break-after: page; position: relative; background: #fff }
.page:last-child { break-after: auto }
.hdr { flex: none; height: ${st.hdrH}mm; box-sizing: border-box; font-size: 8.5pt; line-height: 1.2; color: #333; border-bottom: 0.5pt solid #888; padding-bottom: 1.5mm; display: flex; align-items: flex-end; overflow: hidden }
.hdr.empty, .ftr.empty { border: none }
.ftr { flex: none; height: ${st.ftrH}mm; box-sizing: border-box; font-size: 8pt; line-height: 1.2; color: #333; border-top: 0.5pt solid #888; padding-top: 1.5mm; overflow: hidden }
.main { flex: 1 1 0; min-height: 0; overflow: hidden; display: flow-root; padding-top: 3mm; box-sizing: border-box }
.measure { width: ${contentWidthMm(st)}mm; display: flow-root }
.blk { margin: 0 0 ${st.paraGap}pt 0; ${st.justify ? "text-align: justify;" : ""} orphans: 1; widows: 1 }
.title { text-align: center; font-size: ${st.size + 4}pt; font-weight: bold; padding-top: 2pt; letter-spacing: 0.02em }
.subtitle { text-align: center; font-weight: bold }
.h1 { font-weight: bold; font-size: ${st.size + 1}pt; padding-top: 6pt; text-align: left }
.h2 { font-weight: bold; padding-top: 3pt; text-align: left }
.center { text-align: center }
.right { text-align: right }
.left { text-align: left }
.small { font-size: ${Math.max(st.size - 2.5, 7)}pt; line-height: 1.2 }
.indent { text-indent: 1.25cm }
.quote { margin-left: 1cm; margin-right: 1cm; font-style: italic }
.sig { text-align: right; padding-top: 10pt }
.pre { white-space: pre; text-align: left; font-family: 'Courier New', monospace; font-size: ${st.size - 1}pt }
.wrapbox { white-space: pre; text-align: left }
.cols { column-count: 2; column-gap: 7mm; text-align: justify }
.cols p { margin: 0 0 5pt 0 }
.textbox { border: 1pt solid #555; padding: 3mm; width: 70%; margin-left: 15%; background: #f6f6f6 }
.textbox p { margin: 0 0 3pt 0 }
table.t { border-collapse: collapse; width: 100%; text-align: left; font-size: ${st.size - 1.5}pt; line-height: 1.2 }
table.t td, table.t th { border: 0.6pt solid #555; padding: 2pt 4pt; vertical-align: top; text-align: left }
table.t th { background: #e9e9e9; font-weight: bold }
table.t.small { font-size: 6pt; line-height: 1.1 }
table.t.small td, table.t.small th { padding: 0.5pt 2pt }
table.t.plain td, table.t.plain th { border: none; padding: 1pt 4pt 1pt 0 }
table.t td.num, table.t th.num { text-align: right; white-space: nowrap }
a { color: #1a4fb5; text-decoration: underline }
ins { color: #0a6b1f; text-decoration: underline }
del { color: #a01010; text-decoration: line-through }
.scan .page { filter: grayscale(1) contrast(1.15) brightness(0.97) blur(0.35px); background: #f3f1ea }
.scan .page > * { transform: rotate(0.45deg); transform-origin: 30% 20% }
`;
}

export function runHtml(r) {
  let s;
  if (r.split) {
    // a run split into differently formatted pieces (DOCX edge case "Kowal"+"ski"); HTML renders pieces
    let off = 0;
    s = "";
    for (const piece of r.split) {
      const txt = esc(r.t.slice(off, off + piece.len));
      off += piece.len;
      s += fmtWrap(txt, piece);
    }
  } else s = esc(r.t).replace(/\n/g, "<br>");
  s = fmtWrap(s, r);
  if (r.link) s = `<a href="${esc(r.link)}">${s}</a>`;
  if (r.tr === "ins") s = `<ins>${s}</ins>`;
  if (r.tr === "del") s = `<del>${s}</del>`;
  if (r.fnRef) s += `<sup>${r.fnRef}</sup>`;
  return s;
}
function fmtWrap(s, f) {
  if (f.b) s = `<b>${s}</b>`;
  if (f.i) s = `<i>${s}</i>`;
  if (f.u) s = `<u>${s}</u>`;
  if (f.sup) s = `<sup>${s}</sup>`;
  return s;
}
export const runsHtml = (runs) => runs.map(runHtml).join("");

/** Manual line-wrapping with hyphenation of runs flagged `hy` (index of the split point inside the run text). */
export function wrapLines(runs, width) {
  // tokens: words with optional hyphenation point
  const toks = [];
  for (const r of runs) {
    const parts = r.t.split(/( +)/);
    let off = 0;
    for (const p of parts) {
      if (p)
        toks.push({
          s: p,
          run: r,
          space: /^ +$/.test(p),
          hy: r.hy != null && r.hy > off && r.hy < off + p.length ? r.hy - off : null,
        });
      off += p.length;
    }
  }
  const lines = [];
  let cur = "";
  for (const tk of toks) {
    if (tk.space) {
      if (cur) cur += tk.s;
      continue;
    }
    // force hyphenation of flagged words once the line is reasonably full (deterministic edge case)
    if (tk.hy != null && cur.length >= width * 0.45 && (cur + tk.s.slice(0, tk.hy) + "-").length <= width) {
      lines.push(cur + tk.s.slice(0, tk.hy) + "-");
      cur = tk.s.slice(tk.hy);
      tk.run.hyDone = true;
      continue;
    }
    if ((cur + tk.s).length <= width) {
      cur += tk.s;
      continue;
    }
    lines.push(cur.trimEnd());
    cur = tk.s;
  }
  if (cur) lines.push(cur.trimEnd());
  return lines;
}

export function blockHtml(b, attrs = "") {
  if (b.type === "p") {
    const cls = ["blk", b.style, b.align, b.indent ? "indent" : "", b.small ? "small" : "", b.quote ? "quote" : ""]
      .filter(Boolean)
      .join(" ");
    if (b.wrap) return `<p class="${cls} wrapbox"${attrs}>${esc(wrapLines(b.runs, b.wrap).join("\n"))}</p>`;
    return `<p class="${cls}"${attrs}>${runsHtml(b.runs) || "&nbsp;"}</p>`;
  }
  if (b.type === "spacer") return `<div class="blk"${attrs} style="height:${b.h * 12}pt"></div>`;
  if (b.type === "cols")
    return `<div class="blk cols"${attrs}>${b.blocks.map((x) => `<p>${runsHtml(x.runs)}</p>`).join("")}</div>`;
  if (b.type === "textbox")
    return `<div class="blk textbox"${attrs}>${b.blocks.map((x) => `<p>${runsHtml(x.runs)}</p>`).join("")}</div>`;
  if (b.type === "table") {
    const cls = ["t", b.small ? "small" : "", b.plain ? "plain" : ""].filter(Boolean).join(" ");
    const widths = b.widths
      ? `<colgroup>${b.widths.map((w) => `<col style="width:${(w * 100).toFixed(2)}%">`).join("")}</colgroup>`
      : "";
    const rows = b.rows.map((row, ri) => {
      const isHead = b.header && ri === 0;
      const cells = row
        .map((c, ci) => {
          const tag = isHead ? "th" : "td";
          const num = b.numCols?.includes(ci) ? ' class="num"' : "";
          return `<${tag}${num}>${runsHtml(c)}</${tag}>`;
        })
        .join("");
      return isHead ? `<thead><tr data-r="h">${cells}</tr></thead>` : `<tr data-r="${ri}">${cells}</tr>`;
    });
    const head = rows[0]?.startsWith("<thead") ? rows.shift() : "";
    return `<table class="blk ${cls}"${attrs}>${widths}${head}<tbody>${rows.join("")}</tbody></table>`;
  }
  if (b.type === "pagebreak") return "";
  throw new Error("unknown block " + b.type);
}

export function pageHtml(_st, hdrRuns, ftrRuns, blocks, extraCls = "") {
  const hdr = hdrRuns
    ? `<div class="hdr">${hdrRuns.map((line) => `<div style="flex:1">${runsHtml(line)}</div>`).join("")}</div>`
    : `<div class="hdr empty"></div>`;
  const ftr = ftrRuns
    ? `<div class="ftr">${ftrRuns.map((line) => `<div>${runsHtml(line)}</div>`).join("")}</div>`
    : `<div class="ftr empty"></div>`;
  return `<section class="page ${extraCls}">${hdr}<div class="main">${blocks.map((b) => blockHtml(b)).join("\n")}</div>${ftr}</section>`;
}

export function docHtml(st, bodyInner, { lang = "pl", title = "", scan = false } = {}) {
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${css(st)}</style></head><body class="${scan ? "scan" : ""}">${bodyInner}</body></html>`;
}
