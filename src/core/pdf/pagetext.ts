// Builds the model-facing text of one PDF page plus its PageGeometry from engine-neutral "raw lines" (produced by the
// PDFium text-page adapter, src/core/pdf/pdfium/text.ts; bench/pdf/adapters.js has a pdf.js one). Pure TS.
//
// Text rules (tuned on tests/corpus):
//  - characters of a line are concatenated in engine order; runs of whitespace collapse to one space; leading and
//    trailing spaces of a line are dropped;
//  - a gap wider than `spaceGap` × font size between two glyphs of the same line becomes a synthetic space (pdf.js
//    items, or PDFs that position words without space glyphs);
//  - a comb line (boxed form field, see mergeCombRuns) is joined without spaces: a space only separates groups
//    of boxes;
//  - lines of the same block are joined with "\n", blocks with "\n\n";
//  - de-hyphenation: "Pietr-" + "zaka" (letter before the hyphen, lowercase letter after the break) -> "Pietrzaka"
//    (the hyphen glyph is dropped from the text, its geometry is kept out); "61-" + "309" or "Kowalska-" + "Nowak"
//    (digit before or uppercase after) -> "61-309" / "Kowalska-Nowak" (hyphen kept, no line break); the hyphen is
//    also kept inside e-mail addresses / URLs / domains ("poczta-" + "prywatna.pl" -> "poczta-prywatna.pl");
//  - soft hyphens (U+00AD) are dropped; NUL and other C0 controls become spaces.
import { LINE_STRIDE, type PageGeometry } from "./geometry.ts";

export interface RawLine {
  /** Baseline origin and unit direction in PDF user space. */
  ox: number;
  oy: number;
  dx: number;
  dy: number;
  /** Vertical extent relative to the baseline (vMin <= 0 <= vMax), user-space units. */
  vMin: number;
  vMax: number;
  /** One entry per glyph; may hold several code units (ligature expansion "fi", surrogate pairs). */
  chars: string[];
  /** 2 per glyph: [u0, u1] along the baseline from the origin. */
  u: ArrayLike<number>;
  /** Block (paragraph) id; a change of block id between lines emits "\n\n". */
  block: number;
  /** Font size in user-space units (for the synthetic-space threshold). */
  size: number;
  /**
   * Set on a comb line (mergeCombRuns): distance between neighbouring boxes. Its glyphs are joined without spaces;
   * a space is inserted only where a step is clearly wider than this (a new group of boxes).
   */
  pitch?: number;
}

export interface BuildOptions {
  /** Join soft-hyphenated words across line breaks. Default true. */
  dehyphenate?: boolean;
  /** Insert a space for a gap larger than spaceGap × size between glyphs. Default true. */
  insertSpaces?: boolean;
  /** Default 0.2 (em). */
  spaceGap?: number;
}

const HYPHENS = new Set(["-", "\u2010", "\u00AD"]);
const isWs = (c: string) =>
  c === " " ||
  c === "\t" ||
  c === "\n" ||
  c === "\r" ||
  c === "\f" ||
  c === "\u00A0" ||
  c === "\u2009" ||
  c === "\u202F" ||
  c === "\u2002" ||
  c === "\u2003";
const LOWER = /^\p{Ll}/u;
const LETTER = /\p{L}$/u;
const LETTER_OR_DIGIT = /^[\p{L}\p{N}]/u;

