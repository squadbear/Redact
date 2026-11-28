// src/services/inference.ts against an in-process fake worker (Comlink over a MessageChannel).
import * as Comlink from "comlink";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DetectSegment,
  DetectStats,
  InferenceApi,
  InferenceInfo,
  InferenceInitOptions,
  SegmentResult,
} from "../../src/services/contracts";

interface FakeControl {
  inits: InferenceInitOptions[];
  unloads: number;
  loaded: boolean;
  initDelayMs: number;
  failInit: string | null;
}
let ctl: FakeControl;
let workers: number;

const info = (o: InferenceInitOptions): InferenceInfo => ({
  backend: o.backend === "wasm" ? "wasm" : "webgpu",
  variant: o.backend === "wasm" ? "q8" : "fp16",
  threads: 8,
  batchSize: 8,
  labels: ["PERSON_NAME"],
  loadMs: 1,
});

function fakeApi(): InferenceApi {
  return {
    async init(opts, onProgress) {
      ctl.inits.push(opts);
      await onProgress?.({ phase: "download", loaded: 1, total: 2 });
      await new Promise((r) => setTimeout(r, ctl.initDelayMs));
      if (ctl.failInit) throw new Error(ctl.failInit);
      ctl.loaded = true;
      return info(opts);
    },
    async info() {
      return ctl.loaded ? info({}) : null;
    },
    async detect(
      _jobId: string,
      segments: DetectSegment[],
      _o,
      onSegment: (r: SegmentResult) => void,
    ): Promise<DetectStats> {
      if (!ctl.loaded) {
        const e = new Error("not loaded");
        e.name = "ModelNotLoaded";
        throw e;
      }
      for (const s of segments) await onSegment({ id: s.id, spans: [], cached: false, positions: 100, ms: 1 });
      const chars = segments.reduce((a, s) => a + s.text.length, 0);
      return {
        segments: segments.length,
        cachedSegments: 0,
        positions: 100 * segments.length,
        ms: 100,
        positionsPerSecond: 1000,
        modelMs: 1000,
        chars,
      };
    },
    async cancel() {
      /* noop */
    },
    async unload() {
      ctl.unloads++;
      ctl.loaded = false;
    },
    async cacheStats() {
      return { entries: 7, approxBytes: 70 };
    },
    async clearCache() {
      /* noop */
    },
  };
}

class FakeWorker {
  private port: MessagePort;
  constructor(_url: URL, _opts?: WorkerOptions) {
    workers++;
    const ch = new MessageChannel();
    Comlink.expose(fakeApi(), ch.port2);
    this.port = ch.port1;
    this.port.start();
  }
  postMessage(m: unknown, t?: Transferable[]) {
    this.port.postMessage(m, t ?? []);
  }
  addEventListener(type: string, l: EventListener) {
    if (type === "message") this.port.addEventListener("message", l);
  }
  removeEventListener(type: string, l: EventListener) {
    if (type === "message") this.port.removeEventListener("message", l);
  }
  terminate() {
    this.port.close();
  }
}

async function load() {
  vi.resetModules();
  return import("../../src/services/inference");
}

beforeEach(() => {
  ctl = { inits: [], unloads: 0, loaded: false, initDelayMs: 20, failInit: null };
  workers = 0;
  vi.stubGlobal("Worker", FakeWorker);
});
afterEach(() => vi.unstubAllGlobals());

