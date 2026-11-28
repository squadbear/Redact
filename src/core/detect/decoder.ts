// Word-level decoder for bardsai/eu-pii-anonimization-multilang-v3 (ModernBERT token classifier, 37 PII types, BIO).
//
// The model and its reference decoder are by bards.ai (https://bards.ai), Apache-2.0; see NOTICE.
//
// Pure TS: no DOM, no transformers.js, no Node APIs. It is a faithful port of the official in-browser decoder
// (HF space `pii.js`, itself a port of the model repo's `pii_detector.py`), restructured so that the model can be
// run by any scheduler (batched, cross-document, WebGPU or WASM):
//
//   const offsets = tokenOffsets(text, tokens);            // UTF-16 char span of every token
//   const windows = planWindows(ids.length, { window: 512, overlap: 128 });
//   const acc = new CharProbAccumulator(text, offsets, labelScheme);
//   for (const w of windows) {                             // in plan order (see `accumulate` for why)
//     const input = windowInputIds(ids, w, special);       // [<bos>, ...ids[w.start..w.end), <eos>]
//     const logits = runModel(input);                       // Float32Array [input.length, numLabels]
//     acc.accumulate(w, logits, 0);
//   }
//   const spans = acc.finalize();                          // Span[] (start, end, label, text, score)
//
// For 512/128 windows the spans are identical to pii.js (verified by tests/unit/decoder.test.ts golden fixtures):
// every floating-point operation that feeds an argmax or a threshold is performed in the same order and precision.
//
// Algorithm (from the model card):
//  1. Text is split into `window`-token windows (incl. <bos>/<eos>) that overlap by `overlap` tokens.
//  2. Per token: softmax over the 75 BIO labels, B-/I- mass pooled per type; added to the token's first non-space
//     char. Each word gets the type with the highest mean probability over its sub-tokens (and all windows).
//     Words are split on whitespace and , ; | " < > ( ) [ ] { } * ^ with edge punctuation trimmed.
//  3. Neighbouring words of the same type merge unless the next word looks like a new entity (B-mass >= 0.5),
//     the gap contains something other than " ,-/.()" or the gap contains a blank line.
//  4. Format checks drop implausible spans (links must look like URLs, phones need 5+ digits, IDs 2+ digits).
//  5. Every regex-matched e-mail address becomes EMAIL_ADDRESS (overlapping model spans are dropped).

import { PII_LABELS, type PiiLabel, type Span } from "../types";

// ---------------------------------------------------------------------------------------------------------------
// Regexes and format checks (verbatim from pii.js)
// ---------------------------------------------------------------------------------------------------------------

/** Python's Unicode `\w`. */
const W = "[\\p{L}\\p{N}_]";
/** E-mail regex, Unicode-aware port of pii_detector.py's `_EMAIL`. */
export const EMAIL_RE =
  /(?<![\p{L}\p{N}_.+-])[\p{L}\p{N}_.+-]+@[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*\.[A-Za-z]{2,}(?![\p{L}\p{N}_-])/gu;
const URLISH_RE = new RegExp(`(https?://|www\\.|${W}\\.[a-z]{2,}(?!${W})|/${W})`, "iu");
/** A "word": maximal run of chars that are not whitespace and not , ; | " < > ( ) [ ] { } * ^ */
const WORD_RE = /[^\s,;|"<>()[\]{}*^]+/gu;
const BYTE_TOKEN_RE = /^<0x([0-9A-Fa-f]{2})>$/;
const SPACE_RE = /\s/u;
const DIGIT_RE = /\p{Nd}/u;
const WORD_LEAD_TRIM = "([{<\"'«„";
const WORD_TAIL_TRIM = ")]}>\"'».,;:!?";
const MERGE_GAP_CHARS = " ,-/.()";
/** Types that must contain at least 2 digits to be kept. */
const ID_TYPES: ReadonlySet<string> = new Set([
  "PERSON_IDENTIFIER",
  "BANK_ACCOUNT_IDENTIFIER",
  "PAYMENT_CARD",
  "ACCOUNT_IDENTIFIER",
  "DOCUMENT_IDENTIFIER",
  "VEHICLE_IDENTIFIER",
]);
/** Metaspace marker used by the (Gemma-style) tokenizer for a space. */
const METASPACE = "▁";

const isSpace = (c: string): boolean => SPACE_RE.test(c);

/** Format check per type: a link must look like a URL, phone numbers need 5+ digits, ID types need 2+ digits. */
export function isPlausibleSpan(text: string, start: number, end: number, label: string): boolean {
  const v = text.slice(start, end);
  if (label === "IDENTIFYING_LINK") return URLISH_RE.test(v);
  let digits = 0;
  for (const c of v) if (DIGIT_RE.test(c)) digits++;
  if (label === "PHONE_NUMBER") return digits >= 5;
  if (ID_TYPES.has(label)) return digits >= 2;
  return true;
}

/** All regex e-mail matches as [start, end) UTF-16 offsets. */
export function findEmails(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const m of text.matchAll(EMAIL_RE)) out.push([m.index, m.index + m[0].length]);
  return out;
}

function stripChars(s: string, chars: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && chars.includes(s[a])) a++;
  while (b > a && chars.includes(s[b - 1])) b--;
  return s.slice(a, b);
}

