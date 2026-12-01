// Model variant / backend planning for the inference worker (pure; unit-tested in tests/unit/inference-plan.test.ts).
import type { Backend, InferenceInfo, InferenceInitOptions, ModelVariant } from "../services/contracts";

export type Dtype = "fp16" | "q8" | "q4f16";
export const SUFFIX: Record<Dtype, string> = { fp16: "_fp16", q8: "_quantized", q4f16: "_q4f16" };
/** File layouts per variant, preferred first. */
export const LAYOUTS: Record<ModelVariant, Array<{ fileName: string; external: boolean }>> = {
  fp16: [
    { fileName: "model_ext", external: true },
    { fileName: "model", external: false },
  ],
  q8: [
    { fileName: "model_ext", external: true },
    { fileName: "model", external: false },
  ],
  q4f16: [{ fileName: "model", external: false }],
};

export interface Candidate {
  backend: Backend;
  variant: ModelVariant;
}
export interface ResolvedFiles {
  fileName: string;
  external: boolean;
  files: Array<{ path: string; bytes: number }>;
}

export interface GpuProbe {
  available: boolean;
  f16: boolean;
  vendor?: string;
  architecture?: string;
  reason?: string;
}

interface GpuAdapterLike {
  features: { has(f: string): boolean };
  info?: { vendor?: string; architecture?: string };
}
interface GpuLike {
  requestAdapter(opts?: { powerPreference?: string }): Promise<GpuAdapterLike | null>;
}

export async function probeGpu(): Promise<GpuProbe> {
  const gpu = (navigator as Navigator & { gpu?: GpuLike }).gpu;
  if (!gpu) return { available: false, f16: false, reason: "WebGPU is not available in this browser" };
  try {
    const a = await gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!a) return { available: false, f16: false, reason: "WebGPU adapter unavailable" };
    return {
      available: true,
      f16: a.features.has("shader-f16"),
      vendor: a.info?.vendor,
      architecture: a.info?.architecture,
    };
  } catch (e) {
    return {
      available: false,
      f16: false,
      reason: `WebGPU adapter request failed: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

/** Ordered list of (backend, variant) to try. Throws if an explicit request can never be satisfied. */
export function planCandidates(opts: InferenceInitOptions, gpu: GpuProbe): { list: Candidate[]; note?: string } {
  const backend = opts.backend ?? "auto";
  const variant = opts.variant ?? "auto";
  // On WebGPU: fp16 unless another variant is asked for. fp16 and q4f16 need shader-f16; q8 runs there only when the
  // WebGPU backend is asked for as well. WASM always runs q8.
  const gpuVariant: ModelVariant = variant === "auto" ? "fp16" : variant;
  const gpuVariants: ModelVariant[] =
    gpuVariant === "q8" ? (backend === "webgpu" ? ["q8"] : []) : gpu.f16 ? [gpuVariant] : [];
  const gpuList = gpu.available ? gpuVariants.map((v) => ({ backend: "webgpu" as const, variant: v })) : [];
  const wasmList: Candidate[] = [{ backend: "wasm", variant: "q8" }];
  let note: string | undefined;
  if (!gpu.available) note = gpu.reason;
  else if (!gpuVariants.length && gpuVariant !== "q8")
    note = `WebGPU adapter has no shader-f16 support (needed for ${gpuVariant})`;
  if (backend === "webgpu") {
    if (!gpuList.length) throw new Error(note ?? "WebGPU cannot run the requested variant");
    return { list: gpuList };
  }
  if (backend === "wasm") return { list: wasmList };
  return { list: [...gpuList, ...wasmList], note: gpuList.length ? undefined : note };
}

export const dtypeOf = (v: ModelVariant): Dtype => v;

/** Same model already loaded for these options? (auto matches whatever was chosen) */
export function satisfies(info: InferenceInfo, opts: InferenceInitOptions): boolean {
  if (opts.backend && opts.backend !== "auto" && opts.backend !== info.backend) return false;
  if (opts.variant && opts.variant !== "auto" && opts.variant !== info.variant) return false;
  return true;
}

// ------------------------------------------------------------------------------------------- model files on disk
// (added for storage breakdown)

/** Cache Storage name transformers.js keeps the model files in (env.cacheKey, set explicitly by the worker). */
export const MODEL_CACHE_NAME = "transformers-cache";

/**
 * Web Lock over the model files (added for storage breakdown): every tab holds it shared while it loads the model
 * (transformers.js may be writing into the cache); removing the model files needs it exclusively, so it is refused
 * while any tab, incognito ones included, is downloading.
 */
export const MODEL_FILES_LOCK = "pseudoano.model-files";

/** What a cached model file belongs to: one variant's weights, or the tokenizer / config shared by all variants. */
export type ModelFileKind = ModelVariant | "tokenizer" | "other";

/**
 * Classifies a model file by name (URL or path; query and hash ignored), from the file layouts above:
 * model[_ext]{SUFFIX}.onnx[_data[_N]] → its variant, *.json / tokenizer files → "tokenizer", anything else → "other".
 */
export function modelFileKind(urlOrPath: string): ModelFileKind {
  const name = (urlOrPath.split(/[?#]/)[0].split("/").pop() ?? "").toLowerCase();
  const m = /^(.+?)\.onnx(?:_data(?:_\d+)?)?$/.exec(name);
  if (m) {
    const stem = m[1];
    if (stem.endsWith(SUFFIX.q4f16)) return "q4f16";
    if (stem.endsWith(SUFFIX.fp16)) return "fp16";
    if (stem.endsWith(SUFFIX.q8)) return "q8";
    return "other";
  }
  if (/\.json$/.test(name) || /^(vocab\.txt|merges\.txt|.*\.model)$/.test(name)) return "tokenizer";
  return "other";
}
