// Paragraph (block) decision over finished lines, engine-neutral: sets RawLine.block, which buildPageText turns into
// "\n" (same block) or "\n\n" (new block). Designed for this project and tuned on its own ground truth, the paragraph
// structure of the corpus plainText and of the LaTeX fixtures' sources: each threshold swept over the labelled line
// transitions, set in the middle of its plateau; GT hard breaks found as blank lines, F1 averaged over documents 98.5.
//
// Lines arrive in reading order. Between a line P and the next line N a new paragraph starts when:
//  - the text direction changes;
//  - N is not below P (another column or region), unless P is full and neither ends a sentence nor N opens an item;
//  - N opens a list item: a short marker ("1.", "2.3)", "a)", "(iv)", a dash, a symbol or a non-ASCII punctuation
//    mark such as a bullet), then a word gap;
//  - the font size changes;
//  - P or N is a tabular line (one word gap much wider than the line's narrowest one), unless N continues one of P's
//    cells;
//  - the baselines are further apart than the page's usual line spacing allows;
//  - N starts further right than P (first-line indent), unless it continues one of P's cells (hanging indent of a
//    list item, wrapped table cell, label and value);
//  - N starts much further left than P (P was not a first line), or both share the right edge while N's left edge
//    is its own (right-aligned lines are set one by one);
//  - P ends short: N's first word would have fitted at the end of P within the text column.
// A line ending in a hyphen after a letter, followed by a line starting with a lowercase letter, continues the
// paragraph (a word broken across lines; buildPageText joins it).
import type { RawLine } from "./pagetext.ts";

/** Thresholds of the paragraph rule. Lengths in em (the larger font size of the two lines compared). */
export interface ParagraphRule {
  /** Relative font-size change that starts a paragraph. */
  size: number;
  /** A baseline step wider than the page's usual line spacing by this fraction starts a paragraph. */
  growth: number;
  /** Line spacing assumed when the page shows no usual spacing. */
  step: number;
  /** First-line indent that starts a paragraph. */
  indent: number;
  /** An outdent wider than this cannot follow an indented first line: it starts a paragraph. */
  maxIndent: number;
  /** Edges and word starts closer than this count as aligned. */
  align: number;
  /** Slack of the fit test: P ends short when the free space after it exceeds N's first word plus this. */
  fit: number;
  /** Lines either way, in reading order, that can define a line's text column... */
  window: number;
  /** ...when they share its left edge and lie within this distance across its baseline. */
  column: number;
  /** A line is tabular when a word gap is wider than this... */
  cell: number;
  /** ...and this many times its narrowest word gap. */
  uniform: number;
  /** A word after a gap wider than this starts a cell that the next line can continue. */
  hangGap: number;
}

export const DEFAULT_PARAGRAPH_RULE: ParagraphRule = {
  size: 0.1,
  growth: 0.2,
  step: 1.5,
  indent: 0.75,
  maxIndent: 6,
  align: 0.5,
  fit: 0.5,
  window: 4,
  column: 20,
  cell: 2,
  uniform: 3,
  hangGap: 0.5,
};

const SAME_DIRECTION = 0.999;
/** Words split at space characters and at gaps wider than this share of the font size (as buildPageText does). */
const WORD_GAP = 0.2;
const LOWER = /^\p{Ll}/u;
const LETTER = /\p{L}/u;
const HYPHENS = new Set(["-", "‐", "­"]);
const SENTENCE_END = /[.!?:;]/;
// Item markers by shape: up to three digits with optional dotted levels closed by "." or ")"; one letter or a roman
// numeral closed by ")" (a letter and a dot is too often an initial or "r." for "rok"); optionally opened by "(".
const NUMBERED = /^\(?(?:\p{Nd}{1,3}(?:\.\p{Nd}{1,3})*[.)]|(?:\p{L}|[ivxlcdmIVXLCDM]{1,6})\))$/u;
// ...or one dash, one "other symbol", or one non-ASCII "other punctuation" character (bullets), except the section
// and pilcrow signs, which start references ("art. 5 § 2") more often than items.
const SYMBOL = /^(?:\p{Dash}|\p{So}|(?![\x00-\x7F\u00A7\u00B6])\p{Po})$/u;

interface Word {
  s: string;
  u0: number;
  u1: number;
}

interface LineInfo {
  line: RawLine;
  /** Extent along the baseline, relative to the line origin. */
  start: number;
  end: number;
  words: Word[];
  /** gaps[k]: space between words k and k + 1. */
  gaps: number[];
  marker: boolean;
  first: string;
  last: string;
  beforeLast: string;
}

function info(line: RawLine): LineInfo {
  const words: Word[] = [];
  let cur: Word | null = null;
  let prevEnd = -Infinity;
  for (let k = 0; k < line.chars.length; k++) {
    const s = line.chars[k];
    const u0 = line.u[2 * k],
      u1 = line.u[2 * k + 1];
    if (s.trim() === "") {
      cur = null;
      continue;
    }
    if (!cur || (line.pitch === undefined && u0 - prevEnd > WORD_GAP * line.size)) {
      cur = { s: "", u0, u1 };
      words.push(cur);
    }
    cur.s += s;
    cur.u1 = Math.max(cur.u1, u1);
    prevEnd = Math.max(prevEnd, u1);
  }
  const gaps: number[] = [];
  for (let k = 1; k < words.length; k++) gaps.push(words[k].u0 - words[k - 1].u1);
  const chars = [...words.map((w) => w.s).join("")];
  return {
    line,
    start: words.length ? Math.min(...words.map((w) => w.u0)) : 0,
    end: words.length ? Math.max(...words.map((w) => w.u1)) : 0,
    words,
    gaps,
    marker: words.length > 1 && (NUMBERED.test(words[0].s) || SYMBOL.test(words[0].s)),
    first: chars[0] ?? "",
    last: chars[chars.length - 1] ?? "",
    beforeLast: chars[chars.length - 2] ?? "",
  };
}

