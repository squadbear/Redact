import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { labelScheme, type PackedBatch, planWindows } from "../../src/core/detect/decoder";
import { decodeSegments, type ScheduledSegment, type TokenizedText } from "../../src/core/detect/scheduler";

// Recorded pii.js run (WASM q8): token ids, vocab pieces and the raw logits of every window (see decoder.test.ts).
interface GoldenDoc {
  id: string;
  text: string;
  tokenIds: number[];
  tokens: string[];
  spans: Array<[number, number, string]>;
  windows: Array<{ dims: number[]; logitsF32Base64: string }>;
}
interface Golden {
  id2label: Record<string, string>;
  special: { bos: number; eos: number; pad: number };
  docs: GoldenDoc[];
}

const golden: Golden = JSON.parse(readFileSync(resolve(import.meta.dirname, "fixtures/decoder-golden.json"), "utf8"));
const scheme = labelScheme(golden.id2label);
const L = scheme.labels.length;

function f32(b64: string): Float32Array {
  const buf = Buffer.from(b64, "base64");
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

/** Window content ids -> recorded logits. */
const logitsByIds = new Map<string, Float32Array>();
for (const d of golden.docs) {
  planWindows(d.tokenIds.length).forEach((w, i) =>
    logitsByIds.set(d.tokenIds.slice(w.start, w.end).join(","), f32(d.windows[i].logitsF32Base64)),
  );
}
const byText = new Map(golden.docs.map((d) => [d.text, d] as const));
const tokenize = (text: string): TokenizedText => {
  const d = byText.get(text);
  if (!d) throw new Error("unknown text");
  return { ids: d.tokenIds, tokens: d.tokens };
};

/** Fake model: looks every row up by its content ids and writes the recorded logits (padding rows stay 0). */
function fakeRunner(log?: PackedBatch[]) {
  return async (p: PackedBatch): Promise<Float32Array> => {
    log?.push(p);
    const out = new Float32Array(p.batch * p.seqLen * L);
    for (let b = 0; b < p.batch; b++) {
      let len = 0;
      for (let j = 0; j < p.seqLen; j++) if (p.attentionMask[b * p.seqLen + j] === 1n) len++;
      const ids = Array.from(p.inputIds.subarray(b * p.seqLen + 1, b * p.seqLen + len - 1), Number);
      const rec = logitsByIds.get(ids.join(","));
      if (!rec) throw new Error(`no recorded logits for row ${b}`);
      out.set(rec, b * p.seqLen * L);
    }
    await Promise.resolve();
    return out;
  };
}

const segments = golden.docs.map((d) => ({ id: d.id, text: d.text }));
const expected = new Map(golden.docs.map((d) => [d.id, d.spans] as const));

async function runAll(batchSize: number, padMultiple = 0, segs = segments, groupBySize = true) {
  const got = new Map<string, ScheduledSegment>();
  const batches: PackedBatch[] = [];
  const stats = await decodeSegments(
    segs,
    scheme,
    tokenize,
    fakeRunner(batches),
    { batchSize, padMultiple, special: golden.special, groupBySize },
    {
      onSegment: (r) => {
        expect(got.has(r.id)).toBe(false);
        got.set(r.id, r);
      },
      onSegmentError: (id, e) => {
        throw new Error(`${id}: ${String(e)}`);
      },
    },
  );
  return { got, batches, stats };
}

describe("decodeSegments", () => {
  for (const [batch, pad, grouped] of [
    [1, 0, true],
    [3, 0, true],
    [3, 0, false],
    [8, 0, true],
    [8, 0, false],
    [8, 64, true],
    [16, 512, true],
  ] as const) {
    it(`reproduces pii.js spans exactly with cross-segment batches of ${batch} (pad multiple ${pad}, grouped ${grouped})`, async () => {
      const { got, batches, stats } = await runAll(batch, pad, segments, grouped);
      expect(got.size).toBe(golden.docs.length);
      for (const [id, spans] of expected)
        expect(
          got.get(id)!.spans.map((s) => [s.start, s.end, s.label]),
          id,
        ).toEqual(spans);
      const windows = golden.docs.reduce((a, d) => a + d.windows.length, 0);
      expect(stats.windows).toBe(windows);
      expect(stats.batches).toBe(Math.ceil(windows / batch));
      expect(batches.every((b) => b.batch <= batch)).toBe(true);
      if (pad) expect(batches.every((b) => b.seqLen % pad === 0 || b.seqLen === 512)).toBe(true);
      const real = golden.docs.reduce((a, d) => a + d.windows.reduce((x, w) => x + w.dims[1], 0), 0);
      expect(stats.positions).toBe(real);
      expect(stats.paddedPositions).toBeGreaterThanOrEqual(real);
      for (const d of golden.docs) expect(got.get(d.id)!.positions).toBe(d.windows.reduce((x, w) => x + w.dims[1], 0));
    });
  }

  it("grouping by window length reduces padding and keeps spans exact when windows arrive out of order", async () => {
    // interleave the 5-window document with short ones so its tail is grouped with them before its full windows
    const multi = golden.docs.find((d) => d.windows.length > 1)!;
    const mixed = Array.from({ length: 24 }, (_, i) =>
      i % 4 === 0 ? { id: `m${i}`, text: multi.text } : { id: `s${i}`, text: golden.docs[i % 7].text },
    );
    const plain = await runAll(4, 0, mixed, false);
    const grouped = await runAll(4, 0, mixed, true);
    expect(grouped.stats.paddedPositions).toBeLessThan(plain.stats.paddedPositions);
    expect(grouped.stats.positions).toBe(plain.stats.positions);
    for (const seg of mixed) {
      const want = byText.get(seg.text)!.spans;
      expect(
        grouped.got.get(seg.id)!.spans.map((x) => [x.start, x.end, x.label]),
        seg.id,
      ).toEqual(want);
    }
  });

  it("batches windows of different segments together", async () => {
    const { batches } = await runAll(8);
    // 12 windows in total, 8 docs: the first batch mixes several documents
    const firstRowsDistinct = new Set<string>();
    const b = batches[0];
    for (let r = 0; r < b.batch; r++) firstRowsDistinct.add(String(b.inputIds[r * b.seqLen + 1]));
    expect(firstRowsDistinct.size).toBeGreaterThan(1);
  });

  it("delivers blank segments without a model call and keeps going after a tokenizer failure", async () => {
    const segs = [{ id: "blank", text: "  \n " }, { id: "bad", text: "not in fixture" }, ...segments.slice(0, 2)];
    const got: string[] = [];
    const errors: string[] = [];
    await decodeSegments(
      segs,
      scheme,
      tokenize,
      fakeRunner(),
      { batchSize: 4, special: golden.special },
      {
        onSegment: (r) => {
          got.push(r.id);
          if (r.id === "blank") expect(r).toMatchObject({ spans: [], positions: 0 });
        },
        onSegmentError: (id) => {
          errors.push(id);
        },
      },
    );
    expect(got.sort()).toEqual(["blank", segments[0].id, segments[1].id].sort());
    expect(errors).toEqual(["bad"]);
  });

  it("tokenizes lazily: only about one batch of segments is in flight", async () => {
    let tokenized = 0;
    let maxAhead = 0;
    let done = 0;
    const many = Array.from({ length: 40 }, (_, i) => ({ id: `s${i}`, text: golden.docs[i % 7].text })); // single-window docs
    await decodeSegments(
      many,
      scheme,
      (t) => {
        tokenized++;
        maxAhead = Math.max(maxAhead, tokenized - done);
        return tokenize(t);
      },
      fakeRunner(),
      { batchSize: 4, special: golden.special },
      {
        onSegment: () => {
          done++;
        },
        onSegmentError: () => undefined,
      },
    );
    expect(done).toBe(40);
    // a lookahead of 3 batches plus the batch being decoded
    expect(maxAhead).toBeLessThanOrEqual(16);
  });

  it("stops at the checkpoint (cancellation) and rejects; finished segments were delivered", async () => {
    let calls = 0;
    const got: string[] = [];
    const p = decodeSegments(
      segments,
      scheme,
      tokenize,
      fakeRunner(),
      {
        batchSize: 2,
        special: golden.special,
        checkpoint: () => {
          if (++calls > 2) {
            const e = new Error("cancelled");
            e.name = "AbortError";
            throw e;
          }
        },
      },
      {
        onSegment: (r) => {
          got.push(r.id);
        },
        onSegmentError: () => undefined,
      },
    );
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(got.length).toBeGreaterThan(0);
    expect(got.length).toBeLessThan(segments.length);
  });

  it("rejects when the model fails or returns a wrongly shaped output", async () => {
    await expect(
      decodeSegments(
        segments,
        scheme,
        tokenize,
        async () => {
          throw new Error("device lost");
        },
        { batchSize: 2 },
        {
          onSegment: () => undefined,
          onSegmentError: () => undefined,
        },
      ),
    ).rejects.toThrow("device lost");
    await expect(
      decodeSegments(
        segments,
        scheme,
        tokenize,
        async () => new Float32Array(3),
        { batchSize: 2 },
        {
          onSegment: () => undefined,
          onSegmentError: () => undefined,
        },
      ),
    ).rejects.toThrow(/expected/);
  });
});
