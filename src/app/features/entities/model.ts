// Entities tab view model: grouping, filtering, row flattening (for the virtualizer) and replacement previews.

import { actionFor, labelText, NO_SURROGATE, type PseudoSettings, redactText } from "@/core/pseudo/policy";
import { LABEL_GROUP, type LabelGroup, type PiiLabel } from "@/core/types";

export interface EntityLike {
  id: string;
  label: PiiLabel;
  canonical: string;
  variants: string[];
  pseudonym: string;
  index: number;
  mentionCount: number;
  docCount: number;
  ignored?: boolean;
}

export interface EntityGroup<E extends EntityLike> {
  group: LabelGroup;
  entities: E[];
  mentions: number;
}

const fold = (s: string) => s.toLocaleLowerCase("pl").normalize("NFD").replace(/\p{M}/gu, "");

/** Case/diacritics-insensitive filter over canonical, variants, pseudonym and label id. */
export function entityMatches(e: EntityLike, query: string): boolean {
  const q = fold(query.trim());
  if (!q) return true;
  if (fold(e.canonical).includes(q) || fold(e.pseudonym).includes(q) || e.label.toLowerCase().includes(q)) return true;
  return e.variants.some((v) => fold(v).includes(q));
}

export function groupEntities<E extends EntityLike>(
  entities: readonly E[],
  query: string,
  order: readonly LabelGroup[],
): EntityGroup<E>[] {
  const by = new Map<LabelGroup, E[]>();
  for (const e of entities) {
    if (!entityMatches(e, query)) continue;
    const g = LABEL_GROUP[e.label] ?? "other";
    let arr = by.get(g);
    if (!arr) by.set(g, (arr = []));
    arr.push(e);
  }
  const out: EntityGroup<E>[] = [];
  for (const g of order) {
    const arr = by.get(g);
    if (!arr?.length) continue;
    arr.sort(
      (a, b) =>
        b.mentionCount - a.mentionCount || b.docCount - a.docCount || a.canonical.localeCompare(b.canonical, "pl"),
    );
    out.push({ group: g, entities: arr, mentions: arr.reduce((n, e) => n + e.mentionCount, 0) });
  }
  return out;
}

export type EntityRow<E extends EntityLike> =
  | { kind: "group"; key: string; group: LabelGroup; count: number; mentions: number; collapsed: boolean }
  | { kind: "entity"; key: string; entity: E; expanded: boolean };

/** Flattens groups into virtual-list rows (group headers + entity rows; collapsed groups contribute only a header). */
export function flattenRows<E extends EntityLike>(
  groups: readonly EntityGroup<E>[],
  collapsed: ReadonlySet<LabelGroup>,
  expandedId?: string,
): EntityRow<E>[] {
  const rows: EntityRow<E>[] = [];
  for (const g of groups) {
    const isCollapsed = collapsed.has(g.group);
    rows.push({
      kind: "group",
      key: `g:${g.group}`,
      group: g.group,
      count: g.entities.length,
      mentions: g.mentions,
      collapsed: isCollapsed,
    });
    if (isCollapsed) continue;
    for (const e of g.entities) rows.push({ kind: "entity", key: e.id, entity: e, expanded: e.id === expandedId });
  }
  return rows;
}

/** Ids between two entity rows (inclusive), in row order — for shift-click range selection. */
export function rangeIds<E extends EntityLike>(rows: readonly EntityRow<E>[], fromId: string, toId: string): string[] {
  const ids = rows.flatMap((r) => (r.kind === "entity" ? [r.entity.id] : []));
  const a = ids.indexOf(fromId),
    b = ids.indexOf(toId);
  if (a < 0 || b < 0) return [toId];
  const [s, e] = a <= b ? [a, b] : [b, a];
  return ids.slice(s, e + 1);
}

export interface ReplacementPreview {
  /** Text the entity is replaced with in exports ("Adam Nowak", "[PERSON_NAME_3]", "█████"), or null when kept. */
  text: string | null;
  /** The entity's pseudonym is what gets used (so editing it changes the output). */
  editable: boolean;
}

/** What the export will put in place of the entity's canonical form, under the project's output settings. */
export function replacementPreview(e: EntityLike, s: PseudoSettings): ReplacementPreview {
  if (e.ignored) return { text: null, editable: false };
  const action = actionFor(e.label, s);
  switch (action) {
    case "keep":
      return { text: null, editable: false };
    case "redact":
      return { text: redactText(e.canonical, s), editable: false };
    case "label":
      return { text: labelText(e.label, s), editable: false };
    case "indexed":
      return { text: labelText(e.label, s, e.index), editable: false };
    case "pseudonym": {
      const fb = s.pseudonymFallback;
      const fallback =
        fb === "redact" ? redactText(e.canonical, s) : labelText(e.label, s, fb === "indexed" ? e.index : undefined);
      if (NO_SURROGATE.has(e.label)) return { text: fallback, editable: false };
      // Dates / amounts are computed per mention (shift / scale), not from the entity pseudonym.
      if (COMPUTED.has(e.label)) return { text: e.pseudonym || fallback, editable: false };
      return { text: e.pseudonym || fallback, editable: true };
    }
  }
}

const COMPUTED: ReadonlySet<PiiLabel> = new Set<PiiLabel>(["DATE_TIME", "DATE_OF_BIRTH", "FINANCIAL_AMOUNT"]);