// ---------------------------------------------------------------------------------------------------------------
// Token offsets
// ---------------------------------------------------------------------------------------------------------------

const utf8len = (cp: number): number => (cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4);

/**
 * UTF-16 [start, end) char span of every token, the way HF `tokenizers` reports offsets for this Metaspace/BPE
 * tokenizer with byte fallback. Takes the token *strings* (vocab pieces, e.g. "▁Kowal", "ski", "<0xF0>").
 *
 * - Leading "▁" consume a real space if there is one (the first token gets a "▁" prepended even without a space).
 * - Byte-fallback tokens (<0xNN>): every byte token of a character gets that character's whole span.
 * - Tokens that do not advance the cursor get a 1-char span at the cursor (or an empty span at the end of text).
 *
 * Returned as a flat Int32Array [s0, e0, s1, e1, ...] to keep 1M-char documents cheap.
 */
export function tokenOffsets(text: string, tokens: ArrayLike<string>): Int32Array {
  const n = tokens.length;
  const offs = new Int32Array(n * 2);
  let pos = 0;
  let bytesLeft = 0;
  let byteStart = 0;
  let byteEnd = 0;
  for (let k = 0; k < n; k++) {
    const t = tokens[k];
    if (t.length === 6 && t.charCodeAt(0) === 60 /* < */ && BYTE_TOKEN_RE.test(t)) {
      if (bytesLeft === 0) {
        const cp = text.codePointAt(pos) ?? 0x20;
        const w = cp > 0xffff ? 2 : 1;
        byteStart = pos;
        byteEnd = pos + w;
        bytesLeft = utf8len(cp);
      }
      offs[2 * k] = byteStart;
      offs[2 * k + 1] = byteEnd;
      bytesLeft--;
      if (bytesLeft === 0) pos = byteEnd;
      continue;
    }
    const start = pos;
    let i = 0;
    while (i < t.length && t[i] === METASPACE) {
      if (text[pos] === " ") pos++;
      i++;
    }
    const rest = i < t.length ? t.slice(i).replaceAll(METASPACE, " ") : "";
    if (rest) {
      if (text.startsWith(rest, pos)) pos += rest.length;
      else {
        const found = text.indexOf(rest, pos);
        if (found >= 0) pos = found + rest.length;
      }
    }
    offs[2 * k] = start;
    offs[2 * k + 1] = pos > start ? pos : Math.min(start + 1, text.length);
  }
  return offs;
}

// ---------------------------------------------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------------------------------------------

export interface WindowOptions {
  /** Model sequence length per window INCLUDING <bos> and <eos>. Reference: 512. */
  window: number;
  /** Tokens shared by consecutive windows. Reference: 128. */
  overlap: number;
}

