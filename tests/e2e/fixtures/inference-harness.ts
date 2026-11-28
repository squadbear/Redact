// Browser-side harness for tests/e2e/inference.spec.ts and inference benchmarks: drives the real worker through the
// real services client (src/services/inference.ts). Served by the Vite dev server at /tests/e2e/fixtures/inference.html.
import * as Comlink from "comlink";
import type {
  DetectOptions,
  DetectSegment,
  DetectStats,
  InferenceInfo,
  InferenceInitOptions,
  InferenceLoadProgress,
  SegmentResult,
} from "../../../src/services/contracts";
import { ensureModel, getInference, getModelState, getThroughput, unloadModel } from "../../../src/services/inference";
import type { InferenceDebugApi } from "../../../src/workers/inference.worker";

export interface DetectRun {
  stats: DetectStats;
  results: SegmentResult[];
  wallMs: number;
  firstResultMs: number;
}

const harness = {
  ready: true,
  crossOriginIsolated: self.crossOriginIsolated,
  async gpu(): Promise<{ available: boolean; f16?: boolean }> {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } })
      .gpu;
    const a = gpu ? await gpu.requestAdapter() : null;
    return { available: !!a, f16: a?.features.has("shader-f16") };
  },
  async init(
    opts: InferenceInitOptions = {},
  ): Promise<{ info: InferenceInfo; progress: InferenceLoadProgress[]; ms: number }> {
    const progress: InferenceLoadProgress[] = [];
    const t0 = performance.now();
    const info = await ensureModel(opts, (p) => {
      if (progress.length < 500) progress.push(p);
    });
    return { info, progress, ms: performance.now() - t0 };
  },
  async detect(jobId: string, segments: DetectSegment[], opts: DetectOptions = {}): Promise<DetectRun> {
    const results: SegmentResult[] = [];
    const t0 = performance.now();
    let firstResultMs = -1;
    const stats = await getInference().detect(
      jobId,
      segments,
      opts,
      Comlink.proxy((r: SegmentResult) => {
        if (firstResultMs < 0) firstResultMs = performance.now() - t0;
        results.push(r);
      }),
    );
    return { stats, results, wallMs: performance.now() - t0, firstResultMs };
  },
  /** Starts a detection and cancels it after `afterResults` results; resolves with the error name. */
  async detectAndCancel(
    jobId: string,
    segments: DetectSegment[],
    afterResults: number,
  ): Promise<{ error: string; delivered: number }> {
    let delivered = 0;
    const api = getInference();
    try {
      await api.detect(
        jobId,
        segments,
        { useCache: false },
        Comlink.proxy(() => {
          delivered++;
          if (delivered === afterResults) void api.cancel(jobId);
        }),
      );
      return { error: "none", delivered };
    } catch (e) {
      return { error: e instanceof Error ? `${e.name}: ${e.message}` : String(e), delivered };
    }
  },
  async tune(opts: { padMultiple?: number }): Promise<void> {
    await (getInference() as unknown as Comlink.Remote<InferenceDebugApi>).tune(opts);
  },
  async benchModel(opts: { batch: number; seqLen: number; reps: number }) {
    return (getInference() as unknown as Comlink.Remote<InferenceDebugApi>).benchModel(opts);
  },
  state: () => getModelState(),
  throughput: () => getThroughput(),
  unload: () => unloadModel(),
  info: () => getInference().info(),
  cacheStats: () => getInference().cacheStats(),
  clearCache: () => getInference().clearCache(),
  async corpusPages(id: string): Promise<string[]> {
    const r = await fetch(`/tests/corpus/out/gt/${id}.json`);
    const d = (await r.json()) as { plainText: string };
    return d.plainText.split("\f");
  },
};

declare global {
  interface Window {
    harness: typeof harness;
  }
}
window.harness = harness;