describe("services/inference", () => {
  it("creates the worker lazily and loads the model once for concurrent callers", async () => {
    const m = await load();
    expect(workers).toBe(0);
    expect(m.getModelState().status).toBe("idle");
    const [a, b] = await Promise.all([m.ensureModel(), m.ensureModel()]);
    expect(a).toEqual(b);
    expect(workers).toBe(1);
    expect(ctl.inits).toHaveLength(1);
    expect(m.getModelState()).toMatchObject({ status: "ready", info: { backend: "webgpu" } });
    await m.ensureModel({ backend: "auto" });
    expect(ctl.inits).toHaveLength(1);
    // different explicit options reload
    await m.ensureModel({ backend: "wasm" });
    expect(ctl.inits).toHaveLength(2);
    expect(m.getModelState().info?.backend).toBe("wasm");
    m.terminateInference();
  });

  it("reports load errors in the model state", async () => {
    const m = await load();
    ctl.failInit = "Could not load the PII model";
    await expect(m.ensureModel()).rejects.toThrow("Could not load");
    expect(m.getModelState()).toMatchObject({ status: "error", error: "Could not load the PII model" });
    ctl.failInit = null;
    await m.ensureModel();
    expect(m.getModelState().status).toBe("ready");
    m.terminateInference();
  });

  it("routes init / unload made through getInference() into the model state", async () => {
    const m = await load();
    const api = m.getInference();
    await api.init(
      {},
      Comlink.proxy(() => undefined),
    );
    expect(m.getModelState().status).toBe("ready");
    expect(await api.cacheStats()).toEqual({ entries: 7, approxBytes: 70 });
    await api.unload();
    expect(m.getModelState().status).toBe("unloaded");
    expect(ctl.unloads).toBe(1);
    m.terminateInference();
  });

  it("detect reloads an unloaded model once and records throughput", async () => {
    const m = await load();
    expect(m.getThroughput().measured).toBe(false);
    await m.ensureModel();
    await m.getInference().unload();
    const got: string[] = [];
    const segs = [
      { id: "a", text: "x".repeat(3000) },
      { id: "b", text: "y".repeat(3000) },
    ];
    const stats = await m.getInference().detect(
      "j1",
      segs,
      {},
      Comlink.proxy((r: SegmentResult) => {
        got.push(r.id);
      }),
    );
    expect(stats.segments).toBe(2);
    expect(got).toEqual(["a", "b"]);
    expect(ctl.inits).toHaveLength(2);
    const t = m.getThroughput();
    expect(t.measured).toBe(true);
    expect(t.charsPerSecond).toBeCloseTo(6000, 0);
    expect(m.estimateSeconds(12000)).toBeCloseTo(2, 5);
    m.terminateInference();
  });

  it("unloads after the idle timeout and not while detecting", async () => {
    const m = await load();
    await m.ensureModel({ idleUnloadMs: 60 });
    await new Promise((r) => setTimeout(r, 30));
    await m.getInference().detect(
      "j",
      [{ id: "a", text: "t" }],
      {},
      Comlink.proxy(() => undefined),
    ); // resets the timer
    await new Promise((r) => setTimeout(r, 40));
    expect(ctl.unloads).toBe(0);
    await new Promise((r) => setTimeout(r, 60));
    expect(ctl.unloads).toBe(1);
    expect(m.getModelState().status).toBe("unloaded");
    m.setIdleUnload(0);
    await m.ensureModel();
    await new Promise((r) => setTimeout(r, 100));
    expect(ctl.unloads).toBe(1);
    m.terminateInference();
  });
});

describe("services/inference model defaults (user preferences)", () => {
  it("uses the defaults when the queue calls ensureModel() without options", async () => {
    const m = await load();
    m.setModelDefaults({ backend: "wasm", batchSize: 2, idleUnloadMs: 60_000 });
    const i = await m.ensureModel();
    expect(i.backend).toBe("wasm");
    // idleUnloadMs is a client-side setting and never reaches the worker.
    expect(ctl.inits).toEqual([{ backend: "wasm", batchSize: 2 }]);
  });

  it("lets explicit options win field by field", async () => {
    const m = await load();
    m.setModelDefaults({ backend: "wasm", batchSize: 2 });
    await m.ensureModel({ backend: "webgpu", batchSize: undefined });
    expect(ctl.inits).toEqual([{ backend: "webgpu", batchSize: 2 }]);
  });

  it("reloads on the next ensureModel() after the preferred backend changed", async () => {
    const m = await load();
    await m.ensureModel();
    expect(m.getModelState().info?.backend).toBe("webgpu");
    m.setModelDefaults({ backend: "wasm" });
    await m.ensureModel();
    expect(m.getModelState().info?.backend).toBe("wasm");
    expect(ctl.inits).toHaveLength(2);
    // Already satisfied: no third load.
    await m.ensureModel();
    expect(ctl.inits).toHaveLength(2);
  });
});