export const DEFAULT_WINDOW: Readonly<WindowOptions> = Object.freeze({ window: 512, overlap: 128 });

/** A window over the document's token ids (without special tokens): ids[start, end). */
export interface TokenWindow {
  /** Position of this window in the plan (0-based). Windows must be accumulated in this order for exact parity. */
  index: number;
  start: number;
  end: number;
}

/**
 * Sliding windows over `nTokens` content tokens. Each window holds up to `window - 2` content tokens (room for
 * <bos>/<eos>) and starts `window - 2 - overlap` tokens after the previous one; the last window ends at nTokens
 * (it may be shorter). Same plan as pii.js / HF `return_overflowing_tokens` with `stride=overlap`.
 * An empty document yields one empty window (pii.js also runs the model once on [<bos>, <eos>]).
 */
export function planWindows(nTokens: number, opts: WindowOptions = DEFAULT_WINDOW): TokenWindow[] {
  const body = opts.window - 2;
  const step = body - opts.overlap;
  if (body <= 0 || step <= 0) throw new RangeError(`invalid window ${opts.window} / overlap ${opts.overlap}`);
  const out: TokenWindow[] = [];
  for (let st = 0; ; st += step) {
    out.push({ index: out.length, start: st, end: Math.min(st + body, nTokens) });
    if (st + body >= nTokens) break;
  }
  return out;
}

export interface SpecialTokens {
  bos: number;
  eos: number;
  pad: number;
}

/** Defaults for this model's tokenizer (<pad>=0, <eos>=1, <bos>=2). Prefer reading them from the tokenizer. */
export const MODEL_SPECIAL_TOKENS: Readonly<SpecialTokens> = Object.freeze({ bos: 2, eos: 1, pad: 0 });

/** Number of model positions a window occupies (content + <bos> + <eos>). */
export const windowSeqLen = (w: TokenWindow): number => w.end - w.start + 2;

export interface PackedBatch {
  /** int64 input ids, row-major [batch, seqLen]. */
  inputIds: BigInt64Array;
  /** int64 attention mask (1 = real token incl. <bos>/<eos>, 0 = padding), [batch, seqLen]. */
  attentionMask: BigInt64Array;
  batch: number;
  seqLen: number;
}

/**
 * Packs windows (possibly from different documents) into one right-padded int64 batch.
 * `padTo` forces a fixed sequence length (static shapes / WebGPU pipeline reuse); it must be >= the longest window.
 * Logits row for content token j of row b is at ((b * seqLen) + j + 1) * numLabels.
 */
export function packBatch(
  items: ReadonlyArray<{ ids: ArrayLike<number>; window: TokenWindow }>,
  special: SpecialTokens = MODEL_SPECIAL_TOKENS,
  padTo = 0,
): PackedBatch {
  let seqLen = padTo;
  for (const it of items) seqLen = Math.max(seqLen, windowSeqLen(it.window));
  if (padTo && seqLen > padTo) throw new RangeError(`window of ${seqLen} positions does not fit padTo=${padTo}`);
  const batch = items.length;
  const inputIds = new BigInt64Array(batch * seqLen).fill(BigInt(special.pad));
  const attentionMask = new BigInt64Array(batch * seqLen);
  const bos = BigInt(special.bos);
  const eos = BigInt(special.eos);
  for (let b = 0; b < batch; b++) {
    const { ids, window: w } = items[b];
    const row = b * seqLen;
    const len = w.end - w.start;
    inputIds[row] = bos;
    for (let j = 0; j < len; j++) inputIds[row + 1 + j] = BigInt(ids[w.start + j]);
    inputIds[row + 1 + len] = eos;
    attentionMask.fill(1n, row, row + len + 2);
  }
  return { inputIds, attentionMask, batch, seqLen };
}

// ---------------------------------------------------------------------------------------------------------------
// Label scheme
// ---------------------------------------------------------------------------------------------------------------

