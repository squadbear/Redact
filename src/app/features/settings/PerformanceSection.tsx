import { Cpu, Power, RotateCw, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { formatMs } from "@/app/lib/format";
import { backendLabel, hasWebGpu, modelStatusText } from "@/app/lib/model";
import { loadModelFromPrefs, unloadModel } from "@/app/shell/ModelStatus";
import { type InferencePrefs, useUi } from "@/app/state/ui";
import { Badge, Button, Segmented, Select } from "@/app/ui";
import { MODEL_CREDIT } from "@/config/brand";
import { type ModelState, useModelState } from "@/services";
import { SettingCard, SettingRow, SettingsSection } from "./parts";

const VARIANTS: Array<{ value: InferencePrefs["variant"]; label: string; description: string }> = [
  { value: "auto", label: "Automatic", description: "fp16 on WebGPU, q8 on CPU." },
  { value: "fp16", label: "fp16", description: "WebGPU. Same results as full precision, ~3 GB peak while loading." },
  { value: "q4f16", label: "q4f16 (low memory)", description: "WebGPU. Smallest download; some spans differ." },
  { value: "q8", label: "q8", description: "CPU (WASM) default. ~0.5 pages/s." },
  { value: "fp32", label: "fp32", description: "Full precision. Largest and slowest." },
];

export function PerformanceSection() {
  const prefs = useUi((s) => s.inference);
  const setPrefs = useUi((s) => s.setInferencePrefs);
  const state: ModelState = useModelState();
  const info = state.info;
  const webgpu = hasWebGpu();
  const isolated = typeof crossOriginIsolated !== "undefined" && crossOriginIsolated;
  const cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency : undefined;
  const memory =
    typeof navigator !== "undefined" ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory : undefined;

  return (
    <div className="flex flex-col gap-7">
      <SettingsSection
        title="Model"
        description={`${MODEL_CREDIT.id.split("/")[1]} by ${MODEL_CREDIT.author}. Runs in this browser; these settings apply to all collections.`}
      >
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-3">
          <div className="flex items-center gap-3">
            <span className="grid size-8 place-items-center rounded-lg bg-subtle text-muted">
              <Cpu className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium">{state.status === "ready" ? "Ready" : modelStatusText(state)}</p>
              <p className="tnum text-xs text-muted">
                {info
                  ? `${backendLabel(info)} · batch ${info.batchSize} · loaded in ${formatMs(info.loadMs)}`
                  : "Loads automatically when documents are processed."}
              </p>
            </div>
            <div className="flex gap-1.5">
              {state.status === "ready" && (
                <Button size="sm" variant="secondary" onClick={() => void unloadModel()}>
                  <Power /> Unload
                </Button>
              )}
              <Button
                size="sm"
                variant={state.status === "ready" ? "secondary" : "primary"}
                disabled={state.status === "loading"}
                onClick={() => void loadModelFromPrefs()}
              >
                <RotateCw /> {state.status === "ready" ? "Reload with settings" : "Load now"}
              </Button>
            </div>
          </div>
          {info?.fallbackReason && <Notice>{info.fallbackReason}</Notice>}
          {state.status === "error" && state.error && <Notice tone="danger">{state.error}</Notice>}
        </div>
      </SettingsSection>

      <SettingsSection
        title="Inference"
        description="Changes take effect the next time the model loads (use Reload to apply now)."
      >
        <SettingCard>
          <SettingRow
            title="Backend"
            description={webgpu ? "WebGPU is ~8× faster than CPU." : "WebGPU isn't available in this browser."}
            control={
              <Segmented<InferencePrefs["backend"]>
                size="sm"
                value={prefs.backend}
                onChange={(backend) => setPrefs({ backend })}
                aria-label="Backend"
                options={[
                  { value: "auto", label: "Auto" },
                  { value: "webgpu", label: "WebGPU", disabled: !webgpu },
                  { value: "wasm", label: "CPU" },
                ]}
              />
            }
          />
          <SettingRow
            title="Model variant"
            description={VARIANTS.find((v) => v.value === prefs.variant)?.description}
            control={
              <Select<InferencePrefs["variant"]>
                size="sm"
                className="w-44"
                value={prefs.variant}
                onValueChange={(variant) => setPrefs({ variant })}
                options={VARIANTS}
                aria-label="Model variant"
              />
            }
          />
          <SettingRow
            title="Batch size"
            description="Windows per forward pass. Larger is faster on GPUs with memory to spare."
            control={
              <Select
                size="sm"
                className="w-32"
                aria-label="Batch size"
                value={prefs.batchSize === undefined ? "auto" : String(prefs.batchSize)}
                onValueChange={(v) => setPrefs({ batchSize: v === "auto" ? undefined : Number(v) })}
                options={[
                  { value: "auto", label: "Auto" },
                  ...[1, 2, 4, 8, 16].map((n) => ({ value: String(n), label: String(n) })),
                ]}
              />
            }
          />
          <SettingRow
            title="Unload when idle"
            description="Frees 1.5–3 GB of memory after inactivity; reloads in a few seconds when needed."
            control={
              <Select
                size="sm"
                className="w-32"
                aria-label="Unload when idle"
                value={String(prefs.idleUnloadMinutes)}
                onValueChange={(v) => setPrefs({ idleUnloadMinutes: Number(v) })}
                options={[
                  { value: "0", label: "Never" },
                  ...[5, 10, 30, 60].map((n) => ({ value: String(n), label: `After ${n} min` })),
                ]}
              />
            }
          />
        </SettingCard>
      </SettingsSection>

      <SettingsSection title="This device">
        <div className="flex flex-wrap gap-1.5">
          <Badge variant={webgpu ? "ok" : "warn"}>WebGPU {webgpu ? "available" : "unavailable"}</Badge>
          <Badge variant={isolated ? "ok" : "warn"}>
            {isolated ? "Multi-threading on" : "Single-threaded (not cross-origin isolated)"}
          </Badge>
          {cores !== undefined && <Badge>{cores} CPU threads</Badge>}
          {memory !== undefined && <Badge>≥ {memory} GB RAM</Badge>}
          {info?.gpu && (
            <Badge>
              {[info.gpu.vendor, info.gpu.architecture].filter(Boolean).join(" ") || "GPU"}
              {info.gpu.f16 ? " · shader-f16" : ""}
            </Badge>
          )}
        </div>
      </SettingsSection>
    </div>
  );
}

function Notice({ children, tone = "warn" }: { children: ReactNode; tone?: "warn" | "danger" }) {
  return (
    <div
      className={
        tone === "warn"
          ? "flex gap-2 rounded-md border border-warn/30 bg-warn/10 p-2 text-xs text-warn"
          : "flex gap-2 rounded-md border border-danger/30 bg-danger/10 p-2 text-xs text-danger"
      }
    >
      <TriangleAlert className="mt-px size-3.5 shrink-0" />
      <span className="leading-snug">{children}</span>
    </div>
  );
}
