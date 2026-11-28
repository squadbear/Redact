// Review queue: everything that needs a human decision, in a stable order (most actionable first).
import type { MentionSource, MentionStatus, PiiLabel } from "@/core/types";

export const LOW_SCORE = 0.6;

export interface ReviewMention {
  id: string;
  docId: string;
  start: number;
  end: number;
  label: PiiLabel;
  text: string;
  status: MentionStatus;
  source: MentionSource;
  score?: number;
  entityId?: string;
  linkReason?: string;
  review?: string;
}

export interface ReviewEntity {
  id: string;
  label: PiiLabel;
  canonical: string;
  mentionCount: number;
  docCount: number;
  needsReview?: boolean;
  reviewReasons?: string[];
  ignored?: boolean;
}

export interface ReviewDoc {
  id: string;
  name: string;
  needsOcrPages?: number[];
  redactFullPages?: number[];
  metadata?: Array<{ field: string; value: string }>;
}

export type ReviewKind = "suggested" | "ambiguous" | "low-score" | "hint" | "entity" | "ocr" | "metadata";

export type ReviewItem =
  | {
      key: string;
      kind: "suggested" | "ambiguous" | "low-score" | "hint";
      group: string;
      mention: ReviewMention;
      reason: string;
    }
  | { key: string; kind: "entity"; group: string; entity: ReviewEntity; reason: string }
  | { key: string; kind: "ocr" | "metadata"; group: string; doc: ReviewDoc; reason: string };

export interface ReviewGroup {
  key: string;
  kind: ReviewKind;
  title: string;
  items: ReviewItem[];
  /** Mention ids that "accept all" / "reject all" apply to (mention kinds only). */
  mentionIds: string[];
}

const KIND_ORDER: ReviewKind[] = ["suggested", "ambiguous", "entity", "low-score", "hint", "ocr", "metadata"];

export interface QueueOptions {
  lowScore?: number;
  /** Item keys dismissed in this session (e.g. entities marked as reviewed when the service has no flag for it). */
  dismissed?: ReadonlySet<string>;
  labelName?: (l: PiiLabel) => string;
}

/** Builds review groups. Mentions already accepted or rejected never appear. */
export function buildReviewQueue(
  mentions: readonly ReviewMention[],
  entities: readonly ReviewEntity[],
  docs: readonly ReviewDoc[],
  o: QueueOptions = {},
): ReviewGroup[] {
  const low = o.lowScore ?? LOW_SCORE;
  const name = o.labelName ?? ((l: PiiLabel) => l);
  const groups = new Map<string, ReviewGroup>();
  const add = (gk: string, kind: ReviewKind, title: string, item: ReviewItem) => {
    if (o.dismissed?.has(item.key)) return;
    let g = groups.get(gk);
    if (!g) groups.set(gk, (g = { key: gk, kind, title, items: [], mentionIds: [] }));
    g.items.push(item);
    if ("mention" in item) g.mentionIds.push(item.mention.id);
  };

  for (const m of mentions) {
    const kind = mentionReviewKind(m, low);
    if (!kind) continue;
    if (kind === "suggested") {
      // Grouped by label only: review hints often carry per-mention detail (the matched keyword).
      const reason = m.review || `Suggested ${name(m.label)}`;
      const gk = `suggested:${m.label}`;
      add(gk, "suggested", `Suggested · ${name(m.label)}`, {
        key: `m:${m.id}`,
        kind: "suggested",
        group: gk,
        mention: m,
        reason,
      });
    } else if (kind === "ambiguous") {
      const gk = "ambiguous";
      add(gk, "ambiguous", "Ambiguous entity links", {
        key: `m:${m.id}`,
        kind: "ambiguous",
        group: gk,
        mention: m,
        reason: m.review || "Could belong to more than one entity",
      });
    } else if (kind === "low-score") {
      const gk = "low-score";
      add(gk, "low-score", "Low-confidence detections", {
        key: `m:${m.id}`,
        kind: "low-score",
        group: gk,
        mention: m,
        reason: `Model confidence ${Math.round((m.score ?? 0) * 100)}%`,
      });
    } else {
      const gk = "hint";
      add(gk, "hint", "Other review hints", {
        key: `m:${m.id}`,
        kind: "hint",
        group: gk,
        mention: m,
        reason: m.review ?? "",
      });
    }
  }
  for (const e of entities) {
    if (!e.needsReview || e.ignored) continue;
    add("entity", "entity", "Entities to check", {
      key: `e:${e.id}`,
      kind: "entity",
      group: "entity",
      entity: e,
      reason: e.reviewReasons?.join("; ") || "Needs review",
    });
  }
  for (const d of docs) {
    const ocr = (d.needsOcrPages ?? []).filter((p) => !(d.redactFullPages ?? []).includes(p));
    if (ocr.length)
      add("ocr", "ocr", "Scanned pages (no text layer)", {
        key: `ocr:${d.id}`,
        kind: "ocr",
        group: "ocr",
        doc: d,
        reason: `${ocr.length} page${ocr.length === 1 ? "" : "s"} without text — PII there is not detected`,
      });
    if (d.metadata?.length)
      add("metadata", "metadata", "Metadata with personal data", {
        key: `meta:${d.id}`,
        kind: "metadata",
        group: "metadata",
        doc: d,
        reason: `${d.metadata.length} metadata field${d.metadata.length === 1 ? "" : "s"} — removed on export`,
      });
  }

  const out = [...groups.values()];
  for (const g of out) {
    if (g.kind === "low-score") g.items.sort((a, b) => scoreOf(a) - scoreOf(b));
    else if (g.kind !== "entity" && g.kind !== "ocr" && g.kind !== "metadata") g.items.sort(byDocAndStart);
  }
  out.sort(
    (a, b) =>
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      b.items.length - a.items.length ||
      a.title.localeCompare(b.title),
  );
  return out;
}

