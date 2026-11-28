import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CharProbAccumulator,
  decodeDocument,
  findEmails,
  isPlausibleSpan,
  labelScheme,
  type PackedBatch,
  packBatch,
  planWindows,
  tokenOffsets,
  windowSeqLen,
} from "../../src/core/detect/decoder";

// Fixture produced by `node bench/infer/run.mjs --phase=fixture`: the verbatim HF-space decoder (pii.js) run in
// Chromium on WASM q8 with every model call's raw logits captured, plus pii.js tokenOffsets for tricky strings.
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
  offsets: Array<{ text: string; tokenIds: number[]; tokens: string[]; offsets: Array<[number, number]> }>;
}

const golden: Golden = JSON.parse(readFileSync(resolve(import.meta.dirname, "fixtures/decoder-golden.json"), "utf8"));
const scheme = labelScheme(golden.id2label);
const L = scheme.labels.length;

function f32(b64: string): Float32Array {
  const buf = Buffer.from(b64, "base64");
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}
const pairs = (o: Int32Array): Array<[number, number]> => {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < o.length; i += 2) out.push([o[i], o[i + 1]]);
  return out;
};

describe("tokenOffsets", () => {
  it("matches pii.js on tricky strings tokenized by the real tokenizer", () => {
    expect(golden.offsets.length).toBeGreaterThanOrEqual(8);
    for (const o of golden.offsets) expect(pairs(tokenOffsets(o.text, o.tokens)), o.text).toEqual(o.offsets);
  });

  it("covers diacritics, emoji, byte fallback, multiple spaces and newlines", () => {
    // diacritics: plain code units
    expect(pairs(tokenOffsets("Zażółć gęślą", ["▁Za", "żół", "ć", "▁gę", "ślą"]))).toEqual([
      [0, 2],
      [2, 5],
      [5, 6],
      [6, 9],
      [9, 12],
    ]);
    // emoji as a surrogate pair inside a token
    expect(pairs(tokenOffsets("a 😀 b", ["▁a", "▁😀", "▁b"]))).toEqual([
      [0, 1],
      [1, 4],
      [4, 6],
    ]);
    // byte fallback: all 4 bytes of 😀 map to its 2 code units; following token continues after it
    expect(pairs(tokenOffsets("😀x", ["▁", "<0xF0>", "<0x9F>", "<0x98>", "<0x80>", "x"]))).toEqual([
      [0, 1],
      [0, 2],
      [0, 2],
      [0, 2],
      [0, 2],
      [2, 3],
    ]);
    // 2-byte char via byte fallback (ǅ = U+01C5 = C7 85)
    expect(pairs(tokenOffsets("ǅ!", ["<0xC7>", "<0x85>", "!"]))).toEqual([
      [0, 1],
      [0, 1],
      [1, 2],
    ]);
    // multiple spaces: "▁▁▁" consumes 3 spaces
    expect(pairs(tokenOffsets("a   b", ["▁a", "▁▁▁", "b"]))).toEqual([
      [0, 1],
      [1, 4],
      [4, 5],
    ]);
    // newlines are literal tokens; a leading ▁ without a space in the text consumes nothing
    expect(pairs(tokenOffsets("x\n\ny", ["▁x", "\n\n", "▁y"]))).toEqual([
      [0, 1],
      [1, 3],
      [3, 4],
    ]);
  });

  it("handles tokens that do not match the text", () => {
    // unknown/empty token: 1-char span at the cursor, cursor does not move
    expect(pairs(tokenOffsets("ab", ["", "▁ab"]))).toEqual([
      [0, 1],
      [0, 2],
    ]);
    // token found later (normalization gap): jumps to the match
    expect(pairs(tokenOffsets("a b", ["▁a", "b"]))).toEqual([
      [0, 1],
      [1, 3],
    ]);
    // token past the end: empty span at end of text
    expect(pairs(tokenOffsets("a", ["▁a", "zz"]))).toEqual([
      [0, 1],
      [1, 1],
    ]);
  });
});

describe("planWindows / packBatch", () => {
  it("reproduces the 512/128 reference plan", () => {
    expect(planWindows(0)).toEqual([{ index: 0, start: 0, end: 0 }]);
    expect(planWindows(510)).toEqual([{ index: 0, start: 0, end: 510 }]);
    expect(planWindows(511).map((w) => [w.start, w.end])).toEqual([
      [0, 510],
      [382, 511],
    ]);
    expect(planWindows(1715).map((w) => [w.start, w.end])).toEqual([
      [0, 510],
      [382, 892],
      [764, 1274],
      [1146, 1656],
      [1528, 1715],
    ]);
    expect(planWindows(3000, { window: 2048, overlap: 128 }).map((w) => [w.start, w.end])).toEqual([
      [0, 2046],
      [1918, 3000],
    ]);
    expect(() => planWindows(10, { window: 100, overlap: 98 })).toThrow();
  });

  it("packs right-padded int64 batches with masks", () => {
    const ids = Array.from({ length: 20 }, (_, i) => 100 + i);
    const w = planWindows(20, { window: 12, overlap: 2 }); // body 10, step 8 -> [0,10) [8,18) [16,20)
    expect(w.map((x) => [x.start, x.end])).toEqual([
      [0, 10],
      [8, 18],
      [16, 20],
    ]);
    const p = packBatch(
      w.map((window) => ({ ids, window })),
      { bos: 2, eos: 1, pad: 0 },
    );
    expect(p.batch).toBe(3);
    expect(p.seqLen).toBe(12);
    const row = (b: number) => Array.from(p.inputIds.subarray(b * 12, b * 12 + 12), Number);
    const mrow = (b: number) => Array.from(p.attentionMask.subarray(b * 12, b * 12 + 12), Number);
    expect(row(0)).toEqual([2, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 1]);
    expect(row(2)).toEqual([2, 116, 117, 118, 119, 1, 0, 0, 0, 0, 0, 0]);
    expect(mrow(2)).toEqual([1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0]);
    expect(packBatch([{ ids, window: w[2] }], undefined, 16).seqLen).toBe(16);
    expect(() => packBatch([{ ids, window: w[0] }], undefined, 8)).toThrow();
    expect(windowSeqLen(w[2])).toBe(6);
  });
});

