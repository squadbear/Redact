// Cross-segment window scheduler: decodes many segments (pages / paragraph chunks) with one model, batching windows
// ACROSS segments so short pages still fill a batch, and finishing each segment as soon as its last window is done.
//
// Memory: segments are tokenized lazily, only when the window pool runs low, so only a few batches' worth of segments
// hold token ids and a probability accumulator at any time (a 500-page document never sits in memory decoded).
// Speed: the next batch is tokenized and packed while the current one runs on the GPU.
//
// Pure TS (no transformers.js): the model is injected as a BatchRunner, the tokenizer as a function. This keeps the
// scheduling logic unit-testable with recorded logits (tests/unit/scheduler.test.ts).

import type { Span } from "../types";
import {
  type BatchRunner,
  CharProbAccumulator,
  DEFAULT_WINDOW,
  type LabelScheme,
  MODEL_SPECIAL_TOKENS,
  type PackedBatch,
  packBatch,
  planWindows,
  type SpecialTokens,
  type TokenWindow,
  tokenOffsets,
  type WindowOptions,
  windowSeqLen,
} from "./decoder";

export interface ScheduleSegment {
  id: string;
  text: string;
}

/** Token ids WITHOUT special tokens and their vocab strings (see decoder.ts DecodeInput). */
export interface TokenizedText {
  ids: ArrayLike<number>;
  tokens: ArrayLike<string>;
}

export interface ScheduleOptions {
  /** Windows per model call. */
  batchSize: number;
  window?: WindowOptions;
  special?: SpecialTokens;
  /**
   * Round each batch's sequence length up to a multiple of this (fewer distinct input shapes, e.g. for WebGPU kernel
   * reuse). 0 = pad to the longest window in the batch.
   */
  padMultiple?: number;
  /**
   * Called (and awaited) before every model call; throw / reject from it to stop (cancellation). A worker should
   * yield to its event loop here so that a cancel message can arrive at all (WASM inference never yields by itself).
   */
  checkpoint?: () => void | Promise<void>;
  /**
   * Batch windows of similar length together (from a lookahead of 3 batches) instead of strictly in order.
   * Default true; has no effect with batchSize 1.
   */
  groupBySize?: boolean;
}

export interface ScheduledSegment {
  id: string;
  /** Raw model spans (decoder output). */
  spans: Span[];
  /** Real model positions of this segment's windows (incl. <bos>/<eos>, excl. padding). */
  positions: number;
  /** Wall time from tokenization to finalization. */
  ms: number;
}

export interface ScheduleHooks {
  onSegment(r: ScheduledSegment): void | Promise<void>;
  /** Tokenization or decoding of one segment failed; the other segments continue. */
  onSegmentError(id: string, error: unknown): void | Promise<void>;
}

export interface ScheduleStats {
  windows: number;
  batches: number;
  /** Real positions (sum of window lengths). */
  positions: number;
  /** Positions including padding (batch x seqLen per call). */
  paddedPositions: number;
  /** Time spent waiting for the model. */
  modelMs: number;
  ms: number;
}

interface Active {
  id: string;
  acc: CharProbAccumulator;
  ids: ArrayLike<number>;
  windows: TokenWindow[];
  /** Windows not yet returned by the model. */
  remaining: number;
  /** Next window index to accumulate (plan order). */
  nextWin: number;
  /** Logits of windows that came back before their predecessors. */
  parked: Map<number, Float32Array>;
  positions: number;
  t0: number;
}

interface Item {
  seg: Active;
  w: TokenWindow;
}

const now = (): number => performance.now();

/**
 * Decodes `segments` in order. Calls `hooks.onSegment` once per segment (blank segments immediately, with no
 * model call). Rejects if the model runner fails or `checkpoint` throws; segments finished before that were
 * already delivered.
 */
