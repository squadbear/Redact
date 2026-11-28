import { RotateCw } from "lucide-react";
import { useState } from "react";
import { cn } from "@/app/lib/cn";
import { errorMessage, plural } from "@/app/lib/format";
import { isIncognito } from "@/app/lib/incognito";
import { GROUP_INFO, groupColorClass, LABEL_INFO, LABELS_BY_GROUP } from "@/app/lib/labels";
import { Button, Checkbox, ConfirmDialog, Switch, toast } from "@/app/ui";
import { PII_LABELS, type PiiLabel } from "@/core/types";
import { type DetectionSettings, services, useDocuments } from "@/services";
import { type ProjectSettingsHandle, SettingCard, SettingRow, SettingsSection } from "./parts";

/** `sessionTitle`: wording in an incognito session (one-off session, no collection). */
const PIPELINE: Array<{
  key: Exclude<keyof DetectionSettings, "enabledLabels">;
  title: string;
  sessionTitle?: string;
  description: string;
}> = [
  {
    key: "rules",
    title: "Pattern rules",
    description:
      "Checksummed IDs (PESEL, NIP, REGON, IBAN), case numbers, plates, e-mails, URLs. Adds ~20 pts recall on legal documents.",
  },
  {
    key: "suppressNonPersonal",
    title: "Skip legal citations & public bodies",
    description: "Ignore model hits inside statute references and court / authority names.",
  },
  {
    key: "propagate",
    title: "Propagate across the collection",
    sessionTitle: "Propagate across this session's documents",
    description: "Once a name is found in one document, mark it in every document.",
  },
  {
    key: "inflectionAware",
    title: "Polish inflection matching",
    description: "Match “Kowalskiego”, “Kowalskiemu” to “Kowalski” when propagating and searching.",
  },
  {
    key: "flagSensitiveKeywords",
    title: "Flag special-category data",
    description: "Health and criminal-record keywords become suggestions to review (never masked automatically).",
  },
];

export function DetectionSection({ project, settings, update }: ProjectSettingsHandle) {
  const incognito = isIncognito();
  const docs = useDocuments(project?.id);
  const [reprocessing, setReprocessing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  if (!settings) return null;
  const det = settings.detection;
  const enabled = new Set(det.enabledLabels);
  const setLabels = (labels: Iterable<PiiLabel>) => {
    const set = new Set(labels);
    update({ detection: { ...det, enabledLabels: PII_LABELS.filter((l) => set.has(l)) } });
  };
  const toggle = (l: PiiLabel, on: boolean) => {
    const next = new Set(enabled);
    if (on) next.add(l);
    else next.delete(l);
    setLabels(next);
  };

  const reprocessAll = async () => {
    if (!docs?.length) return;
    setReprocessing(true);
    try {
      for (const d of docs) await services.reprocessDocument(d.id);
      toast.success(`Reprocessing ${plural(docs.length, "document")}`);
    } catch (e) {
      toast.error("Couldn't reprocess", { description: errorMessage(e) });
    } finally {
      setReprocessing(false);
    }
  };

  return (
    <div className="flex flex-col gap-7">
      <SettingsSection
        title="What to detect"
        description={`${enabled.size} of ${PII_LABELS.length} labels on. Disabled labels are neither detected nor replaced.`}
        action={
          <div className="flex gap-1">
            <Button size="sm" variant="ghost" onClick={() => setLabels(PII_LABELS)}>
              All
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                setLabels(
                  PII_LABELS.filter((l) => !["DATE_TIME", "FINANCIAL_AMOUNT", "PERSON_ROLE_OR_TITLE"].includes(l)),
                )
              }
            >
              Defaults
            </Button>
          </div>
        }
      >
        <div className="gap-3 lg:columns-2 [&>*]:mb-3 [&>*]:break-inside-avoid">
          {LABELS_BY_GROUP.map(({ group, labels }) => {
            const on = labels.filter((l) => enabled.has(l)).length;
            const state = on === 0 ? false : on === labels.length ? true : "indeterminate";
            return (
              <div key={group} className="rounded-lg border border-border bg-panel">
                <label className="flex cursor-default items-center gap-2.5 border-b border-border px-3 py-2">
                  <Checkbox
                    checked={state}
                    onCheckedChange={(v) => {
                      const next = new Set(enabled);
                      for (const l of labels) {
                        if (v === true) next.add(l);
                        else next.delete(l);
                      }
                      setLabels(next);
                    }}
                    aria-label={`All ${GROUP_INFO[group].name}`}
                  />
                  <span aria-hidden className={cn("size-2 rounded-full", groupColorClass(group).dot)} />
                  <span className="text-[13px] font-medium">{GROUP_INFO[group].name}</span>
                  <span className="tnum ml-auto text-xs text-muted">
                    {on}/{labels.length}
                  </span>
                </label>
                <div className="flex flex-col py-1">
                  {labels.map((l) => (
                    <label key={l} className="flex cursor-default items-start gap-2.5 px-3 py-1.5 hover:bg-subtle/60">
                      <Checkbox
                        className="mt-0.5"
                        checked={enabled.has(l)}
                        onCheckedChange={(v) => toggle(l, v === true)}
                      />
                      <span className="flex min-w-0 flex-col">
                        <span className="text-[13px] leading-snug">{LABEL_INFO[l].name}</span>
                        <span className="text-xs leading-snug text-muted">{LABEL_INFO[l].description}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </SettingsSection>

      <SettingsSection
        title="Pipeline"
        description="Model + rules + propagation reached 97.5% recall at 99.8% precision on the Polish test corpus."
      >
        <SettingCard>
          {PIPELINE.map((p) => (
            <SettingRow
              key={p.key}
              htmlFor={`det-${p.key}`}
              title={(incognito && p.sessionTitle) || p.title}
              description={p.description}
              control={
                <Switch
                  id={`det-${p.key}`}
                  checked={det[p.key]}
                  onCheckedChange={(v) => update({ detection: { ...det, [p.key]: v } })}
                />
              }
            />
          ))}
        </SettingCard>
      </SettingsSection>

      <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-subtle/50 px-3 py-2.5">
        <p className="text-xs leading-relaxed text-muted">
          Detection changes apply to documents processed from now on. Reprocess to apply them to existing documents.
        </p>
        <Button
          size="sm"
          variant="secondary"
          loading={reprocessing}
          disabled={!docs?.length}
          onClick={() => setConfirming(true)}
        >
          <RotateCw /> Reprocess all
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Reprocess ${plural(docs?.length ?? 0, "document")}?`}
        description="Detection runs again with the current settings. Review decisions in these documents (marked text, accepted or rejected mentions) are discarded; text marked “Not PII everywhere” stays excluded."
        confirmLabel="Reprocess all"
        onConfirm={() => {
          setConfirming(false);
          void reprocessAll();
        }}
      />
    </div>
  );
}
