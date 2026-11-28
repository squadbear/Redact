// DOCX rendering with the `docx` library (+ optional XML post-processing via fflate).
import * as D from "docx";

const TW_PER_MM = 56.6929;

function textRuns(r, base = {}) {
  // returns an array of docx run objects for one model run
  const fmt = {
    bold: r.b || base.bold || undefined,
    italics: r.i || base.italics || undefined,
    underline: r.u ? {} : undefined,
    size: base.size,
    superScript: r.sup || undefined,
    font: base.font,
  };
  const out = [];
  if (r.cmStart != null) out.push(new D.CommentRangeStart(r.cmStart));
  if (r.t) {
    if (r.split) {
      let off = 0;
      for (const piece of r.split) {
        out.push(
          new D.TextRun({
            ...fmt,
            text: r.t.slice(off, off + piece.len),
            bold: piece.b ?? fmt.bold,
            italics: piece.i ?? fmt.italics,
            underline: piece.u ? {} : fmt.underline,
            color: piece.color,
          }),
        );
        off += piece.len;
      }
    } else {
      const lines = r.t.split("\n");
      lines.forEach((line, i) => {
        const opts = { ...fmt, text: line, break: i ? 1 : undefined };
        if (r.tr === "ins")
          out.push(new D.InsertedTextRun({ ...opts, id: r.trId, author: r.author.canonical, date: r.date }));
        else if (r.tr === "del")
          out.push(new D.DeletedTextRun({ ...opts, id: r.trId, author: r.author.canonical, date: r.date }));
        else out.push(new D.TextRun(r.link ? { ...opts, style: "Hyperlink" } : opts));
      });
    }
  }
  if (r.fnRef != null) out.push(new D.FootnoteReferenceRun(r.fnRef));
  if (r.cmEnd != null) {
    out.push(new D.CommentRangeEnd(r.cmEnd));
    out.push(new D.TextRun({ children: [new D.CommentReference(r.cmEnd)] }));
  }
  if (r.link) return [new D.ExternalHyperlink({ link: r.link, children: out })];
  return out;
}
const runsToChildren = (runs, base) => runs.flatMap((r) => textRuns(r, base));

function paragraph(b, st, extra = {}) {
  const size = Math.round(st.size * 2);
  const base = {
    size: b.small
      ? Math.round((st.size - 2.5) * 2)
      : b.style === "title"
        ? size + 8
        : b.style === "h1"
          ? size + 2
          : undefined,
    bold: ["title", "h1", "h2", "subtitle"].includes(b.style) || undefined,
    italics: b.quote || undefined,
  };
  const align =
    b.style === "title" || b.style === "subtitle" || b.align === "center"
      ? D.AlignmentType.CENTER
      : b.align === "right" || b.style === "sig"
        ? D.AlignmentType.RIGHT
        : ["h1", "h2"].includes(b.style) || b.align === "left" || b.wrap
          ? D.AlignmentType.LEFT
          : st.justify
            ? D.AlignmentType.JUSTIFIED
            : D.AlignmentType.LEFT;
  return new D.Paragraph({
    children: runsToChildren(b.runs, base),
    alignment: align,
    keepNext: b.keepNext || undefined,
    indent: b.indent ? { firstLine: 709 } : b.quote ? { left: 567, right: 567 } : undefined,
    spacing: { before: b.style === "h1" ? 120 : b.style === "sig" ? 200 : 0, after: Math.round(st.paraGap * 20) },
    heading:
      b.style === "h1"
        ? D.HeadingLevel.HEADING_2
        : b.style === "h2"
          ? D.HeadingLevel.HEADING_3
          : b.style === "title"
            ? D.HeadingLevel.TITLE
            : undefined,
    ...extra,
  });
}