export async function decodeSegments(
  segments: ReadonlyArray<ScheduleSegment>,
  scheme: LabelScheme,
  tokenize: (text: string) => TokenizedText,
  run: BatchRunner,
  opts: ScheduleOptions,
  hooks: ScheduleHooks,
): Promise<ScheduleStats> {
  const t0 = now();
  const win = opts.window ?? DEFAULT_WINDOW;
  const special = opts.special ?? MODEL_SPECIAL_TOKENS;
  const batchSize = Math.max(1, Math.floor(opts.batchSize));
  const padMultiple = Math.max(0, Math.floor(opts.padMultiple ?? 0));
  const L = scheme.labels.length;
  const stats: ScheduleStats = { windows: 0, batches: 0, positions: 0, paddedPositions: 0, modelMs: 0, ms: 0 };
  const group = (opts.groupBySize ?? true) && batchSize > 1;
  const lookahead = group ? batchSize * 3 : batchSize;
  let pool: Item[] = [];
  let next = 0;

  /** Tokenizes segments until the pool holds `lookahead` windows (or input runs out). */
  const fill = async (): Promise<void> => {
    while (pool.length < lookahead && next < segments.length) {
      const s = segments[next++];
      const ts = now();
      if (!s.text.trim()) {
        await hooks.onSegment({ id: s.id, spans: [], positions: 0, ms: 0 });
        continue;
      }
      let seg: Active;
      try {
        const { ids, tokens } = tokenize(s.text);
        if (ids.length !== tokens.length)
          throw new Error(`tokenizer returned ${ids.length} ids but ${tokens.length} tokens`);
        const acc = new CharProbAccumulator(s.text, tokenOffsets(s.text, tokens), scheme);
        const windows = planWindows(ids.length, win);
        seg = {
          id: s.id,
          acc,
          ids,
          windows,
          remaining: windows.length,
          nextWin: 0,
          parked: new Map(),
          positions: 0,
          t0: ts,
        };
      } catch (e) {
        await hooks.onSegmentError(s.id, e);
        continue;
      }
      for (const w of seg.windows) pool.push({ seg, w });
    }
  };

  /**
   * Next batch. Always contains the oldest pending window (bounded latency); with grouping, the rest are the pooled
   * windows closest in length to it, so full 512-position windows run together and page tails run together
   * (less padding: ~82% -> ~95% useful positions on Polish pages).
   */
  const take = (): { items: Item[]; packed: PackedBatch } | null => {
    if (!pool.length) return null;
    let items: Item[];
    if (!group || pool.length <= batchSize) {
      items = pool.splice(0, batchSize);
    } else {
      const anchor = windowSeqLen(pool[0].w);
      const dist = (i: number): number => Math.abs(windowSeqLen(pool[i].w) - anchor);
      const rest = pool
        .map((_, i) => i)
        .slice(1)
        .sort((a, b) => dist(a) - dist(b) || a - b)
        .slice(0, batchSize - 1);
      const chosen = new Set([0, ...rest]);
      items = [...chosen].sort((a, b) => a - b).map((i) => pool[i]);
      pool = pool.filter((_, i) => !chosen.has(i));
    }
    let padTo = 0;
    if (padMultiple > 0) {
      const longest = Math.max(...items.map((it) => windowSeqLen(it.w)));
      padTo = Math.max(longest, Math.min(win.window, Math.ceil(longest / padMultiple) * padMultiple));
    }
    return {
      items,
      packed: packBatch(
        items.map((it) => ({ ids: it.seg.ids, window: it.w })),
        special,
        padTo,
      ),
    };
  };

  /**
   * Accumulates in plan order (bit-identical to the reference decoder): a window that arrives early is parked
   * (a copy of its rows) until its predecessors are in.
   */
  const accumulate = (seg: Active, w: TokenWindow, logits: Float32Array, base: number): void => {
    if (w.index !== seg.nextWin) {
      seg.parked.set(w.index, logits.slice(base, base + windowSeqLen(w) * L));
      return;
    }
    seg.acc.accumulate(w, logits, base);
    seg.nextWin++;
    for (let p = seg.parked.get(seg.nextWin); p; p = seg.parked.get(seg.nextWin)) {
      seg.parked.delete(seg.nextWin);
      seg.acc.accumulate(seg.windows[seg.nextWin], p, 0);
      seg.nextWin++;
    }
  };

  const finish = async (seg: Active): Promise<void> => {
    let spans: Span[];
    try {
      spans = seg.acc.finalize();
    } catch (e) {
      await hooks.onSegmentError(seg.id, e);
      return;
    }
    await hooks.onSegment({ id: seg.id, spans, positions: seg.positions, ms: now() - seg.t0 });
  };

  await fill();
  let cur = take();
  while (cur) {
    await opts.checkpoint?.();
    const { items, packed } = cur;
    const tm = now();
    const pending = run(packed);
    pending.catch(() => undefined); // handled below; avoids an unhandled rejection while we tokenize ahead
    await fill();
    const following = take();
    const logits = await pending;
    stats.modelMs += now() - tm;
    const expected = packed.batch * packed.seqLen * L;
    if (logits.length !== expected)
      throw new Error(
        `model returned ${logits.length} logits, expected ${expected} (${packed.batch}x${packed.seqLen}x${L})`,
      );
    stats.batches++;
    stats.paddedPositions += packed.batch * packed.seqLen;
    for (let b = 0; b < items.length; b++) {
      const { seg, w } = items[b];
      accumulate(seg, w, logits, b * packed.seqLen * L);
      const len = windowSeqLen(w);
      seg.positions += len;
      stats.positions += len;
      stats.windows++;
      if (--seg.remaining === 0) await finish(seg);
    }
    cur = following;
  }
  stats.ms = now() - t0;
  return stats;
}
