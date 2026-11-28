import { Cpu, Power, RotateCw, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "@/app/lib/cn";
import { errorMessage, formatBytes, formatMs, isNotImplemented } from "@/app/lib/format";
import { backendLabel, hasWebGpu, loadFraction, modelStatusText, prefsToInitOptions } from "@/app/lib/model";
import { useUi } from "@/app/state/ui";
import { Button, Popover, PopoverContent, PopoverTrigger, Progress, Spinner, toast } from "@/app/ui";
import { MODEL_CREDIT } from "@/config/brand";
import { type ModelState, services, setModelDefaults, useModelState } from "@/services";

const DOT: Record<ModelState["status"], string> = {
  idle: "bg-muted/60",
  unloaded: "bg-muted/60",
  loading: "bg-accent",
  ready: "bg-ok",
  error: "bg-danger",
};

/**
 * Keeps the services' default model options in sync with the Performance preferences, so loads started by the
 * processing queue (not only the Load button) honour backend / variant / batch size / idle unload. Call once at boot.
 */
export function bindModelPrefs(): () => void {
  setModelDefaults(prefsToInitOptions(useUi.getState().inference));
  return useUi.subscribe((s, prev) => {
    if (s.inference !== prev.inference) setModelDefaults(prefsToInitOptions(s.inference));
  });
}

/** Load the model with the user's performance preferences; toasts on failure. */
export async function loadModelFromPrefs(): Promise<void> {
  try {
    await services.loadModel(prefsToInitOptions(useUi.getState().inference));
  } catch (e) {
    toast.error(isNotImplemented(e) ? "Model loading isn't available yet" : "Couldn't load the model", {
      description: errorMessage(e),
    });
  }
}

export async function unloadModel(): Promise<void> {
  try {
    await services.unloadModel();
    toast.success("Model unloaded", { description: "Memory released. It reloads automatically when needed." });
  } catch (e) {
    toast.error("Couldn't unload the model", { description: errorMessage(e) });
  }
}

/** Top-bar chip showing model state; opens a details popover with Load / Unload. */
export function ModelStatus() {
  const state: ModelState = useModelState();
  const [open, setOpen] = useState(false);
  const fraction = loadFraction(state.progress);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={cn(
          "focus-ring tnum relative flex h-7 items-center gap-2 overflow-hidden rounded-md border border-border bg-panel px-2 text-xs font-medium text-text shadow-raised",
          "hover:border-border-strong data-[state=open]:border-border-strong",
          state.status === "error" && "border-danger/40 text-danger",
        )}
        aria-label={`Model: ${modelStatusText(state)}`}
      >
        {state.status === "loading" ? (
          <Spinner size={12} className="text-accent" label="Loading model" />
        ) : (
          <span
            aria-hidden
            className={cn(
              "size-2 rounded-full",
              DOT[state.status],
              state.status === "ready" && "shadow-[0_0_0_3px] shadow-ok/20",
            )}
          />
        )}
        <span className="hidden whitespace-nowrap md:inline">{modelStatusText(state)}</span>
        {state.status === "loading" && fraction !== undefined && (
          <span
            aria-hidden
            className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-accent transition-transform"
            style={{ transform: `scaleX(${fraction})` }}
          />
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <ModelDetails state={state} onClose={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

function ModelDetails({ state, onClose }: { state: ModelState; onClose(): void }) {
  const openSettings = useUi((s) => s.openSettings);
  const info = state.info;
  const fraction = loadFraction(state.progress);
  return (
    <div className="flex flex-col">
      <div className="flex items-start gap-3 p-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-subtle text-muted">
          <Cpu className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold">PII detection model</p>
          <p className="truncate text-[11px] text-muted">
            {"by "}
            <a
              href={MODEL_CREDIT.authorUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="focus-ring rounded font-medium text-text underline-offset-2 hover:underline"
            >
              {MODEL_CREDIT.author}
            </a>
            {" · "}
            <a
              href={MODEL_CREDIT.url}
              target="_blank"
              rel="noreferrer noopener"
              className="focus-ring rounded font-mono underline-offset-2 hover:text-text hover:underline"
            >
              {MODEL_CREDIT.id.split("/")[1]}
            </a>
          </p>
        </div>
      </div>
      <div className="flex flex-col gap-2 border-t border-border px-3 py-2.5 text-xs">
        <Row label="Status">
          <span className="flex items-center gap-1.5">
            <span aria-hidden className={cn("size-1.5 rounded-full", DOT[state.status])} />
            {state.status === "ready"
              ? "Ready"
              : state.status === "loading"
                ? "Loading"
                : state.status === "error"
                  ? "Error"
                  : state.status === "unloaded"
                    ? "Unloaded (idle)"
                    : "Not loaded"}
          </span>
        </Row>
        {state.status === "loading" && (
          <div className="flex flex-col gap-1.5">
            <Progress value={fraction} indeterminate={fraction === undefined} />
            <span className="tnum truncate text-muted">
              {state.progress?.phase === "download" && state.progress.total > 0
                ? `${formatBytes(state.progress.loaded)} / ${formatBytes(state.progress.total)}${state.progress.file ? ` · ${state.progress.file}` : ""}`
                : state.progress?.phase === "warmup"
                  ? "Compiling kernels…"
                  : "Creating session…"}
            </span>
          </div>
        )}
        {info && (
          <>
            <Row label="Backend">{backendLabel(info)}</Row>
            <Row label="Batch">
              {info.batchSize} window{info.batchSize === 1 ? "" : "s"} / pass
            </Row>
            {info.gpu && (
              <Row label="GPU">
                {[info.gpu.vendor, info.gpu.architecture].filter(Boolean).join(" ") || "Unknown"}
                {info.gpu.f16 ? " · f16" : ""}
              </Row>
            )}
            <Row label="Load time">{formatMs(info.loadMs)}</Row>
          </>
        )}
        {!info && state.status !== "loading" && (
          <p className="leading-relaxed text-muted">
            Loads automatically when documents are processed.{" "}
            {hasWebGpu()
              ? "WebGPU is available in this browser."
              : "WebGPU isn't available: the CPU (WASM) build will be used — expect ~0.5 pages/s."}
          </p>
        )}
        {info?.fallbackReason && (
          <div className="flex gap-2 rounded-md border border-warn/30 bg-warn/10 p-2 text-warn">
            <TriangleAlert className="mt-px size-3.5 shrink-0" />
            <span className="leading-snug">Fell back: {info.fallbackReason}</span>
          </div>
        )}
        {state.status === "error" && state.error && (
          <div className="flex gap-2 rounded-md border border-danger/30 bg-danger/10 p-2 text-danger">
            <TriangleAlert className="mt-px size-3.5 shrink-0" />
            <span className="leading-snug break-words">{state.error}</span>
          </div>
        )}
      </div>
      <div className="flex items-center gap-2 border-t border-border p-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            onClose();
            openSettings("performance");
          }}
        >
          <SlidersHorizontal /> Settings
        </Button>
        <div className="ml-auto flex gap-1.5">
          {state.status === "ready" ? (
            <>
              <Button size="sm" variant="secondary" onClick={() => void unloadModel()}>
                <Power /> Unload
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void loadModelFromPrefs()}>
                <RotateCw /> Reload
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="primary"
              disabled={state.status === "loading"}
              onClick={() => void loadModelFromPrefs()}
            >
              {state.status === "error" ? "Retry" : "Load now"}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span className="tnum min-w-0 truncate text-right font-medium text-text">{children}</span>
    </div>
  );
}