/** Builds page text + geometry. Lines are taken in the given order (engine reading order). */
export function buildPageText(lines: RawLine[], opts: BuildOptions = {}): PageGeometry {
  const dehyphenate = opts.dehyphenate ?? true;
  const insertSpaces = opts.insertSpaces ?? true;
  const spaceGap = opts.spaceGap ?? 0.2;

  // Pass 1: normalize each line into glyph list [{s, u0, u1}] without leading/trailing/duplicate whitespace.
  type G = { s: string; u0: number; u1: number; synth?: boolean };
  const norm: G[][] = lines.map((ln) => {
    const out: G[] = [];
    let prevEnd = -Infinity,
      prevStart = -Infinity;
    for (let k = 0; k < ln.chars.length; k++) {
      let s = ln.chars[k];
      const u0 = ln.u[2 * k],
        u1 = ln.u[2 * k + 1];
      if (s === "\u00AD" && k < ln.chars.length - 1) {
        // soft hyphen mid-line: invisible, but keep the advance
        if (u1 > prevEnd) prevEnd = u1;
        continue;
      }
      if (/^[\u0000-\u001F]$/.test(s)) s = " ";
      if (isWs(s[0]) && s.length === 1) {
        if (out.length && out[out.length - 1].s !== " ") out.push({ s: " ", u0, u1 });
        prevEnd = Math.max(prevEnd, u1);
        continue;
      }
      const gap =
        ln.pitch !== undefined ? u0 - prevStart > COMB_GROUP_GAP * ln.pitch : u0 - prevEnd > spaceGap * ln.size;
      if (insertSpaces && out.length && out[out.length - 1].s !== " " && gap) {
        out.push({ s: " ", u0: prevEnd, u1: u0, synth: true });
      }
      out.push({ s, u0, u1 });
      prevStart = u0;
      prevEnd = Math.max(prevEnd === -Infinity ? u1 : prevEnd, u1);
    }
    while (out.length && out[out.length - 1].s === " ") out.pop();
    return out;
  });

  // Pass 2: emit text with separators and de-hyphenation.
  let text = "";
  const cl: number[] = [];
  const cu: number[] = [];
  const pushChar = (s: string, line: number, u0: number, u1: number) => {
    for (let j = 0; j < s.length; j++) {
      text += s[j];
      cl.push(line);
      // split a multi-unit glyph's advance evenly (ligatures); surrogate pairs get the same box twice
      const n = s.length,
        w = (u1 - u0) / n;
      cu.push(n > 1 && !isSurrogatePair(s) ? u0 + j * w : u0, n > 1 && !isSurrogatePair(s) ? u0 + (j + 1) * w : u1);
    }
  };
  const pushSynth = (s: string) => {
    for (let j = 0; j < s.length; j++) {
      text += s[j];
      cl.push(-1);
      cu.push(0, 0);
    }
  };

  let pendingSep: string | null = null;
  for (let li = 0; li < norm.length; li++) {
    const gl = norm[li];
    if (!gl.length) continue;
    if (pendingSep !== null && text.length) pushSynth(pendingSep);
    pendingSep = null;
    let end = gl.length;
    // look ahead: does this line end with a hyphen that joins the next non-empty line of the same block?
    let join: "drop" | "keep" | null = null;
    const last = gl[end - 1];
    if (dehyphenate && HYPHENS.has(last.s) && end >= 2) {
      let nj = li + 1;
      while (nj < norm.length && !norm[nj].length) nj++;
      const next = nj < norm.length ? norm[nj] : null;
      const before = gl[end - 2].s;
      if (next && lines[nj].block === lines[li].block && LETTER_OR_DIGIT.test(next[0].s) && before !== " ") {
        join = LETTER.test(before) && LOWER.test(next[0].s) ? "drop" : "keep";
        // e-mail addresses, URLs and domains keep their hyphen ("poczta-" + "prywatna.pl")
        if (join === "drop" && (ADDRESS_BEFORE.test(wordBefore(gl, end - 1)) || ADDRESS_AFTER.test(wordAfter(next))))
          join = "keep";
      }
    }
    if (join === "drop") end -= 1;
    for (let k = 0; k < end; k++) {
      const g = gl[k];
      if (g.synth) pushSynth(" ");
      else pushChar(g.s === "\u00AD" ? "-" : g.s, li, g.u0, g.u1);
    }
    if (join) {
      pendingSep = "";
      continue;
    }
    // separator to the next non-empty line
    let nj = li + 1;
    while (nj < norm.length && !norm[nj].length) nj++;
    if (nj < norm.length) pendingSep = lines[nj].block === lines[li].block ? "\n" : "\n\n";
  }

  const L = lines.length;
  const lf = new Float32Array(L * LINE_STRIDE);
  for (let i = 0; i < L; i++) {
    const ln = lines[i],
      o = i * LINE_STRIDE;
    lf[o] = ln.ox;
    lf[o + 1] = ln.oy;
    lf[o + 2] = ln.dx;
    lf[o + 3] = ln.dy;
    lf[o + 4] = ln.vMin;
    lf[o + 5] = ln.vMax;
  }
  return { text, charLine: Int32Array.from(cl), charU: Float32Array.from(cu), lines: lf };
}

