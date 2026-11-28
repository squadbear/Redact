// Human-readable descriptions of mention provenance for tooltips and popovers.
import type { MentionSource, MentionStatus } from "@/core/types";

export const STATUS_TEXT: Record<MentionStatus, string> = {
  auto: "Detected",
  accepted: "Accepted",
  suggested: "Suggested — not applied until accepted",
  rejected: "Not PII (kept in output)",
};

export function sourceText(source: MentionSource, score?: number, rule?: string): string {
  switch (source) {
    case "model":
      return score !== undefined ? `Model · ${Math.round(score * 100)}% confidence` : "Model";
    case "rule":
      return rule ? `Rule · ${rule}` : "Pattern rule";
    case "propagated":
      return "Propagated from another occurrence";
    case "manual":
      return "Marked manually";
    case "search":
      return "Marked from search";
  }
}

const LINK_REASON_TEXT: Record<string, string> = {
  new: "First occurrence of this entity",
  exact: "Same text as other mentions",
  canonical: "Matches the entity's canonical form",
  "org-legal-form": "Same organization, different legal form",
  "org-inflection": "Same organization, inflected form",
  address: "Same address",
  "address-partial": "Partial address match",
  "person-full": "Full name match",
  "person-inflected": "Inflected form of the name",
  "person-initial": "Initial + surname",
  "person-upgrade": "Upgraded to the full name",
  "person-surname-doc": "Surname only — person from this document",
  "person-surname-project": "Surname only — person from another document",
  "person-first-doc": "First name only — person from this document",
  "person-first-project": "First name only — person from another document",
  ambiguous: "Ambiguous — several people match",
  manual: "Linked manually",
};

export function linkReasonText(reason?: string, confidence?: number): string | undefined {
  if (!reason) return undefined;
  const t = LINK_REASON_TEXT[reason] ?? reason;
  return confidence !== undefined && confidence < 1 ? `${t} (${Math.round(confidence * 100)}%)` : t;
}
