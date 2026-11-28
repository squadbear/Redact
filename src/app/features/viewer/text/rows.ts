// Text-view rows: the unit of virtualization. DOCX: one row per top-level block (paragraph / table / page break) with
// a header row per non-body story; PDF: a header + a text row per page; plain text: paragraphs split on blank lines.
import type { DocxBlock, DocxParagraph, DocxViewerModel, StoryKind } from "@/core/docx";
import type { Range } from "../model/mentions";

export type TextRow =
  | { kind: "story"; key: string; story: StoryKind; title: string; part: string }
  | { kind: "page"; key: string; page: number }
  | { kind: "block"; key: string; start: number; end: number; block: DocxBlock; story: StoryKind; noteStart?: string }
  | { kind: "text"; key: string; start: number; end: number; page?: number };

export const STORY_TITLES: Record<StoryKind, string> = {
  body: "Document",
  header: "Header",
  footer: "Footer",
  footnotes: "Footnotes",
  endnotes: "Endnotes",
  comments: "Comments",
  glossary: "Glossary (building blocks)",
  drawing: "Drawings & text boxes",
  fields: "Field codes",
  links: "Hyperlink targets",
  alt: "Alt text",
  metadata: "Document properties",
};

/** [start, end) covered by a block (tables: first..last paragraph); null for page breaks / empty tables. */
export function blockRange(b: DocxBlock, paragraphs: readonly DocxParagraph[]): Range | null {
  if (b.kind === "p") {
    const p = paragraphs[b.p];
    return p ? { start: p.start, end: p.end } : null;
  }
  if (b.kind === "break") return null;
  let start = Infinity,
    end = -Infinity;
  for (const row of b.rows)
    for (const cell of row)
      for (const inner of cell) {
        const r = blockRange(inner, paragraphs);
        if (r) {
          start = Math.min(start, r.start);
          end = Math.max(end, r.end);
        }
      }
  return start <= end ? { start, end } : null;
}

export function docxRows(vm: DocxViewerModel): TextRow[] {
  const rows: TextRow[] = [];
  vm.stories.forEach((story, si) => {
    if (!story.blocks.length) return;
    if (story.kind !== "body" || si > 0) {
      rows.push({
        kind: "story",
        key: `s${si}`,
        story: story.kind,
        title: STORY_TITLES[story.kind] ?? story.kind,
        part: story.part,
      });
    }
    let prevNote: string | undefined;
    story.blocks.forEach((b, bi) => {
      const r = blockRange(b, vm.paragraphs);
      const key = `s${si}b${bi}`;
      if (!r) {
        rows.push({ kind: "block", key, start: -1, end: -1, block: b, story: story.kind });
        return;
      }
      const note = b.kind === "p" ? vm.paragraphs[b.p]?.note : undefined;
      rows.push({
        kind: "block",
        key,
        start: r.start,
        end: r.end,
        block: b,
        story: story.kind,
        noteStart: note && note !== prevNote ? note : undefined,
      });
      prevNote = note;
    });
  });
  return rows;
}

export function pdfTextRows(pages: readonly Range[]): TextRow[] {
  const rows: TextRow[] = [];
  pages.forEach((p, i) => {
    rows.push({ kind: "page", key: `p${i}`, page: i });
    rows.push({ kind: "text", key: `t${i}`, start: p.start, end: p.end, page: i });
  });
  return rows;
}

/** Plain text (no layout model): paragraphs separated by blank lines. */
export function plainRows(text: string): TextRow[] {
  const rows: TextRow[] = [];
  const re = /\n{2,}/g;
  let last = 0,
    i = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) rows.push({ kind: "text", key: `x${i++}`, start: last, end: m.index });
    last = m.index + m[0].length;
  }
  if (last < text.length) rows.push({ kind: "text", key: `x${i++}`, start: last, end: text.length });
  return rows;
}

/** Rows that hold text, with their ranges, in document order (for bucketing mentions and offset -> row lookup). */
export function contentRanges(rows: readonly TextRow[]): { ranges: Range[]; rowIndex: number[] } {
  const items: Array<{ r: Range; i: number }> = [];
  rows.forEach((row, i) => {
    if ((row.kind === "block" || row.kind === "text") && row.start >= 0 && row.end >= row.start)
      items.push({ r: { start: row.start, end: row.end }, i });
  });
  // Stories are emitted in text order already; sort defensively (bucketByRanges needs sorted ranges).
  items.sort((a, b) => a.r.start - b.r.start);
  return { ranges: items.map((x) => x.r), rowIndex: items.map((x) => x.i) };
}

/** Rough row height for the virtualizer before measurement (px at font size `fs`). */
export function estimateRowHeight(row: TextRow, fs: number, charsPerLine: number, text?: string): number {
  const lh = fs * 1.6;
  switch (row.kind) {
    case "story":
      return 44;
    case "page":
      return 36;
    case "text":
      return (
        Math.max(1, Math.ceil((row.end - row.start) / charsPerLine) + countNewlines(text, row.start, row.end)) * lh + 8
      );
    case "block": {
      if (row.block.kind === "break") return 28;
      if (row.block.kind === "table") return row.block.rows.length * (lh + 10) + 16;
      return Math.max(1, Math.ceil((row.end - row.start) / charsPerLine)) * lh + fs * 0.6;
    }
  }
}

function countNewlines(text: string | undefined, s: number, e: number): number {
  if (!text) return 0;
  let n = 0;
  for (let i = text.indexOf("\n", s); i >= 0 && i < e; i = text.indexOf("\n", i + 1)) n++;
  return n;
}