/**
 * Merges consecutive raw lines that sit on the same baseline (same direction, baseline offset below `maxPerp` em,
 * the next one starting to the right of the previous one's end minus `maxBack` em) into one line. Justified text is
 * emitted word-by-word by many producers (Chrome/Skia), and engines then report one "line" per word.
 * The merged line keeps the first line's frame and block id; glyph intervals are re-expressed in its frame.
 */
export function mergeBaselineLines(lines: RawLine[], maxPerp = 0.25, maxBack = 0.2): RawLine[] {
  const out: (RawLine & { u: number[] })[] = [];
  for (const ln of lines) {
    if (!ln.chars.length) continue;
    const prev = out[out.length - 1];
    if (prev) {
      const dot = prev.dx * ln.dx + prev.dy * ln.dy;
      const rx = ln.ox - prev.ox,
        ry = ln.oy - prev.oy;
      const pu = rx * prev.dx + ry * prev.dy;
      const pv = -rx * prev.dy + ry * prev.dx;
      const size = Math.max(prev.size, ln.size) || 1;
      const prevEnd = prev.u[prev.u.length - 1];
      const start = pu + ln.u[0];
      const comb = prev.pitch !== undefined || ln.pitch !== undefined; // a comb line keeps its own spacing rule
      if (!comb && dot > 0.999 && Math.abs(pv) < maxPerp * size && start >= prevEnd - maxBack * size) {
        for (let k = 0; k < ln.chars.length; k++) {
          prev.chars.push(ln.chars[k]);
          prev.u.push(pu + ln.u[2 * k], pu + ln.u[2 * k + 1]);
        }
        prev.vMin = Math.min(prev.vMin, ln.vMin + pv);
        prev.vMax = Math.max(prev.vMax, ln.vMax + pv);
        prev.size = Math.max(prev.size, ln.size);
        continue;
      }
    }
    out.push({ ...ln, chars: [...ln.chars], u: Array.from(ln.u) });
  }
  return out;
}

/** In a comb line, a step wider than this many pitches starts a new group of boxes (a space in the text). */
const COMB_GROUP_GAP = 1.5;

/**
 * Boxed ("comb") form fields: every character sits in its own box and is drawn as its own text object, often not in
 * reading order, so engines report one line per character ("9", "3", "1", ...). This collects single-glyph lines
 * that share a baseline and follow each other at box distance, and replaces each such run with ONE line in
 * left-to-right order, so an identifier typed into boxes reads "44051401359" again and its rule can validate it.
 *
 * A run needs at least `minRun` single-glyph lines with the same font size, each step between `minStep` and
 * `maxStep` em. The merged line takes the place of the run's first line in the given order, uses the leftmost
 * glyph's frame and carries `pitch` (the smallest step), which buildPageText uses for spacing.
 */
