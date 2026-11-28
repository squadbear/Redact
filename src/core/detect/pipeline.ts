// Per-segment detection pipeline (research/accuracy.md, "Recommendations for the app"):
//
//   model spans ──▶ DATE_TIME after "ur." / "born" ──▶ DATE_OF_BIRTH
//               └─▶ mergeSpans(model, detectRules(text), { suppress: findNonPersonalRanges(text) })
//                   (role-word filter, citation / public-body suppression, checksum-validated rules win)
//   + health / criminal keyword phrases (sensitive.ts) as review-only suggestions
//
// Measured on the synthetic corpus: core recall 69.7% (model) -> 90.7% (+rules) at 99.8% span precision. Project-wide
// propagation (the remaining +6.8 pts) runs later in the services layer, across documents.
//
// Pure TS: runs in the inference worker after the model and on cache hits (the cache stores model spans only).

import type { DetectedSpan } from "../../services/contracts";
import type { PiiLabel, Span } from "../types";
import { detectRules, findNonPersonalRanges, mergeSpansWithSource, type RuleId } from "./rules";
import { findSensitivePhrases } from "./sensitive";

/**
 * Version of the MODEL's span output (decoder.ts + window plan). Part of the inference cache key: bump it whenever
 * decoder.ts changes what it returns for the same logits.
 */
export const MODEL_OUTPUT_VERSION = "m1";
/**
 * Version of everything this module returns. Bump when rules.ts, sensitive.ts or this file change their output, so
 * stored documents can be flagged as "detected with an older pipeline".
 */
export const PIPELINE_VERSION = `${MODEL_OUTPUT_VERSION}.p1`;

export interface PipelineOptions {
  /** Run detectRules and merge (default true). */
  rules?: boolean;
  /** Drop model spans inside legal citations / public bodies (default true). */
  suppressNonPersonal?: boolean;
  /** Add health / criminal keyword phrases as suggestions (default true). */
  sensitiveKeywords?: boolean;
  /** Individual rules to switch off. */
  disableRules?: ReadonlyArray<RuleId>;
}

/** Labels the model predicts too unreliably to apply automatically (research: 0/36 phrases hit, 46 noise spans). */
const REVIEW_ONLY_MODEL_LABELS: ReadonlySet<PiiLabel> = new Set<PiiLabel>(["HEALTH_DATA", "CRIMINAL_OFFENCE_DATA"]);

/**
 * Birth-date context right in front of a date: "ur.", "urodzony/urodzona/urodzonego (dnia)", "urodz.", "data
 * urodzenia:", "born (on)", "date of birth:", "DOB", "geboren (am)", "geb.", "Geburtsdatum:", "né(e) (le)".
 */
const DOB_CONTEXT = new RegExp(
  "(?<![\\p{L}\\p{N}])(?:ur\\.|urodz\\p{L}*\\.?|data\\s+ur\\.|born|date\\s+of\\s+birth|dob|geboren|geb\\.|geburtsdatum|née?)" +
    "\\s*[:,.]?\\s*(?:(?:dnia|dn\\.|w\\s+dniu|on|the|am|le)\\s+)?$",
  "iu",
);

/** True if the text right before `start` (same line block, <= 40 chars) introduces a date of birth. */
export function isBirthDateContext(text: string, start: number): boolean {
  let w = text.slice(Math.max(0, start - 40), start);
  const bl = w.lastIndexOf("\n\n");
  if (bl >= 0) w = w.slice(bl + 2);
  return DOB_CONTEXT.test(w);
}

/** Model DATE_TIME spans introduced by a birth-date phrase become DATE_OF_BIRTH (research: 1 of 3 DOBs mistyped). */
export function mapDatesOfBirth<T extends Span>(text: string, spans: ReadonlyArray<T>): T[] {
  return spans.map((s) =>
    s.label === "DATE_TIME" && isBirthDateContext(text, s.start) ? { ...s, label: "DATE_OF_BIRTH" } : s,
  );
}

/**
 * Detected spans of one segment: merged model + rule spans (non-overlapping, sorted) plus suggestion spans
 * (`suggested: true`: keyword phrases and the model's HEALTH_DATA / CRIMINAL_OFFENCE_DATA spans). Suggestions do not
 * overlap the merged spans; the services layer stores them with MentionStatus "suggested".
 */
export function detectPipeline(
  text: string,
  modelSpans: ReadonlyArray<Span>,
  opts: PipelineOptions = {},
): DetectedSpan[] {
  const useRules = opts.rules ?? true;
  const suppressOn = opts.suppressNonPersonal ?? true;
  const keywordsOn = opts.sensitiveKeywords ?? true;
  const nonPersonal = suppressOn || keywordsOn ? findNonPersonalRanges(text) : [];
  const ruleSpans = useRules ? detectRules(text, { disable: opts.disableRules }) : [];
  const merged = mergeSpansWithSource(mapDatesOfBirth(text, modelSpans), ruleSpans, {
    suppress: suppressOn ? nonPersonal : [],
  });

  const applied: DetectedSpan[] = [];
  const modelSuggestions: DetectedSpan[] = [];
  for (const s of merged) {
    const d: DetectedSpan = { ...s };
    if (s.source === "model" && REVIEW_ONLY_MODEL_LABELS.has(s.label)) modelSuggestions.push({ ...d, suggested: true });
    else applied.push(d);
  }
  if (!keywordsOn) return [...applied, ...modelSuggestions].sort(byStart);

  const keywords = findSensitivePhrases(text, { avoid: applied, exclude: nonPersonal });
  const kept = modelSuggestions.filter((m) => !keywords.some((k) => m.start < k.end && k.start < m.end));
  return [...applied, ...kept, ...keywords].sort(byStart);
}

const byStart = (a: Span, b: Span): number => a.start - b.start || a.end - b.end;
