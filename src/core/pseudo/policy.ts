// Output policy: which replacement each mention gets.
//
//   mode "redact"    → "████████" (same length by default, whitespace/newlines kept so layout survives)
//   mode "label"     → "[PERSON_NAME]"        (labelTemplate; "{label}" is the label id)
//   mode "indexed"   → "[PERSON_NAME_3]"      (entity.index: stable per entity across the project)
//   mode "pseudonym" → realistic surrogate    (PseudonymRegistry; labels without a realistic surrogate fall back)
//   "keep"           → original text (per-label opt-out, e.g. generic dates/amounts)
//
// Dates: optional consistent shift per project (same offset for every date → intervals kept, optional weekday
// preservation). Amounts: optional consistent scaling. Both are deterministic from the project secret.

import { formatAmount, formatDate, parseAmount, parseDate, shiftDate } from "../resolve/values.ts";
import type { OutputMode, PiiLabel } from "../types.ts";
import { rngFor } from "./prng.ts";
import type { PseudonymRegistry, SurrogateSubject } from "./surrogates.ts";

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
  dates: { shift: boolean; minDays: number; maxDays: number; keepWeekday: boolean };
  amounts: { mode: "keep" | "scale" | "mask"; minFactor: number; maxFactor: number };
  /** Used in "pseudonym" mode for labels without a realistic surrogate (health data, secrets...). */
  pseudonymFallback: "label" | "indexed" | "redact";
}

/** Labels that never get a realistic surrogate (masked with `pseudonymFallback`). */
export const NO_SURROGATE: ReadonlySet<PiiLabel> = new Set<PiiLabel>([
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

/**
 * Keys older builds stored in the output settings that no longer exist: `labelNames` (Polish label names, removed).
 * Stored collections may still have them: readers ignore them (makeSettings, stripRemovedSettings) and the next
 * settings write drops them (src/services/project.ts mergeSettings).
 */
const REMOVED_SETTINGS_KEYS: readonly string[] = ["labelNames"];

/** Stored output settings without the keys that no longer exist. Never mutates; returns `s` when it has none. */
export function stripRemovedSettings<T extends object>(s: T): T {
  if (!s || !REMOVED_SETTINGS_KEYS.some((k) => Object.hasOwn(s, k))) return s;
  const out = { ...s } as Record<string, unknown>;
  for (const k of REMOVED_SETTINGS_KEYS) delete out[k];
  return out as T;
}

/**
 * Default output of a new collection: "indexed" ("[PERSON_NAME_1]", one token per entity, consistent across every
 * document of the collection). Realistic surrogates stay available as mode "pseudonym". Until v3 of the app DB the
 * default was "pseudonym"; src/services/db.ts migrates projects that still had the untouched old default.
 */
export const DEFAULT_SETTINGS: Readonly<PseudoSettings> = Object.freeze({
  mode: "indexed",
  perLabel: { DATE_TIME: "keep", FINANCIAL_AMOUNT: "keep", PERSON_ROLE_OR_TITLE: "keep" },
  redact: { char: "█", preserveLength: true, fixedLength: 6, keepWhitespace: true },
  labelTemplate: "[{label}]",
  indexedTemplate: "[{label}_{n}]",
  dates: { shift: false, minDays: 30, maxDays: 365, keepWeekday: true },
  amounts: { mode: "keep", minFactor: 0.6, maxFactor: 1.4 },
  pseudonymFallback: "label",
}) as PseudoSettings;

/** Merge partial or stored settings over the defaults (nested objects one level deep; removed keys dropped). */
export function makeSettings(partial: Partial<PseudoSettings> = {}): PseudoSettings {
  const d = DEFAULT_SETTINGS;
  const p = stripRemovedSettings(partial);
  return {
    ...d,
    ...p,
    perLabel: { ...d.perLabel, ...p.perLabel },
    redact: { ...d.redact, ...p.redact },
    dates: { ...d.dates, ...p.dates },
    amounts: { ...d.amounts, ...p.amounts },
  };
}

/** Effective action for a label. Dates/amounts follow their own options in pseudonym mode. */
export function actionFor(label: PiiLabel, s: PseudoSettings): LabelAction {
  const o = s.perLabel[label];
  if (label === "DATE_TIME" && s.dates.shift && s.mode === "pseudonym" && (o === undefined || o === "keep"))
    return "pseudonym";
  if (
    label === "FINANCIAL_AMOUNT" &&
    s.mode === "pseudonym" &&
    s.amounts.mode === "scale" &&
    (o === undefined || o === "keep")
  )
    return "pseudonym";
  return o ?? s.mode;
}

/** Project-wide date offset in days (deterministic, |offset| in [minDays, maxDays], multiple of 7 if keepWeekday). */
export function dateShiftDays(secret: string, s: PseudoSettings): number {
  const rng = rngFor(secret, "date-shift");
  let d = rng.int(s.dates.minDays, s.dates.maxDays);
  if (s.dates.keepWeekday) d = Math.max(7, Math.round(d / 7) * 7);
  return rng.chance(0.5) ? -d : d;
}

/** Project-wide amount factor (deterministic). */
export function amountFactor(secret: string, s: PseudoSettings): number {
  const rng = rngFor(secret, "amount-factor");
  return Math.round((s.amounts.minFactor + rng.float() * (s.amounts.maxFactor - s.amounts.minFactor)) * 1000) / 1000;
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
export interface PolicyEntity extends SurrogateSubject {
  index?: number;
  pseudonym?: string;
  pseudonymLocked?: boolean;
  ignored?: boolean;
}

export interface RenderContext {
  text: string;
  label: PiiLabel;
  before?: string;
  entity?: PolicyEntity;
}

/**
 * Replacement for one mention, or null to keep the original. Requires a registry for "pseudonym" mode; the
 * project secret must be the registry's.
 */
export function renderReplacement(ctx: RenderContext, s: PseudoSettings, registry?: PseudonymRegistry): string | null {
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
    case "pseudonym":
      return pseudonymFor(ctx, s, registry);
  }
}

function fallback(ctx: RenderContext, s: PseudoSettings): string {
  return s.pseudonymFallback === "redact"
    ? redactText(ctx.text, s)
    : labelText(ctx.label, s, s.pseudonymFallback === "indexed" ? (ctx.entity?.index ?? 0) : undefined);
}

function pseudonymFor(ctx: RenderContext, s: PseudoSettings, reg?: PseudonymRegistry): string {
  const secret = reg?.opts.projectSecret ?? "";
  if (ctx.label === "DATE_TIME" || ctx.label === "DATE_OF_BIRTH") {
    if (!s.dates.shift) return fallback(ctx, s);
    const d = parseDate(ctx.text);
    return d ? formatDate(shiftDate(d, dateShiftDays(secret, s))) : fallback(ctx, s);
  }
  if (ctx.label === "FINANCIAL_AMOUNT") {
    if (s.amounts.mode !== "scale") return s.amounts.mode === "keep" ? ctx.text : fallback(ctx, s);
    const a = parseAmount(ctx.text);
    return a ? formatAmount(a.value * amountFactor(secret, s), a) : fallback(ctx, s);
  }
  if (NO_SURROGATE.has(ctx.label) || !reg || !ctx.entity) return fallback(ctx, s);
  return reg.render(ctx.entity, ctx.text, ctx.before);
}
