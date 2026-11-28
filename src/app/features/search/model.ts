// Search tab view model: grouping hits by document, stable hit keys and query heuristics.
import type { PiiLabel } from "@/core/types";

export interface HitLike {
  docId: string;
  start: number;
  end: number;
  overlaps: string[];
}

export const hitKey = (h: { docId: string; start: number; end: number }) => `${h.docId}:${h.start}:${h.end}`;

export interface HitGroup<H extends HitLike> {
  docId: string;
  hits: H[];
  unmarked: number;
}

/** Groups hits by document in first-seen order; hits inside a group sorted by offset. */
export function groupHits<H extends HitLike>(hits: readonly H[]): HitGroup<H>[] {
  const by = new Map<string, H[]>();
  for (const h of hits) {
    let arr = by.get(h.docId);
    if (!arr) by.set(h.docId, (arr = []));
    arr.push(h);
  }
  return [...by.entries()].map(([docId, hs]) => {
    hs.sort((a, b) => a.start - b.start);
    return { docId, hits: hs, unmarked: hs.filter((h) => !h.overlaps.length).length };
  });
}

/** Keys of hits that are not covered by an existing mention (the default selection). */
export function defaultSelection(hits: readonly HitLike[]): Set<string> {
  return new Set(hits.filter((h) => !h.overlaps.length).map(hitKey));
}

const NAME_LIKE = /^\p{Lu}[\p{Ll}'’-]+(?:\s+\p{Lu}[\p{Ll}'’-]+){0,3}$/u;
const PERSONISH: ReadonlySet<PiiLabel> = new Set<PiiLabel>([
  "PERSON_NAME",
  "PERSON_ALIAS",
  "ORGANIZATION_NAME",
  "LOCATION",
  "PROPER_NAME",
]);

/** Inflection-aware search makes sense for capitalized names ("Jan Kowalski" also finds "Jana Kowalskiego"). */
export function suggestMode(text: string, label?: PiiLabel): "literal" | "inflected" {
  const t = text.trim();
  if (label && !PERSONISH.has(label)) return "literal";
  return NAME_LIKE.test(t) ? "inflected" : "literal";
}

/** Validates a regex query; returns an error message or null. Uses the `u` flag like the search service. */
export function regexError(query: string, caseSensitive: boolean): string | null {
  try {
    new RegExp(query, caseSensitive ? "gu" : "giu");
    return null;
  } catch (e) {
    return e instanceof Error ? e.message.replace(/^Invalid regular expression: /, "") : "Invalid regular expression";
  }
}