/** Why a mention needs a decision, or undefined when it doesn't. The one rule shared by the queue and the count. */
function mentionReviewKind(
  m: ReviewMention,
  low: number,
): "suggested" | "ambiguous" | "low-score" | "hint" | undefined {
  if (m.status === "accepted" || m.status === "rejected") return undefined;
  if (m.status === "suggested") return "suggested";
  if (m.linkReason === "ambiguous") return "ambiguous";
  if (m.source === "model" && m.score !== undefined && m.score < low) return "low-score";
  if (m.review) return "hint";
  return undefined;
}

/**
 * Number of items buildReviewQueue would return, without building, grouping or sorting them. Used for the badges
 * while the Review tab is closed.
 */
export function countReviewQueue(
  mentions: readonly ReviewMention[],
  entities: readonly ReviewEntity[],
  docs: readonly ReviewDoc[],
  o: QueueOptions = {},
): number {
  const low = o.lowScore ?? LOW_SCORE;
  const dismissed = o.dismissed;
  let n = 0;
  for (const m of mentions) if (mentionReviewKind(m, low) && !dismissed?.has(`m:${m.id}`)) n++;
  for (const e of entities) if (e.needsReview && !e.ignored && !dismissed?.has(`e:${e.id}`)) n++;
  for (const d of docs) {
    if ((d.needsOcrPages ?? []).some((p) => !(d.redactFullPages ?? []).includes(p)) && !dismissed?.has(`ocr:${d.id}`))
      n++;
    if (d.metadata?.length && !dismissed?.has(`meta:${d.id}`)) n++;
  }
  return n;
}

function scoreOf(i: ReviewItem): number {
  return "mention" in i ? (i.mention.score ?? 1) : 1;
}

function byDocAndStart(a: ReviewItem, b: ReviewItem): number {
  if (!("mention" in a) || !("mention" in b)) return 0;
  return a.mention.docId < b.mention.docId
    ? -1
    : a.mention.docId > b.mention.docId
      ? 1
      : a.mention.start - b.mention.start;
}

export type QueueRow =
  | { kind: "header"; key: string; group: ReviewGroup }
  | { kind: "item"; key: string; item: ReviewItem; group: ReviewGroup };

/** Flat rows for the virtualized list (headers + items). Collapsed groups contribute only their header. */
export function flattenQueue(groups: readonly ReviewGroup[], collapsed: ReadonlySet<string>): QueueRow[] {
  const rows: QueueRow[] = [];
  for (const g of groups) {
    rows.push({ kind: "header", key: `h:${g.key}`, group: g });
    if (collapsed.has(g.key)) continue;
    for (const item of g.items) rows.push({ kind: "item", key: item.key, item, group: g });
  }
  return rows;
}
