import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import type { Span } from "../../src/core/types";
import type { InferenceInfo } from "../../src/services/contracts";
import { decodeSpans, encodeSpans, InferenceCache, sha256Hex } from "../../src/workers/inference-cache";
import { planCandidates, satisfies } from "../../src/workers/inference-plan";

const text = "Jan Kowalski, PESEL 44051401359, mieszka w Warszawie.";
const spans: Span[] = [
  { start: 0, end: 12, label: "PERSON_NAME", text: "Jan Kowalski", score: 0.987654321 },
  { start: 20, end: 31, label: "PERSON_IDENTIFIER", text: "44051401359", score: 0.5 },
  { start: 43, end: 52, label: "LOCATION", text: "Warszawie" },
];

describe("span packing", () => {
  it("round-trips spans exactly (text re-sliced from the segment)", () => {
    const packed = encodeSpans(spans);
    expect(packed.byteLength).toBe(spans.length * 32);
    expect(decodeSpans(text, packed)).toEqual(spans);
  });

  it("rejects corrupt rows instead of returning wrong offsets", () => {
    expect(decodeSpans("short", encodeSpans(spans))).toBeNull();
    expect(decodeSpans(text, new Float64Array([0, 5, 999, 1]))).toBeNull();
    expect(decodeSpans(text, new Float64Array(3))).toBeNull();
  });
});

describe("sha256Hex", () => {
  it("matches the reference digest", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("InferenceCache", () => {
  it("stores and returns model spans per key; keys depend on version, variant and text", async () => {
    const c = new InferenceCache(`t-${Math.random()}`);
    const k = await c.key("m1", "fp16", text);
    expect(k).not.toBe(await c.key("m1", "q8", text));
    expect(k).not.toBe(await c.key("m2", "fp16", text));
    expect(k).not.toBe(await c.key("m1", "fp16", text + " "));
    expect(await c.getMany([k], [text])).toEqual([undefined]);
    await c.putMany([{ key: k, spans }]);
    expect(await c.getMany([k, "missing"], [text, "x"])).toEqual([spans, undefined]);
    expect((await c.stats()).entries).toBe(1);
    await c.clear();
    expect((await c.stats()).entries).toBe(0);
    c.close();
  });

  it("evicts the least recently used rows above the cap", async () => {
    const c = new InferenceCache(`t-${Math.random()}`, 10);
    const entries = Array.from({ length: 12 }, (_, i) => ({ key: `k${i}`, spans: [] as Span[] }));
    for (const e of entries) await c.putMany([e]); // distinct createdAt/usedAt order
    await c.getMany(["k0"], [""]); // touch the oldest
    await new Promise((r) => setTimeout(r, 20));
    await c.evict();
    const { entries: n } = await c.stats();
    expect(n).toBe(9);
    const left = await c.getMany(
      entries.map((e) => e.key),
      entries.map(() => ""),
    );
    expect(left[0]).toEqual([]); // recently used: kept
    c.close();
  });

  it("degrades to a no-op cache without IndexedDB", async () => {
    const saved = globalThis.indexedDB;
    // @ts-expect-error simulate a browser without IndexedDB
    delete globalThis.indexedDB;
    try {
      const c = new InferenceCache("none");
      expect(c.enabled).toBe(false);
      await c.putMany([{ key: "a", spans }]);
      expect(await c.getMany(["a"], [text])).toEqual([undefined]);
      expect(await c.stats()).toEqual({ entries: 0, approxBytes: 0 });
    } finally {
      globalThis.indexedDB = saved;
    }
  });
});

describe("planCandidates", () => {
  const gpu = { available: true, f16: true };
  const noF16 = { available: true, f16: false };
  const none = { available: false, f16: false, reason: "WebGPU adapter unavailable" };
  const list = (r: ReturnType<typeof planCandidates>) => r.list.map((c) => `${c.backend}:${c.variant}`);

  it("auto: WebGPU fp16 first, WASM q8 as the fallback and without shader-f16", () => {
    expect(list(planCandidates({}, gpu))).toEqual(["webgpu:fp16", "wasm:q8"]);
    const r16 = planCandidates({}, noF16);
    expect(list(r16)).toEqual(["wasm:q8"]);
    expect(r16.note).toBe("WebGPU adapter has no shader-f16 support (needed for fp16)");
    const r = planCandidates({}, none);
    expect(list(r)).toEqual(["wasm:q8"]);
    expect(r.note).toBe("WebGPU adapter unavailable");
  });

  it("explicit choices", () => {
    expect(list(planCandidates({ variant: "q4f16" }, gpu))).toEqual(["webgpu:q4f16", "wasm:q8"]);
    expect(planCandidates({ variant: "q4f16" }, noF16).note).toMatch(/shader-f16/);
    expect(list(planCandidates({ backend: "wasm" }, gpu))).toEqual(["wasm:q8"]);
    expect(list(planCandidates({ backend: "wasm", variant: "fp16" }, gpu))).toEqual(["wasm:q8"]);
    expect(list(planCandidates({ backend: "webgpu" }, gpu))).toEqual(["webgpu:fp16"]);
    expect(list(planCandidates({ variant: "q8" }, gpu))).toEqual(["wasm:q8"]);
    expect(list(planCandidates({ backend: "webgpu", variant: "q8" }, noF16))).toEqual(["webgpu:q8"]);
    expect(() => planCandidates({ backend: "webgpu" }, none)).toThrow("WebGPU adapter unavailable");
    expect(() => planCandidates({ backend: "webgpu" }, noF16)).toThrow(/shader-f16/);
  });

  it("satisfies: auto matches any loaded model, explicit options must match", () => {
    const info = { backend: "webgpu", variant: "fp16" } as InferenceInfo;
    expect(satisfies(info, {})).toBe(true);
    expect(satisfies(info, { backend: "auto", variant: "auto" })).toBe(true);
    expect(satisfies(info, { variant: "q4f16" })).toBe(false);
    expect(satisfies(info, { backend: "wasm" })).toBe(false);
  });
});