describe("golden: decoder.ts reproduces pii.js spans exactly", () => {
  it("has multi-window coverage", () => {
    expect(golden.docs.length).toBeGreaterThanOrEqual(8);
    expect(golden.docs.some((d) => d.windows.length > 1)).toBe(true);
  });

  for (const doc of golden.docs) {
    it(`${doc.id} (${doc.tokenIds.length} tokens, ${doc.windows.length} windows)`, () => {
      const offsets = tokenOffsets(doc.text, doc.tokens);
      const plan = planWindows(doc.tokenIds.length);
      expect(plan.length).toBe(doc.windows.length);
      plan.forEach((w, i) => expect(doc.windows[i].dims).toEqual([1, windowSeqLen(w), L]));
      const acc = new CharProbAccumulator(doc.text, offsets, scheme);
      plan.forEach((w, i) => acc.accumulate(w, f32(doc.windows[i].logitsF32Base64), 0));
      const spans = acc.finalize();
      expect(spans.map((s) => [s.start, s.end, s.label])).toEqual(doc.spans);
      for (const s of spans) {
        expect(s.text).toBe(doc.text.slice(s.start, s.end));
        expect(s.score).toBeGreaterThan(0);
        expect(s.score).toBeLessThanOrEqual(1 + 1e-9);
      }
      expect(acc.exactOrder).toBe(true);
    });
  }

  it("is identical when windows are batched across documents and padded to a static shape", async () => {
    for (const doc of golden.docs) {
      const logitsByStart = new Map(
        planWindows(doc.tokenIds.length).map((w, i) => [w.start, f32(doc.windows[i].logitsF32Base64)]),
      );
      // Fake model: place each window's captured logits into its (padded) batch row.
      const run = async (p: PackedBatch): Promise<Float32Array> => {
        const out = new Float32Array(p.batch * p.seqLen * L).fill(Number.NaN);
        for (let b = 0; b < p.batch; b++) {
          // identify the window by its first content id run: match on start via ids
          const rowIds = Array.from(p.inputIds.subarray(b * p.seqLen + 1, b * p.seqLen + 6), Number);
          const start = [...logitsByStart.keys()].find((st) =>
            rowIds.every((v, k) => doc.tokenIds[st + k] === v || doc.tokenIds[st + k] === undefined),
          );
          const lg = logitsByStart.get(start!)!;
          out.set(lg, b * p.seqLen * L);
        }
        return out;
      };
      const spans = await decodeDocument({ text: doc.text, ids: doc.tokenIds, tokens: doc.tokens }, scheme, run, {
        batchSize: 3,
        padTo: 512,
        special: golden.special,
      });
      expect(
        spans.map((s) => [s.start, s.end, s.label]),
        doc.id,
      ).toEqual(doc.spans);
    }
  });

  it("flags out-of-order accumulation", () => {
    const doc = golden.docs.find((d) => d.windows.length > 1)!;
    const plan = planWindows(doc.tokenIds.length);
    const acc = new CharProbAccumulator(doc.text, tokenOffsets(doc.text, doc.tokens), scheme);
    [...plan].reverse().forEach((w) => acc.accumulate(w, f32(doc.windows[w.index].logitsF32Base64), 0));
    expect(acc.exactOrder).toBe(false);
    // Reversed float64 sums may differ in the last ulp but spans are expected to be stable on this text.
    expect(acc.finalize().map((s) => [s.start, s.end, s.label])).toEqual(doc.spans);
  });
});

describe("format checks and e-mails", () => {
  it("applies the pii_detector.py format rules", () => {
    expect(isPlausibleSpan("tel. 600 1", 5, 10, "PHONE_NUMBER")).toBe(false);
    expect(isPlausibleSpan("tel. 600 12", 5, 11, "PHONE_NUMBER")).toBe(true);
    expect(isPlausibleSpan("tel. 600 123 456", 5, 16, "PHONE_NUMBER")).toBe(true);
    expect(isPlausibleSpan("ID A1", 3, 5, "DOCUMENT_IDENTIFIER")).toBe(false);
    expect(isPlausibleSpan("ID AB12", 3, 7, "DOCUMENT_IDENTIFIER")).toBe(true);
    expect(isPlausibleSpan("see Kowalski", 4, 12, "IDENTIFYING_LINK")).toBe(false);
    expect(isPlausibleSpan("see linkedin.com/in/jk", 4, 22, "IDENTIFYING_LINK")).toBe(true);
    expect(isPlausibleSpan("Jan", 0, 3, "PERSON_NAME")).toBe(true);
  });

  it("finds Unicode e-mails with Python-compatible boundaries", () => {
    const t = "Pisz: jan.kowalski@example.pl, zażółć@gęś.pl lub a@b.c i x.y@sub-domain.co.uk.";
    expect(findEmails(t).map(([a, b]) => t.slice(a, b))).toEqual([
      "jan.kowalski@example.pl",
      "zażółć@gęś.pl",
      "x.y@sub-domain.co.uk",
    ]);
  });
});