/** Position of b's origin in a's frame: [along a's baseline, across it (positive = above)]. */
function rel(a: RawLine, b: RawLine): [number, number] {
  const rx = b.ox - a.ox,
    ry = b.oy - a.oy;
  return [rx * a.dx + ry * a.dy, -rx * a.dy + ry * a.dx];
}

const sameDirection = (a: RawLine, b: RawLine) => a.dx * b.dx + a.dy * b.dy > SAME_DIRECTION;

/** The page's usual baseline step in em: the most frequent step (0.05 em bins) between neighbouring lines. */
function usualStep(lines: RawLine[]): number | null {
  const bins = new Map<number, number>();
  for (let i = 1; i < lines.length; i++) {
    const a = lines[i - 1],
      b = lines[i];
    if (!sameDirection(a, b) || Math.abs(a.size - b.size) > 0.05 * Math.max(a.size, b.size)) continue;
    const s = -rel(a, b)[1] / (Math.max(a.size, b.size) || 1);
    if (s < 0.8 || s > 3) continue;
    const k = Math.round(s / 0.05);
    bins.set(k, (bins.get(k) ?? 0) + 1);
  }
  let best: number | null = null,
    count = 1; // seen once is not "usual"
  for (const [k, n] of bins) if (n > count || (n === count && best !== null && k < best)) [best, count] = [k, n];
  return best === null ? null : best * 0.05;
}

/** Cells of a line after the first: word groups split at gaps wider than `hangGap` em (and after an item marker). */
function cells(g: LineInfo, rule: ParagraphRule): [number, number][] {
  const out: [number, number][] = [];
  let cur: [number, number] | null = null;
  const em = g.line.size || 1;
  g.words.forEach((w, k) => {
    if (k > 0 && (g.gaps[k - 1] > rule.hangGap * em || (k === 1 && g.marker))) {
      cur = [w.u0, w.u1];
      out.push(cur);
    } else if (cur) cur[1] = w.u1;
  });
  return out;
}

/** Assigns `block` to every line (in place) and returns the lines. */
export function assignParagraphs(lines: RawLine[], rule: ParagraphRule = DEFAULT_PARAGRAPH_RULE): RawLine[] {
  const g = lines.map(info);
  const usual = usualStep(lines);
  // right edge of each line's text column (relative to its origin), and whether another line shares its left edge
  const edge: number[] = [];
  const leftShared: boolean[] = [];
  for (let i = 0; i < g.length; i++) {
    const em = g[i].line.size || 1;
    let e = g[i].end,
      shared = false;
    for (let j = Math.max(0, i - rule.window); j <= Math.min(g.length - 1, i + rule.window); j++) {
      if (j === i || !sameDirection(g[i].line, g[j].line)) continue;
      const [along, across] = rel(g[i].line, g[j].line);
      if (Math.abs(across) > rule.column * em || Math.abs(along + g[j].start - g[i].start) > rule.align * em) continue;
      shared = true;
      e = Math.max(e, along + g[j].end);
    }
    edge.push(e);
    leftShared.push(shared);
  }
  let block = 0;
  for (let i = 0; i < g.length; i++) {
    if (i > 0 && startsParagraph(g[i - 1], g[i], edge[i - 1], leftShared[i], usual, rule)) block++;
    lines[i].block = block;
  }
  return lines;
}

function startsParagraph(
  P: LineInfo,
  N: LineInfo,
  edgeP: number,
  nLeftShared: boolean,
  usual: number | null,
  rule: ParagraphRule,
): boolean {
  const a = P.line,
    b = N.line;
  if (!sameDirection(a, b)) return true;
  const em = Math.max(a.size, b.size) || 1;
  const [along, across] = rel(a, b);
  const step = -across;
  const nStart = along + N.start,
    nEnd = along + N.end;
  // fit test: would N's first word have fitted at the end of P, within P's text column?
  const column = Math.abs(nStart - P.start) <= rule.align * em ? Math.max(edgeP, nEnd) : edgeP;
  const firstWord = N.words.length ? N.words[0].u1 - N.words[0].u0 : 0;
  const short = column - P.end > firstWord + rule.fit * em;
  const broken = HYPHENS.has(P.last) && LETTER.test(P.beforeLast) && LOWER.test(N.first);
  if (step < 0.5 * em) return short || N.marker || (!broken && SENTENCE_END.test(P.last));
  if (broken) return false;
  if (N.marker) return true;
  if (Math.abs(a.size - b.size) > rule.size * em) return true;
  // N continues one of P's cells: starts under it or lies within it
  const under = cells(P, rule).some(
    ([s, e]) =>
      Math.abs(s - nStart) <= rule.align * em || (nStart >= s - rule.align * em && nEnd <= e + rule.align * em),
  );
  const tabular = (x: LineInfo) => {
    const widest = Math.max(0, ...x.gaps);
    return widest > rule.cell * em && (x.gaps.length < 2 || widest > rule.uniform * Math.min(...x.gaps));
  };
  if (!under && (tabular(P) || tabular(N))) return true;
  if (step > (usual ?? rule.step) * em * (1 + rule.growth)) return true;
  if (nStart - P.start > rule.indent * em && !under) return true;
  if (P.start - nStart > rule.maxIndent * em) return true;
  if (P.start - nStart > rule.align * em && Math.abs(nEnd - P.end) <= rule.align * em && !nLeftShared) return true;
  return short && !under;
}
