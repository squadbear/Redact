// Model status helpers for the top-bar chip, settings and the command palette.

import type { InferencePrefs } from "@/app/state/ui";
import type { InferenceInfo, InferenceInitOptions, InferenceLoadProgress, ModelState } from "@/services";

/** "WebGPU fp16" / "WASM q8 ×8". */
export function backendLabel(info: Pick<InferenceInfo, "backend" | "variant" | "threads">): string {
  return info.backend === "webgpu" ? `WebGPU ${info.variant}` : `WASM ${info.variant} ×${info.threads}`;
}

/** 0..1 load progress, or undefined when the phase has no meaningful total. */
export function loadFraction(p: InferenceLoadProgress | undefined): number | undefined {
  if (!p || !(p.total > 0)) return undefined;
  return Math.max(0, Math.min(1, p.loaded / p.total));
}

const PHASE: Record<InferenceLoadProgress["phase"], string> = {
  download: "Loading",
  init: "Initializing",
  warmup: "Warming up",
};

/** Short chip text for every model status. */
export function modelStatusText(s: ModelState): string {
  switch (s.status) {
    case "ready":
      return s.info ? backendLabel(s.info) : "Model ready";
    case "loading": {
      const f = loadFraction(s.progress);
      const phase = s.progress ? PHASE[s.progress.phase] : "Loading";
      return f !== undefined && s.progress?.phase === "download" ? `${phase} ${Math.round(f * 100)}%` : `${phase}…`;
    }
    case "error":
      return "Model error";
    case "unloaded":
      return "Model unloaded";
    default:
      return "Model idle";
  }
}

export function prefsToInitOptions(p: InferencePrefs): InferenceInitOptions {
  return {
    backend: p.backend,
    variant: p.variant,
    batchSize: p.batchSize,
    idleUnloadMs: p.idleUnloadMinutes * 60_000,
  };
}

/** Whether this browser exposes WebGPU at all (an adapter may still be unavailable). */
export function hasWebGpu(): boolean {
  return typeof navigator !== "undefined" && "gpu" in navigator;
}