function table(b, st) {
  const size = b.small ? 12 : Math.round((st.size - 1.5) * 2);
  const ncol = b.rows[0].length;
  const widths = b.widths ?? Array(ncol).fill(1 / ncol);
  const total = 9000;
  const border = b.plain
    ? { style: D.BorderStyle.NONE, size: 0, color: "FFFFFF" }
    : { style: D.BorderStyle.SINGLE, size: 4, color: "555555" };
  return new D.Table({
    width: { size: total, type: D.WidthType.DXA },
    columnWidths: widths.map((w) => Math.round(w * total)),
    rows: b.rows.map(
      (row, ri) =>
        new D.TableRow({
          tableHeader: b.header && ri === 0,
          children: row.map(
            (cell, ci) =>
              new D.TableCell({
                width: { size: Math.round(widths[ci] * total), type: D.WidthType.DXA },
                borders: { top: border, bottom: border, left: border, right: border },
                shading:
                  b.header && ri === 0 && !b.plain
                    ? { fill: "E9E9E9", type: D.ShadingType.CLEAR, color: "auto" }
                    : undefined,
                children: [
                  new D.Paragraph({
                    alignment: b.numCols?.includes(ci) ? D.AlignmentType.RIGHT : D.AlignmentType.LEFT,
                    children: runsToChildren(cell, { size, bold: (b.header && ri === 0) || undefined }),
                  }),
                ],
              }),
          ),
        }),
    ),
  });
}

/** pages: materialized pages from pagination; explicit page breaks reproduce the estimated pagination. */
export async function renderDocx(doc, pages, st) {
  const children = [];
  pages.forEach((blocks, pi) => {
    blocks.forEach((b, bi) => {
      const brk = pi > 0 && bi === 0;
      if (b.type === "p") children.push(paragraph(b, st, brk ? { pageBreakBefore: true } : {}));
      else {
        if (brk) children.push(new D.Paragraph({ pageBreakBefore: true, children: [] }));
        if (b.type === "table") {
          children.push(table(b, st));
          children.push(new D.Paragraph({ children: [], spacing: { after: 0 } }));
        } else if (b.type === "cols") for (const x of b.blocks) children.push(paragraph({ ...x, type: "p" }, st));
        else if (b.type === "textbox")
          children.push(
            new D.Textbox({
              alignment: D.AlignmentType.LEFT,
              style: { width: "360pt", height: `${30 + b.blocks.length * 34}pt` },
              children: b.blocks.map((x) => paragraph({ ...x, type: "p" }, { ...st, justify: false })),
            }),
          );
        else if (b.type === "spacer") children.push(new D.Paragraph({ children: [] }));
      }
    });
  });
  const hdr = doc.header?.(null, pages.length);
  const ftr = doc.footer?.(null, pages.length);
  const lineP = (line) => new D.Paragraph({ children: runsToChildren(line, { size: 17 }) });
  const footnotes = {};
  for (const [k, runs] of Object.entries(doc.footnotes ?? {}))
    footnotes[k] = { children: [new D.Paragraph({ children: runsToChildren(runs, { size: 18 }) })] };
  const comments = doc.comments?.length
    ? {
        children: doc.comments.map((c) => ({
          id: c.id,
          author: c.author.canonical,
          initials: c.author.F[0][0] + c.author.L[0][0],
          date: c.date,
          children: [new D.Paragraph({ children: runsToChildren(c.runs) })],
        })),
      }
    : undefined;
  const document = new D.Document({
    creator: doc.docxMeta?.creator?.text ?? "Generator",
    lastModifiedBy: doc.docxMeta?.lastModifiedBy?.text ?? doc.docxMeta?.creator?.text ?? "Generator",
    title: doc.title ?? doc.id,
    description: doc.docxMeta?.description,
    revision: 3,
    features: doc.tracked ? { trackRevisions: true } : undefined,
    styles: {
      default: {
        document: { run: { font: st.docxFont, size: Math.round(st.size * 2) }, paragraph: { spacing: { line: 240 } } },
      },
    },
    footnotes: Object.keys(footnotes).length ? footnotes : undefined,
    comments,
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: {
              top: Math.round((st.mt + st.hdrH) * TW_PER_MM),
              bottom: Math.round((st.mb + st.ftrH) * TW_PER_MM),
              left: Math.round(st.ml * TW_PER_MM),
              right: Math.round(st.mr * TW_PER_MM),
              header: Math.round(st.mt * 0.6 * TW_PER_MM),
              footer: Math.round(st.mb * 0.6 * TW_PER_MM),
            },
          },
        },
        headers: hdr ? { default: new D.Header({ children: hdr.map(lineP) }) } : undefined,
        footers: ftr ? { default: new D.Footer({ children: ftr.map(lineP) }) } : undefined,
        children,
      },
    ],
  });
  return D.Packer.toBuffer(document);
}