export function mergeCombRuns(lines: RawLine[], minRun = 3, maxStep = 3, minStep = 0.3, maxPerp = 0.25): RawLine[] {
  // Lines with exactly one visible glyph, and which glyph that is.
  const cands: { i: number; k: number }[] = [];
  lines.forEach((ln, i) => {
    let k = -1;
    for (let j = 0; j < ln.chars.length; j++) {
      if (ln.chars[j].length === 1 && isWs(ln.chars[j])) continue;
      if (k >= 0) return;
      k = j;
    }
    if (k >= 0 && [...ln.chars[k]].length === 1) cands.push({ i, k });
  });
  if (cands.length < minRun) return lines;

  /** One glyph of a row: its line, text, interval along the row, and its line origin (along / across the row). */
  type Member = { i: number; s: string; u0: number; u1: number; o: number; pv: number };
  const merged = new Map<number, RawLine>(); // index of a run's first line -> the merged line
  const dropped = new Set<number>();
  const taken = new Uint8Array(cands.length);
  for (let a = 0; a < cands.length; a++) {
    if (taken[a]) continue;
    const A = lines[cands[a].i];
    // Every candidate on A's baseline, positioned along it.
    const row: Member[] = [];
    for (let b = a; b < cands.length; b++) {
      if (taken[b]) continue;
      const B = lines[cands[b].i],
        k = cands[b].k;
      const size = Math.max(A.size, B.size) || 1;
      if (A.dx * B.dx + A.dy * B.dy <= 0.999 || Math.abs(A.size - B.size) > 0.15 * size) continue;
      const rx = B.ox - A.ox,
        ry = B.oy - A.oy;
      const pu = rx * A.dx + ry * A.dy,
        pv = -rx * A.dy + ry * A.dx;
      if (Math.abs(pv) >= maxPerp * size) continue;
      taken[b] = 1;
      row.push({ i: cands[b].i, s: B.chars[k], u0: pu + B.u[2 * k], u1: pu + B.u[2 * k + 1], o: pu, pv });
    }
    if (row.length < minRun) continue;
    row.sort((x, y) => x.u0 - y.u0);
    const size = A.size || 1;
    for (let start = 0, j = 1; j <= row.length; j++) {
      const step = j < row.length ? row[j].u0 - row[j - 1].u0 : Infinity;
      if (step >= minStep * size && step <= maxStep * size) continue;
      const run = row.slice(start, j);
      start = j;
      if (run.length < minRun) continue;
      const left = run[0],
        L = lines[left.i];
      let pitch = Infinity,
        vMin = 0,
        vMax = 0,
        first = left.i,
        fontSize = 0;
      const u: number[] = [];
      run.forEach((m, n) => {
        const ln = lines[m.i];
        if (n) pitch = Math.min(pitch, m.u0 - run[n - 1].u0);
        u.push(m.u0 - left.o, m.u1 - left.o);
        vMin = Math.min(vMin, ln.vMin + m.pv - left.pv);
        vMax = Math.max(vMax, ln.vMax + m.pv - left.pv);
        if (m.i < first) first = m.i;
        if (ln.size > fontSize) fontSize = ln.size;
      });
      for (const m of run) dropped.add(m.i);
      merged.set(first, {
        ox: L.ox,
        oy: L.oy,
        dx: L.dx,
        dy: L.dy,
        vMin,
        vMax,
        chars: run.map((m) => m.s),
        u,
        block: lines[first].block,
        size: fontSize,
        pitch,
      });
    }
  }
  if (!merged.size) return lines;
  const out: RawLine[] = [];
  lines.forEach((ln, i) => {
    const m = merged.get(i);
    if (m) out.push(m);
    else if (!dropped.has(i)) out.push(ln);
  });
  return out;
}

const ADDRESS_BEFORE = /@|\/|www\./i;
const ADDRESS_AFTER = /@|\/|\.\p{L}{2,}/u;

/** Text of the glyphs before index `end` back to the previous space. */
function wordBefore(gl: { s: string }[], end: number): string {
  let s = "";
  for (let k = end - 1; k >= 0 && gl[k].s !== " "; k--) s = gl[k].s + s;
  return s;
}

/** Text of the first word of a line. */
function wordAfter(gl: { s: string }[]): string {
  let s = "";
  for (let k = 0; k < gl.length && gl[k].s !== " "; k++) s += gl[k].s;
  return s;
}

function isSurrogatePair(s: string): boolean {
  return s.length === 2 && s.charCodeAt(0) >= 0xd800 && s.charCodeAt(0) <= 0xdbff;
}

/**
 * Concatenates page texts into one document text with "\f" between pages (same convention as the corpus GT), and
 * returns the start offset of every page so document offsets map back to (page, page offset).
 */
export function joinPages(pages: { text: string }[]): { text: string; pageStart: number[] } {
  const pageStart: number[] = [];
  let text = "";
  pages.forEach((p, i) => {
    if (i) text += "\f";
    pageStart.push(text.length);
    text += p.text;
  });
  return { text, pageStart };
}

/** Maps a document offset to [pageIndex, offset within page] using joinPages().pageStart. */
export function locate(pageStart: number[], offset: number): [number, number] {
  let lo = 0,
    hi = pageStart.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pageStart[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return [lo, offset - pageStart[lo]];
}