/** Precomputed mapping from the model's BIO labels to entity types. Build once per model with `labelScheme`. */
export interface LabelScheme {
  /** BIO labels in logit order (id2label). */
  labels: readonly string[];
  /** Entity types, sorted (pii.js/pii_detector.py order). Column `types.length` is "O". */
  types: readonly string[];
  /** label index -> type column (O -> types.length). */
  colOf: Int32Array;
  /** label index -> 1 if B-/S- label. */
  isB: Uint8Array;
}

/**
 * Builds the label scheme from `config.json`'s id2label (object with numeric-string keys) or an ordered array.
 */
export function labelScheme(id2label: Record<string, string> | readonly string[]): LabelScheme {
  const labels: string[] = Array.isArray(id2label)
    ? [...(id2label as readonly string[])]
    : Object.keys(id2label as Record<string, string>)
        .map(Number)
        .sort((a, b) => a - b)
        .map((k) => (id2label as Record<string, string>)[k]);
  const typeOf = (l: string): string => l.split("-").slice(1).join("-");
  const types = [...new Set(labels.filter((l) => l !== "O").map(typeOf))].sort();
  const tix = new Map(types.map((t, i) => [t, i] as const));
  const colOf = new Int32Array(labels.length);
  const isB = new Uint8Array(labels.length);
  labels.forEach((l, i) => {
    colOf[i] = l === "O" ? types.length : tix.get(typeOf(l))!;
    isB[i] = l.startsWith("B-") || l.startsWith("S-") ? 1 : 0;
  });
  return { labels, types, colOf, isB };
}

// ---------------------------------------------------------------------------------------------------------------
// Accumulation + finalization
// ---------------------------------------------------------------------------------------------------------------

const KNOWN_LABELS: ReadonlySet<string> = new Set(PII_LABELS);

/**
 * Accumulates per-token label probabilities of every window of one document and turns them into spans.
 *
 * Memory: probabilities are stored per distinct token start char ("slot"), not per char: ~38 float64 per token
 * (≈ 9 MB per 100k chars of Polish text) instead of 38 per char. Drop the accumulator after `finalize()`.
 */
export class CharProbAccumulator {
  readonly text: string;
  readonly scheme: LabelScheme;
  /** Number of probability columns (types + O). */
  readonly T: number;
  /** token index -> slot index, or -1 for tokens with an empty span (they never contribute). */
  private readonly slotOfToken: Int32Array;
  /** slot -> char position (sorted ascending). */
  private readonly slotPos: Int32Array;
  private readonly acc: Float64Array;
  private readonly cnt: Float64Array;
  private readonly bmass: Float64Array;
  private readonly prob: Float64Array;
  private nextWindow = 0;
  private outOfOrder = false;

  constructor(text: string, offsets: Int32Array, scheme: LabelScheme) {
    this.text = text;
    this.scheme = scheme;
    this.T = scheme.types.length + 1;
    const nTok = offsets.length >> 1;
    // Anchor char of every token: its first non-space char (offsets of Metaspace tokens include the leading space).
    const anchor = new Int32Array(nTok).fill(-1);
    let monotonic = true;
    let last = -1;
    for (let k = 0; k < nTok; k++) {
      let s = offsets[2 * k];
      const e = offsets[2 * k + 1];
      if (e <= s) continue;
      while (s < e - 1 && isSpace(text[s])) s++;
      anchor[k] = s;
      if (s < last) monotonic = false;
      last = s;
    }
    this.slotOfToken = new Int32Array(nTok).fill(-1);
    if (monotonic) {
      // Common case (tokenOffsets output is monotonic): consecutive tokens with the same anchor share a slot.
      const pos: number[] = [];
      for (let k = 0; k < nTok; k++) {
        const s = anchor[k];
        if (s < 0) continue;
        if (pos.length === 0 || pos[pos.length - 1] !== s) pos.push(s);
        this.slotOfToken[k] = pos.length - 1;
      }
      this.slotPos = Int32Array.from(pos);
    } else {
      // Defensive path for externally supplied offsets: sorted unique anchors + lookup.
      const uniq = [...new Set(Array.from(anchor).filter((s) => s >= 0))].sort((a, b) => a - b);
      const slotOf = new Map(uniq.map((s, i) => [s, i] as const));
      for (let k = 0; k < nTok; k++) if (anchor[k] >= 0) this.slotOfToken[k] = slotOf.get(anchor[k])!;
      this.slotPos = Int32Array.from(uniq);
    }
    const pos = this.slotPos;
    this.acc = new Float64Array(pos.length * this.T);
    this.cnt = new Float64Array(pos.length);
    this.bmass = new Float64Array(pos.length);
    this.prob = new Float64Array(scheme.labels.length);
  }

