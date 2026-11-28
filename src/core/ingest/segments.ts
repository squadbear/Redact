// Detection segments for flowing text (DOCX, TXT): contiguous chunks of whole paragraphs, each at most `maxLen`
// characters. A paragraph longer than `maxLen` is split at a sentence end, else at whitespace, else hard.
// (PDF uses one segment per page instead.)

export interface TextSegment {
  index: number;
  start: number;
  end: number;
}

export const DEFAULT_SEGMENT_CHARS = 4000;

const isHighSurrogate = (c: number) => c >= 0xd800 && c <= 0xdbff;

/** Last index i in (from, to] such that a cut before i is allowed by `ok`; -1 if none. */
function lastCut(_text: string, from: number, to: number, ok: (i: number) => boolean): number {
  for (let i = to; i > from; i--) if (ok(i)) return i;
  return -1;
}

/**
 * Splits `text` into contiguous, non-overlapping segments covering it entirely. Cuts are placed right after a line
 * break when possible (whole paragraphs, table rows), preferring the latest break that keeps the chunk at least half
 * full; then after sentence punctuation + space; then after any whitespace.
 */
export function chunkText(text: string, maxLen = DEFAULT_SEGMENT_CHARS): TextSegment[] {
  const out: TextSegment[] = [];
  const n = text.length;
  if (n === 0) return [{ index: 0, start: 0, end: 0 }];
  let start = 0;
  while (start < n) {
    if (n - start <= maxLen) {
      out.push({ index: out.length, start, end: n });
      break;
    }
    const limit = start + maxLen;
    const half = start + (maxLen >> 1);
    const afterBreak = (i: number) => text.charCodeAt(i - 1) === 10 || text.charCodeAt(i - 1) === 12;
    const afterSentence = (i: number) => /\s/.test(text[i - 1]) && /[.!?;:…]/.test(text[i - 2] ?? "");
    const afterSpace = (i: number) => /\s/.test(text[i - 1]);
    let cut = lastCut(text, half, limit, afterBreak);
    if (cut < 0) cut = lastCut(text, start, limit, afterBreak);
    if (cut < 0) cut = lastCut(text, half, limit, afterSentence);
    if (cut < 0) cut = lastCut(text, start, limit, afterSpace);
    if (cut < 0) cut = isHighSurrogate(text.charCodeAt(limit - 1)) ? limit - 1 : limit;
    out.push({ index: out.length, start, end: cut });
    start = cut;
  }
  return out;
}
