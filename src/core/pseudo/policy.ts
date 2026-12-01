// Output policy for masking values or replacing them with placeholders.
import { type OutputMode, PII_LABELS, type PiiLabel } from "../types.ts";

export type LabelAction = OutputMode | "keep";

export interface PseudoSettings {
  /** Default output for every label. */
  mode: OutputMode;
  /** Per-label override, e.g. { DATE_TIME: "keep", HEALTH_DATA: "redact" }. */
  perLabel: Partial<Record<PiiLabel, LabelAction>>;
  redact: { char: string; preserveLength: boolean; fixedLength: number; keepWhitespace: boolean };
  /** "{label}" = the label id, e.g. "PERSON_NAME". */
  labelTemplate: string;
  /** "{label}" and "{n}" (entity index within its label). */
  indexedTemplate: string;
}

type LegacyAction = LabelAction | "pseudonym";
interface StoredOutput extends Omit<Partial<PseudoSettings>, "mode" | "perLabel"> {
  mode?: OutputMode | "pseudonym";
  perLabel?: Partial<Record<PiiLabel, LegacyAction>>;
  dates?: { shift?: boolean };
  amounts?: { mode?: string };
  pseudonymFallback?: string;
  labelNames?: unknown;
}

// These categories used the user's fallback mask even with realistic replacements selected.
const LEGACY_MASKED_LABELS = new Set<PiiLabel>([
  "PERSON_ATTRIBUTE",
  "PERSON_ROLE_OR_TITLE",
  "AUTH_SECRET",
  "PAYMENT_CARD_SECURITY",
  "HEALTH_DATA",
  "BIOMETRIC_DATA",
  "ETHNIC_ORIGIN",
  "POLITICAL_OPINION",
  "RELIGION_OR_BELIEF",
  "SEXUAL_ORIENTATION",
  "TRADE_UNION_MEMBERSHIP",
  "CRIMINAL_OFFENCE_DATA",
  "GEO_LOCATION",
  "DEVICE_IDENTIFIER",
  "PERSON_ALIAS",
  "CONTACT_HANDLE",
]);

/** Preserve irreversible masks and explicit overrides while retiring name generation. */
export function stripRemovedSettings(input: PseudoSettings): PseudoSettings;
export function stripRemovedSettings(input: StoredOutput): Partial<PseudoSettings>;
export function stripRemovedSettings(input: StoredOutput): Partial<PseudoSettings> {
  const { dates, amounts, pseudonymFallback, labelNames: _names, mode, perLabel, ...rest } = input;
  const settings: Partial<PseudoSettings> = { ...rest };
  if (mode) settings.mode = mode === "pseudonym" ? "indexed" : mode;
  if (!perLabel && mode !== "pseudonym") return settings;

  const fallback = pseudonymFallback === "indexed" || pseudonymFallback === "redact" ? pseudonymFallback : "label";
  const overrides: PseudoSettings["perLabel"] = {};
  for (const label of PII_LABELS) {
    const previous = perLabel?.[label];
    // The old shift and scale switches took precedence over the default keep for generic dates and amounts.
    const transformed =
      mode === "pseudonym" &&
      (!previous || previous === "keep") &&
      ((label === "DATE_TIME" && dates?.shift) || (label === "FINANCIAL_AMOUNT" && amounts?.mode === "scale"));
    if (!transformed && previous !== "pseudonym" && (previous || mode !== "pseudonym")) {
      if (previous) overrides[label] = previous;
      continue;
    }
    if (label === "FINANCIAL_AMOUNT" && (!amounts?.mode || amounts.mode === "keep")) overrides[label] = "keep";
    else if (!previous && !transformed && (label === "PERSON_ROLE_OR_TITLE" || label === "DATE_TIME"))
      overrides[label] = "keep";
    // An unparseable date or amount also used the fallback. Preserve it for the entire category.
    else if (
      LEGACY_MASKED_LABELS.has(label) ||
      label === "DATE_OF_BIRTH" ||
      label === "DATE_TIME" ||
      label === "FINANCIAL_AMOUNT"
    )
      overrides[label] = fallback;
    else if (previous === "pseudonym") overrides[label] = "indexed";
  }
  settings.perLabel = overrides;
  return settings;
}

export const DEFAULT_SETTINGS: Readonly<PseudoSettings> = Object.freeze({
  mode: "indexed",
  perLabel: { DATE_TIME: "keep", FINANCIAL_AMOUNT: "keep", PERSON_ROLE_OR_TITLE: "keep" },
  redact: { char: "█", preserveLength: true, fixedLength: 6, keepWhitespace: true },
  labelTemplate: "[{label}]",
  indexedTemplate: "[{label}_{n}]",
}) as PseudoSettings;

export function makeSettings(partial: StoredOutput = {}): PseudoSettings {
  const d = DEFAULT_SETTINGS;
  const p = stripRemovedSettings(partial);
  return { ...d, ...p, perLabel: { ...d.perLabel, ...p.perLabel }, redact: { ...d.redact, ...p.redact } };
}

export function actionFor(label: PiiLabel, s: PseudoSettings): LabelAction {
  return s.perLabel[label] ?? s.mode;
}

export function redactText(text: string, s: PseudoSettings): string {
  if (!s.redact.preserveLength) return s.redact.char.repeat(s.redact.fixedLength);
  return s.redact.keepWhitespace ? text.replace(/\S/gu, s.redact.char) : s.redact.char.repeat([...text].length);
}

/** Label / indexed placeholder: the template with "{label}" = the label id ("[PERSON_NAME]", "[PERSON_NAME_3]"). */
export function labelText(label: PiiLabel, s: PseudoSettings, n?: number): string {
  return (n === undefined ? s.labelTemplate : s.indexedTemplate)
    .replace("{label}", label)
    .replace("{n}", String(n ?? ""));
}

/** Entity data a replacement needs (ResolvedEntity / Entity satisfy it). */
export interface PolicyEntity {
  index?: number;
  ignored?: boolean;
}

export interface RenderContext {
  text: string;
  label: PiiLabel;
  entity?: PolicyEntity;
}

export function renderReplacement(ctx: RenderContext, s: PseudoSettings): string | null {
  if (ctx.entity?.ignored) return null;
  const action = actionFor(ctx.label, s);
  switch (action) {
    case "keep":
      return null;
    case "redact":
      return redactText(ctx.text, s);
    case "label":
      return labelText(ctx.label, s);
    case "indexed":
      return labelText(ctx.label, s, ctx.entity?.index ?? 0);
  }
}