  /**
   * Adds one window's logits. `logits` holds rows of `numLabels` floats; the row of the window's <bos> is at
   * `base` (so content token j is row base/numLabels + j + 1). Works for unbatched outputs (base = 0) and for
   * batched outputs (base = b * seqLen * numLabels).
   *
   * Windows should be added in plan order: float64 sums over overlapping windows are then bit-identical to the
   * reference decoder. Out-of-order accumulation is allowed but may differ in the last ulp (flagged by
   * `exactOrder === false`).
   */
  accumulate(win: TokenWindow, logits: ArrayLike<number>, base = 0): void {
    if (win.index !== this.nextWindow) this.outOfOrder = true;
    this.nextWindow = win.index + 1;
    const { colOf, isB } = this.scheme;
    const L = colOf.length;
    const T = this.T;
    const p = this.prob;
    const { acc, cnt, bmass, slotOfToken } = this;
    for (let k = win.start, j = 0; k < win.end; k++, j++) {
      const slot = slotOfToken[k];
      if (slot < 0) continue;
      const row = base + (j + 1) * L;
      let mx = -Infinity;
      for (let c = 0; c < L; c++) mx = Math.max(mx, logits[row + c]);
      let z = 0;
      for (let c = 0; c < L; c++) {
        p[c] = Math.exp(logits[row + c] - mx);
        z += p[c];
      }
      let pb = 0;
      const o = slot * T;
      for (let c = 0; c < L; c++) {
        const q = p[c] / z;
        acc[o + colOf[c]] += q;
        if (isB[c]) pb += q;
      }
      cnt[slot] += 1;
      bmass[slot] += pb;
    }
  }

  /** False if windows were accumulated out of plan order (results may differ from the reference in rare ties). */
  get exactOrder(): boolean {
    return !this.outOfOrder;
  }

  /** Word-level spans before format checks and e-mail handling: [start, end, typeIndex, scoreSum, scoreCount]. */
  private wordSpans(): Array<[number, number, number, number, number]> {
    const { text, T, acc, cnt, bmass, slotPos } = this;
    const nTypes = this.scheme.types.length;
    const v = new Float64Array(T);
    const spans: Array<[number, number, number, number, number]> = [];
    let slotCursor = 0;
    for (const m of text.matchAll(WORD_RE)) {
      let ws = m.index;
      let we = m.index + m[0].length;
      while (ws < we && WORD_LEAD_TRIM.includes(text[ws])) ws++;
      while (we > ws && WORD_TAIL_TRIM.includes(text[we - 1])) we--;
      if (we <= ws) continue;
      // Words are visited left to right, so the first slot >= ws only moves forward.
      while (slotCursor < slotPos.length && slotPos[slotCursor] < ws) slotCursor++;
      v.fill(0);
      let tot = 0;
      let first = -1;
      for (let si = slotCursor; si < slotPos.length && slotPos[si] < we; si++) {
        if (cnt[si] <= 0) continue;
        if (first < 0) first = si;
        const o = si * T;
        for (let c = 0; c < T; c++) v[c] += acc[o + c];
        tot += cnt[si];
      }
      if (first < 0) continue;
      let k = 0;
      for (let c = 1; c < T; c++) if (v[c] / tot > v[k] / tot) k = c;
      if (k === nTypes) continue;
      const startb = bmass[first] / Math.max(cnt[first], 1);
      const prev = spans[spans.length - 1];
      if (prev && prev[2] === k) {
        const gap = text.slice(prev[1], ws);
        if (stripChars(gap, MERGE_GAP_CHARS) === "" && !gap.includes("\n\n") && startb < 0.5) {
          prev[1] = we;
          prev[3] += v[k];
          prev[4] += tot;
          continue;
        }
      }
      spans.push([ws, we, k, v[k], tot]);
    }
    return spans;
  }

