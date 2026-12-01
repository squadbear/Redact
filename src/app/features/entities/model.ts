// Entities tab view model: grouping, filtering, row flattening (for the virtualizer) and replacement previews.

import { type PseudoSettings, renderReplacement } from "@/core/pseudo/policy";
import { LABEL_GROUP, type LabelGroup, type PiiLabel } from "@/core/types";

export interface EntityLike {
  id: string;
  label: PiiLabel;
  canonical: string;
  variants: string[];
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

/** Case/diacritics-insensitive filter over canonical, variants and label id. */
export function entityMatches(e: EntityLike, query: string): boolean {
  const q = fold(query.trim());
  if (!q) return true;
  if (fold(e.canonical).includes(q) || e.label.toLowerCase().includes(q)) return true;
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

/** What the export will put in place of the entity's canonical form, under the project's output settings. */
export function replacementPreview(e: EntityLike, s: PseudoSettings): string | null {
  return renderReplacement({ text: e.canonical, label: e.label, entity: e }, s);
}
