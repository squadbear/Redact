import { CaseSensitive, EyeOff, Hash, Tag, UserRound } from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";
import { cn } from "@/app/lib/cn";
import { isIncognito } from "@/app/lib/incognito";
import { GROUP_INFO, LABEL_INFO, LABELS_BY_GROUP, labelColorClass } from "@/app/lib/labels";
import { Select, type SelectOption, Switch } from "@/app/ui";
import { DEFAULT_SETTINGS, type LabelAction, labelText, type PseudoSettings } from "@/core/pseudo/policy";
import type { OutputMode, PiiLabel } from "@/core/types";
import type { ProjectSettings } from "@/services";
import { MODE_NAME, MODE_ORDER, modeHint, SAMPLE, samplePreview } from "./output-preview";
import {
  CommitInput,
  NumberInput,
  type ProjectSettingsHandle,
  SettingCard,
  SettingRow,
  SettingsSection,
} from "./parts";

const MODE_ICON: Record<OutputMode, ReactNode> = {
  indexed: <Hash />,
  pseudonym: <UserRound />,
  label: <Tag />,
  redact: <EyeOff />,
};

/** Output modes in UI order (Indexed, the default, first). */
export const MODE_OPTIONS: Array<{ value: OutputMode; label: string; icon: ReactNode }> = MODE_ORDER.map((value) => ({
  value,
  label: MODE_NAME[value],
  icon: MODE_ICON[value],
}));

const MODE_HELP: Record<OutputMode, string> = {
  indexed:
    "One numbered token per person, company, address or ID, the same in every document. Reversible with the key file.",
  pseudonym:
    "Realistic stand-ins, consistent per entity and inflected to match Polish grammar. Reversible with the key file.",
  label: "Type-only placeholders. Who-is-who is lost.",
  redact: "Irreversible blocks. Text length is kept so layout survives; PDFs can get solid black boxes on export.",
};

const ACTION_OPTIONS = (mode: OutputMode): SelectOption<"default" | LabelAction>[] => [
  { value: "default", label: `Default (${MODE_NAME[mode]})` },
  { value: "keep", label: "Keep original" },
  ...MODE_ORDER.map((m) => ({ value: m, label: MODE_NAME[m] })),
];

/** Default output mode as radio cards: name, helper text per mode, the default marked. */
function ModeCards({
  value,
  onChange,
  settings,
}: {
  value: OutputMode;
  onChange(m: OutputMode): void;
  settings: PseudoSettings;
}) {
  // A new collection starts on DEFAULT_SETTINGS.mode; an incognito session on "redact".
  const defaultMode: OutputMode = isIncognito() ? "redact" : DEFAULT_SETTINGS.mode;
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step =
      e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = MODE_ORDER[(MODE_ORDER.indexOf(value) + step + MODE_ORDER.length) % MODE_ORDER.length];
    onChange(next);
    (e.currentTarget.querySelector(`[data-value="${next}"]`) as HTMLElement | null)?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label="Default output mode"
      className="grid grid-cols-2 gap-2 lg:grid-cols-4"
      onKeyDown={onKeyDown}
    >
      {MODE_ORDER.map((m) => {
        const on = value === m;
        return (
          <button
            key={m}
            type="button"
            role="radio"
            data-value={m}
            aria-checked={on}
            aria-label={MODE_NAME[m]}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(m)}
            className={cn(
              "focus-ring flex flex-col gap-1.5 rounded-lg border p-2.5 text-left transition-colors",
              on ? "border-accent bg-accent/5 ring-1 ring-accent" : "border-border bg-panel hover:border-border-strong",
            )}
          >
            <span className="flex items-center gap-1.5 text-[13px] font-medium [&_svg]:size-3.5 [&_svg]:text-muted">
              {MODE_ICON[m]}
              {MODE_NAME[m]}
              {m === defaultMode && (
                <span className="ml-auto rounded bg-subtle px-1.5 py-px text-[10.5px] font-medium text-muted">
                  default
                </span>
              )}
            </span>
            <span className="text-xs leading-snug text-muted">{modeHint(m, settings)}</span>
          </button>
        );
      })}
    </div>
  );
}