  /**
   * Final spans: word spans that pass format checks plus regex e-mails, sorted by (start, end).
   * `score` = mean probability of the winning type over the span's sub-tokens (1 for regex e-mails).
   */
  finalize(): Span[] {
    const { text } = this;
    if (!text.trim()) return [];
    const types = this.scheme.types;
    let spans: Array<{ start: number; end: number; label: string; score: number }> = [];
    for (const [s, e, k, sum, n] of this.wordSpans()) {
      const label = types[k];
      if (isPlausibleSpan(text, s, e, label)) spans.push({ start: s, end: e, label, score: n > 0 ? sum / n : 0 });
    }
    const emails = findEmails(text);
    if (emails.length) {
      spans = spans
        .filter((sp) => !emails.some(([a, b]) => sp.start < b && a < sp.end))
        .concat(emails.map(([a, b]) => ({ start: a, end: b, label: "EMAIL_ADDRESS", score: 1 })));
    }
    spans.sort((x, y) => x.start - y.start || x.end - y.end);
    return spans.map(({ start, end, label, score }) => {
      if (!KNOWN_LABELS.has(label)) throw new Error(`model label ${label} is not in PII_LABELS`);
      return { start, end, label: label as PiiLabel, text: text.slice(start, end), score };
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Convenience: whole-document decode with a pluggable model runner
// ---------------------------------------------------------------------------------------------------------------

export interface DecodeInput {
  text: string;
  /** Token ids of `text` WITHOUT special tokens (tokenizer.encode(text, { add_special_tokens: false })). */
  ids: ArrayLike<number>;
  /** Vocab strings of `ids` (id -> token piece). */
  tokens: ArrayLike<string>;
}

/**
 * Runs a packed batch and returns logits as a flat Float32Array [batch, seqLen, numLabels].
 * Implementations own tensor lifetimes (dispose GPU tensors before returning).
 */
export type BatchRunner = (batch: PackedBatch) => Promise<Float32Array>;

export interface DecodeOptions extends Partial<WindowOptions> {
  /** Windows per model call. */
  batchSize?: number;
  /** Pad every batch to this many positions (static shapes). 0 = pad to the longest window in the batch. */
  padTo?: number;
  special?: SpecialTokens;
}

/** Decodes one document end-to-end. Windows are run in plan order, `batchSize` at a time. */
export async function decodeDocument(
  doc: DecodeInput,
  scheme: LabelScheme,
  run: BatchRunner,
  opts: DecodeOptions = {},
): Promise<Span[]> {
  const window = opts.window ?? DEFAULT_WINDOW.window;
  const overlap = opts.overlap ?? DEFAULT_WINDOW.overlap;
  const batchSize = Math.max(1, opts.batchSize ?? 1);
  const offsets = tokenOffsets(doc.text, doc.tokens);
  const acc = new CharProbAccumulator(doc.text, offsets, scheme);
  const windows = planWindows(doc.ids.length, { window, overlap });
  const L = scheme.labels.length;
  for (let i = 0; i < windows.length; i += batchSize) {
    const group = windows.slice(i, i + batchSize);
    const packed = packBatch(
      group.map((w) => ({ ids: doc.ids, window: w })),
      opts.special,
      opts.padTo ?? 0,
    );
    const logits = await run(packed);
    group.forEach((w, b) => acc.accumulate(w, logits, b * packed.seqLen * L));
  }
  return acc.finalize();
}
