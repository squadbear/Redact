import { useEffect, useRef, useState } from "react";
import type { LocalBridge } from "@/app/features/requests/bridge";
import { errorMessage } from "@/app/lib/format";
import { prefsToInitOptions } from "@/app/lib/model";
import { useUi } from "@/app/state/ui";
import { Dialog, DialogContent } from "@/app/ui";
import { type ModelVariant, services } from "@/services";
import { type GpuProbe, planCandidates, probeGpu } from "@/workers/inference-plan";
import { PerformanceSection } from "./PerformanceSection";

export function LocalModelSettings({ bridge }: { bridge: LocalBridge }) {
  const open = useUi((s) => s.dialogs.settings);
  const [prefs, setPrefs] = useState(useUi.getState().inference);
  const [gpu, setGpu] = useState<GpuProbe>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const loading = useRef(false);
  useEffect(() => {
    if (!open) return;
    void probeGpu().then(setGpu);
    if (!loading.current) {
      setPrefs(useUi.getState().inference);
      setError("");
    }
  }, [open]);

  async function load() {
    if (!gpu || loading.current) return;
    loading.current = true;
    setBusy(true);
    setError("");
    try {
      const options = prefsToInitOptions(prefs);
      const [candidate] = planCandidates(options, gpu).list;
      const automatic = prefs.backend === "auto" && prefs.variant === "auto" && candidate.backend === "webgpu";
      const { variant } = await bridge.json<{ variant: ModelVariant }>("model", "POST", {
        variant: automatic ? "auto" : candidate.variant,
      });
      // Use the resolved variant so a previously loaded CPU model cannot satisfy a switch to installed fp16.
      await services.loadModel({
        ...options,
        variant,
        backend: prefs.variant === "auto" ? prefs.backend : candidate.backend,
      });
      useUi.getState().setInferencePrefs(prefs);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      loading.current = false;
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => useUi.getState().openDialog("settings", next)}>
      <DialogContent size="lg" title="Model settings">
        <PerformanceSection
          launcher={{
            prefs,
            setPrefs: (update) => setPrefs((current) => ({ ...current, ...update })),
            load: () => void load(),
            busy,
            error,
            gpu,
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
