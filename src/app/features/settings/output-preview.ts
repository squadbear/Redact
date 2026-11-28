// Pure helpers for the output settings (unit-tested; no services import).

import { labelText, type PseudoSettings, redactText } from "@/core/pseudo/policy";
import type { OutputMode } from "@/core/types";

export const MODE_NAME: Record<OutputMode, string> = {
  pseudonym: "Pseudonym",
  indexed: "Indexed",
  label: "Label",
  redact: "Redact",
};

/** Output modes in the order the UI offers them (default first). */
export const MODE_ORDER: readonly OutputMode[] = ["indexed", "pseudonym", "label", "redact"];

/** One-line helper per mode, with the placeholders the current settings produce. */
export function modeHint(mode: OutputMode, s: PseudoSettings): string {
  switch (mode) {
    case "indexed":
      return `${labelText("PERSON_NAME", s, 1)} — consistent token per person/company across all files`;
    case "pseudonym":
      return "Realistic stand-ins, grammatically inflected";
    case "label":
      return `${labelText("PERSON_NAME", s)} — type only`;
    case "redact":
      return `${s.redact.char.repeat(5)} / black boxes — irreversible`;
  }
}

export const SAMPLE = "Jan Kowalski";

/** What "Jan Kowalski" becomes with the current settings. */
export function samplePreview(mode: OutputMode, s: PseudoSettings): string {
  switch (mode) {
    case "pseudonym":
      return "Adam Nowak";
    case "indexed":
      return labelText("PERSON_NAME", s, 1);
    case "label":
      return labelText("PERSON_NAME", s);
    case "redact":
      return redactText(SAMPLE, s);
  }
}