export function OutputSection({ settings, update }: ProjectSettingsHandle) {
  if (!settings) return null;
  const out = settings.output;
  const set = (patch: Partial<PseudoSettings>) => update({ output: { ...out, ...patch } });
  const options = ACTION_OPTIONS(out.mode);

  const setAction = (l: PiiLabel, v: "default" | LabelAction) => {
    const perLabel = { ...out.perLabel };
    if (v === "default") delete perLabel[l];
    else perLabel[l] = v;
    set({ perLabel });
  };

  return (
    <div className="flex flex-col gap-7">
      <SettingsSection
        title="Replacement"
        description="How personal data is written into exported documents (and shown in preview mode)."
      >
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-3">
          <ModeCards value={out.mode} onChange={(mode) => set({ mode })} settings={out} />
          <div className="flex flex-col gap-1.5 px-0.5">
            <p className="text-xs leading-relaxed text-muted">{MODE_HELP[out.mode]}</p>
            <p className="flex flex-wrap items-center gap-2 font-mono text-xs">
              <span className="rounded bg-pii-person/20 px-1 py-0.5">{SAMPLE}</span>
              <span className="text-muted">→</span>
              <span className="rounded bg-subtle px-1 py-0.5">{samplePreview(out.mode, out)}</span>
            </p>
          </div>
        </div>
      </SettingsSection>

      <SettingsSection
        title="Per-label overrides"
        description="Use a different treatment for some labels, e.g. keep generic dates or always redact secrets."
      >
        <div className="rounded-lg border border-border bg-panel">
          {LABELS_BY_GROUP.map(({ group, labels }) => (
            <div key={group} className="border-b border-border last:border-b-0">
              <div className="bg-subtle/50 px-3 py-1.5 text-[11px] font-medium uppercase tracking-wide text-muted">
                {GROUP_INFO[group].name}
              </div>
              {labels.map((l) => {
                const v = out.perLabel[l] ?? "default";
                return (
                  <div key={l} className="flex h-10 items-center gap-3 px-3">
                    <span aria-hidden className={cn("size-2 shrink-0 rounded-full", labelColorClass(l).dot)} />
                    <span className="min-w-0 flex-1 truncate text-[13px]" title={LABEL_INFO[l].description}>
                      {LABEL_INFO[l].name}
                    </span>
                    <span className="hidden font-mono text-[10.5px] text-muted sm:inline">{l}</span>
                    <Select
                      size="sm"
                      className={cn("w-40", v !== "default" && "border-accent/40")}
                      value={v}
                      onValueChange={(nv) => setAction(l, nv)}
                      options={options}
                      aria-label={`Output for ${LABEL_INFO[l].name}`}
                    />
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </SettingsSection>

      <SettingsSection title="Placeholders">
        <SettingCard>
          <SettingRow
            title="Label template"
            htmlFor="tpl-label"
            description={
              <>
                Use <code className="font-mono">{"{label}"}</code>. Example: {labelText("PERSON_NAME", out)}
              </>
            }
            control={
              <CommitInput
                id="tpl-label"
                size="sm"
                className="w-44 font-mono"
                value={out.labelTemplate}
                validate={(v) => (v.includes("{label}") ? undefined : "Must contain {label}")}
                onCommit={(labelTemplate) => set({ labelTemplate })}
              />
            }
          />
          <SettingRow
            title="Indexed template"
            htmlFor="tpl-indexed"
            description={
              <>
                Use <code className="font-mono">{"{label}"}</code> and <code className="font-mono">{"{n}"}</code>.
                Example: {labelText("PERSON_NAME", out, 3)}
              </>
            }
            control={
              <CommitInput
                id="tpl-indexed"
                size="sm"
                className="w-44 font-mono"
                value={out.indexedTemplate}
                validate={(v) => (v.includes("{n}") ? undefined : "Must contain {n}")}
                onCommit={(indexedTemplate) => set({ indexedTemplate })}
              />
            }
          />
        </SettingCard>
      </SettingsSection>

      <SettingsSection title="Redaction">
        <SettingCard>
          <SettingRow
            title="Redaction character"
            htmlFor="redact-char"
            control={
              <CommitInput
                id="redact-char"
                size="sm"
                className="w-14 text-center font-mono"
                maxLength={2}
                value={out.redact.char}
                validate={(v) => ([...v].length === 1 ? undefined : "One character")}
                onCommit={(char) => set({ redact: { ...out.redact, char } })}
              />
            }
          />
          <SettingRow
            title="Preserve length"
            htmlFor="redact-len"
            description="Keep the original text length so lines and tables don't shift."
            control={
              <Switch
                id="redact-len"
                checked={out.redact.preserveLength}
                onCheckedChange={(preserveLength) => set({ redact: { ...out.redact, preserveLength } })}
              />
            }
          />
          {out.redact.preserveLength ? (
            <SettingRow
              title="Keep spaces"
              htmlFor="redact-ws"
              description="“Jan Kowalski” → “███ ████████” rather than one block."
              control={
                <Switch
                  id="redact-ws"
                  checked={out.redact.keepWhitespace}
                  onCheckedChange={(keepWhitespace) => set({ redact: { ...out.redact, keepWhitespace } })}
                />
              }
            />
          ) : (
            <SettingRow
              title="Fixed length"
              description="Every redaction gets the same length (hides name lengths)."
              control={
                <NumberInput
                  aria-label="Fixed redaction length"
                  value={out.redact.fixedLength}
                  min={1}
                  max={40}
                  onCommit={(fixedLength) => set({ redact: { ...out.redact, fixedLength } })}
                />
              }
            />
          )}
        </SettingCard>
      </SettingsSection>

      <SettingsSection
        title="Dates & amounts"
        description="Applied in pseudonym mode to labels set to Keep or Default."
      >
        <SettingCard>
          <SettingRow
            title="Shift dates"
            htmlFor="dates-shift"
            description="Move every date by the same random offset: intervals between dates stay correct."
            control={
              <Switch
                id="dates-shift"
                checked={out.dates.shift}
                onCheckedChange={(shift) => set({ dates: { ...out.dates, shift } })}
              />
            }
          />
          {out.dates.shift && (
            <>
              <SettingRow
                title="Offset range (days)"
                control={
                  <span className="flex items-center gap-1.5 text-xs text-muted">
                    <NumberInput
                      aria-label="Minimum days"
                      value={out.dates.minDays}
                      min={1}
                      max={out.dates.maxDays}
                      onCommit={(minDays) => set({ dates: { ...out.dates, minDays } })}
                    />
                    –
                    <NumberInput
                      aria-label="Maximum days"
                      value={out.dates.maxDays}
                      min={out.dates.minDays}
                      max={3650}
                      onCommit={(maxDays) => set({ dates: { ...out.dates, maxDays } })}
                    />
                  </span>
                }
              />
              <SettingRow
                title="Keep weekdays"
                htmlFor="dates-wd"
                description="Shift by whole weeks."
                control={
                  <Switch
                    id="dates-wd"
                    checked={out.dates.keepWeekday}
                    onCheckedChange={(keepWeekday) => set({ dates: { ...out.dates, keepWeekday } })}
                  />
                }
              />
            </>
          )}
          <SettingRow
            title="Amounts"
            control={
              <Select<PseudoSettings["amounts"]["mode"]>
                size="sm"
                className="w-44"
                value={out.amounts.mode}
                aria-label="Amounts"
                onValueChange={(mode) => set({ amounts: { ...out.amounts, mode } })}
                options={[
                  { value: "keep", label: "Keep" },
                  { value: "scale", label: "Scale consistently", description: "Same random factor for every amount." },
                  { value: "mask", label: "Mask" },
                ]}
              />
            }
          />
          {out.amounts.mode === "scale" && (
            <SettingRow
              title="Scale factor range"
              control={
                <span className="flex items-center gap-1.5 text-xs text-muted">
                  <NumberInput
                    aria-label="Minimum factor"
                    step={0.05}
                    value={out.amounts.minFactor}
                    min={0.1}
                    max={out.amounts.maxFactor}
                    onCommit={(minFactor) => set({ amounts: { ...out.amounts, minFactor } })}
                  />
                  –
                  <NumberInput
                    aria-label="Maximum factor"
                    step={0.05}
                    value={out.amounts.maxFactor}
                    min={out.amounts.minFactor}
                    max={10}
                    onCommit={(maxFactor) => set({ amounts: { ...out.amounts, maxFactor } })}
                  />
                </span>
              }
            />
          )}
        </SettingCard>
      </SettingsSection>

      <SettingsSection title="Pseudonyms">
        <SettingCard>
          <SettingRow
            title="Pseudonym language"
            description="For entities whose origin can't be inferred."
            control={
              <Select<ProjectSettings["pseudonymLocale"]>
                size="sm"
                className="w-36"
                value={settings.pseudonymLocale}
                aria-label="Pseudonym language"
                onValueChange={(pseudonymLocale) => update({ pseudonymLocale })}
                options={[
                  { value: "pl", label: "Polish" },
                  { value: "en", label: "English" },
                  { value: "de", label: "German" },
                ]}
              />
            }
          />
          <SettingRow
            title="Fallback"
            description="For labels without a realistic stand-in (health data, secrets, roles…)."
            control={
              <Select<PseudoSettings["pseudonymFallback"]>
                size="sm"
                className="w-36"
                value={out.pseudonymFallback}
                aria-label="Pseudonym fallback"
                onValueChange={(pseudonymFallback) => set({ pseudonymFallback })}
                options={[
                  { value: "label", label: "Label" },
                  { value: "indexed", label: "Indexed" },
                  { value: "redact", label: "Redact" },
                ]}
              />
            }
          />
        </SettingCard>
        <p className="flex items-center gap-1.5 text-xs text-muted">
          <CaseSensitive className="size-3.5" /> Pseudonyms are derived from{" "}
          {isIncognito() ? "this session's" : "the collection's"} secret: the same entity always gets the same stand-in.
        </p>
      </SettingsSection>
    </div>
  );
}
