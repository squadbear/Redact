import { Cpu, Power, RotateCw, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { formatMs } from "@/app/lib/format";
import { backendLabel, hasWebGpu, modelStatusText } from "@/app/lib/model";
import { loadModelFromPrefs, unloadModel } from "@/app/shell/ModelStatus";
import { type InferencePrefs, useUi } from "@/app/state/ui";
import { Badge, Button, Segmented, Select } from "@/app/ui";
import { MODEL_CREDIT } from "@/config/brand";
import { type ModelState, useModelState } from "@/services";
import type { GpuProbe } from "@/workers/inference-plan";
import { SettingCard, SettingRow, SettingsSection } from "./parts";

const VARIANTS: Array<{ value: InferencePrefs["variant"]; label: string; description: string }> = [
  { value: "auto", label: "Automatic", description: "fp16 on WebGPU, q8 on CPU." },
  { value: "fp16", label: "fp16", description: "WebGPU. Same results as full precision, ~3 GB peak while loading." },
  { value: "q4f16", label: "q4f16 (low memory)", description: "WebGPU. Smallest download; some spans differ." },
  { value: "q8", label: "q8", description: "CPU (WASM) default. ~0.5 pages/s." },
];

interface LauncherSettings {
  prefs: InferencePrefs;
  setPrefs(update: Partial<InferencePrefs>): void;
  load(): void;
  busy: boolean;
  error: string;
  gpu?: GpuProbe;
}

export function PerformanceSection({ launcher }: { launcher?: LauncherSettings }) {
  const savedPrefs = useUi((s) => s.inference);
  const savePrefs = useUi((s) => s.setInferencePrefs);
  const prefs = launcher?.prefs ?? savedPrefs;
  const setPrefs = launcher?.setPrefs ?? savePrefs;
  const state: ModelState = useModelState();
  const info = state.info;
  const webgpu = launcher ? !!launcher.gpu?.available : hasWebGpu();
  const isolated = typeof crossOriginIsolated !== "undefined" && crossOriginIsolated;
  const cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency : undefined;
  const memory =
    typeof navigator !== "undefined" ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory : undefined;

  return (
    <div className="flex flex-col gap-7">
      <SettingsSection
        title="Model"
        description={`${MODEL_CREDIT.id.split("/")[1]} by ${MODEL_CREDIT.author}. ${launcher ? "These settings apply to this local session." : "Runs in this browser; these settings apply to all collections."}`}
      >
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-3">
          <div className="flex items-center gap-3">
            <span className="grid size-8 place-items-center rounded-lg bg-subtle text-muted">
              <Cpu className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium">
                {launcher?.busy && state.status !== "loading"
                  ? "Preparing model"
                  : state.status === "ready"
                    ? "Ready"
                    : modelStatusText(state)}
              </p>
              <p className="tnum text-xs text-muted">
                {info
                  ? `${launcher?.busy ? "Current model · " : ""}${backendLabel(info)} · batch ${info.batchSize} · loaded in ${formatMs(info.loadMs)}`
                  : "Loads automatically when documents are processed."}
              </p>
            </div>
            <div className="flex gap-1.5">
              {state.status === "ready" && (
                <Button size="sm" variant="secondary" disabled={launcher?.busy} onClick={() => void unloadModel()}>
                  <Power /> Unload
                </Button>
              )}
              <Button
                size="sm"
                variant={state.status === "ready" ? "secondary" : "primary"}
                disabled={state.status === "loading" || Boolean(launcher && (!launcher.gpu || launcher.busy))}
                onClick={launcher?.load ?? (() => void loadModelFromPrefs())}
              >
                <RotateCw />{" "}
                {launcher?.busy ? "Loading…" : state.status === "ready" ? "Reload with settings" : "Load now"}
              </Button>
            </div>
          </div>
          {launcher?.busy && (
            <span role="status" className="text-xs text-muted">
              Preparing the selected model. Download progress appears in the terminal.
            </span>
          )}
          {launcher?.error && <Notice tone="danger">{launcher.error}</Notice>}
          {info?.fallbackReason && !launcher?.busy && <Notice>{info.fallbackReason}</Notice>}
          {state.status === "error" && state.error && <Notice tone="danger">{state.error}</Notice>}
        </div>
      </SettingsSection>

      <SettingsSection
        title="Inference"
        description={
          launcher
            ? "Automatic uses installed fp16 weights on a compatible GPU, otherwise CPU q8. Loading a GPU variant installs it once (616 MB for fp16 or 174 MB for q4f16). Later sessions reuse the verified files. The terminal shows their location."
            : "Changes take effect the next time the model loads (use Reload to apply now)."
        }
      >
        <SettingCard>
          <SettingRow
            title="Backend"
            description={webgpu ? "WebGPU is ~8× faster than CPU." : "WebGPU isn't available in this browser."}
            control={
              <Segmented<InferencePrefs["backend"]>
                size="sm"
                value={prefs.backend}
                onChange={(backend) =>
                  setPrefs({
                    backend,
                    ...(launcher && backend === "wasm" && (prefs.variant === "fp16" || prefs.variant === "q4f16")
                      ? { variant: "q8" }
                      : {}),
                  })
                }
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
                options={
                  launcher
                    ? VARIANTS.map((item) => ({
                        ...item,
                        disabled:
                          (item.value === "q4f16" || item.value === "fp16") &&
                          (!launcher.gpu?.f16 || prefs.backend === "wasm"),
                      }))
                    : VARIANTS
                }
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
