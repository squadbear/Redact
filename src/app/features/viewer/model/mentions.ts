// Pure helpers over mention lists: visibility filtering, ordering, bucketing by page / paragraph ranges and
// navigation. Everything here is O(n log n) or better so 20k-mention documents stay cheap to re-derive.
import { LABEL_GROUP, type LabelGroup, type MentionStatus, type PiiLabel } from "@/core/types";

/** The subset of MentionRecord the viewer logic needs (keeps the helpers testable without the full record). */
export interface MentionLike {
  id: string;
  start: number;
  end: number;
  label: PiiLabel;
  status: MentionStatus;
}

export interface Range {
  start: number;
  end: number;
}

export interface VisibilityOptions {
  hiddenGroups: ReadonlySet<LabelGroup>;
  showRejected: boolean;
}

export function isMentionVisible(m: MentionLike, o: VisibilityOptions): boolean {
  if (m.status === "rejected" && !o.showRejected) return false;
  return !o.hiddenGroups.has(LABEL_GROUP[m.label] ?? "other");
}

export function compareMentions(a: MentionLike, b: MentionLike): number {
  return a.start - b.start || b.end - a.end;
}

/** Visible mentions sorted by start (longest first on ties). Returns a new array. */
export function visibleSorted<M extends MentionLike>(mentions: readonly M[], o: VisibilityOptions): M[] {
  const out: M[] = [];
  for (const m of mentions) if (isMentionVisible(m, o)) out.push(m);
  return out.sort(compareMentions);
}

/** Start offsets of the pages of a PDF document text (pages are joined with "\f"). */
export function pageStartsFromText(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf("\f"); i >= 0; i = text.indexOf("\f", i + 1)) starts.push(i + 1);
  return starts;
}

/** Page ranges [start, end) (excluding the "\f" separators). */
export function pageRangesFromText(text: string): Range[] {
  const starts = pageStartsFromText(text);
  return starts.map((s, i) => ({ start: s, end: i + 1 < starts.length ? starts[i + 1] - 1 : text.length }));
}

/** Index of the last range whose start <= offset (ranges sorted by start). -1 when before the first. */
export function rangeIndexAt(ranges: readonly Range[], offset: number): number {
  let lo = 0,
    hi = ranges.length - 1,
    ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid].start <= offset) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/** Same as rangeIndexAt for a plain array of start offsets. */
export function indexAtOffset(starts: readonly number[], offset: number): number {
  let lo = 0,
    hi = starts.length - 1,
    ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= offset) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/**
 * Buckets mentions into the ranges they overlap. `ranges` must be sorted by start and non-overlapping (pages,
 * paragraphs); a mention crossing range boundaries lands in every range it touches. Mentions keep their input order
 * inside a bucket. Returns a sparse map (ranges without mentions are absent).
 */
export function bucketByRanges<M extends Range>(mentions: readonly M[], ranges: readonly Range[]): Map<number, M[]> {
  const out = new Map<number, M[]>();
  if (!ranges.length) return out;
  for (const m of mentions) {
    // first range with end > m.start
    let lo = 0,
      hi = ranges.length - 1,
      first = ranges.length;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (ranges[mid].end > m.start) {
        first = mid;
        hi = mid - 1;
      } else lo = mid + 1;
    }
    for (let i = first; i < ranges.length && ranges[i].start < m.end; i++) {
      let arr = out.get(i);
      if (!arr) out.set(i, (arr = []));
      arr.push(m);
    }
  }
  return out;
}

/** Mentions overlapping [start, end) from a list sorted by start (binary search + bounded scan). */
export function mentionsOverlapping<M extends Range>(
  sorted: readonly M[],
  start: number,
  end: number,
  maxLen = 4096,
): M[] {
  // Any mention overlapping [start, end) has m.start < end and m.start > start - maxLen.
  let lo = 0,
    hi = sorted.length;
  const from = start - maxLen;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].start < from) lo = mid + 1;
    else hi = mid;
  }
  const out: M[] = [];
  for (let i = lo; i < sorted.length && sorted[i].start < end; i++) {
    const m = sorted[i];
    if (m.end > start) out.push(m);
  }
  return out;
}

/**
 * Next / previous mention for j/k navigation. With `currentId` the step is relative to that mention; otherwise
 * relative to `anchor` (e.g. the start of the visible area). Wraps around.
 */
export function stepMention<M extends MentionLike>(
  sorted: readonly M[],
  dir: 1 | -1,
  currentId?: string,
  anchor = 0,
): M | undefined {
  if (!sorted.length) return undefined;
  let idx = currentId ? sorted.findIndex((m) => m.id === currentId) : -1;
  if (idx < 0) {
    // first mention starting at/after anchor (dir 1) or last before anchor (dir -1)
    let lo = 0,
      hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid].start < anchor) lo = mid + 1;
      else hi = mid;
    }
    idx = dir === 1 ? lo : lo - 1;
    if (idx >= sorted.length) idx = 0;
    if (idx < 0) idx = sorted.length - 1;
    return sorted[idx];
  }
  return sorted[(idx + dir + sorted.length) % sorted.length];
}

const STATUS_PRIORITY: Record<MentionStatus, number> = { accepted: 3, auto: 2, suggested: 1, rejected: 0 };

/** Which of several overlapping mentions is drawn on top / gets the click: applied before hints, shorter first. */
export function primaryMention<M extends MentionLike>(ms: readonly M[]): M | undefined {
  let best: M | undefined;
  for (const m of ms) {
    if (!best) {
      best = m;
      continue;
    }
    const pa = STATUS_PRIORITY[m.status],
      pb = STATUS_PRIORITY[best.status];
    if (pa > pb || (pa === pb && m.end - m.start < best.end - best.start)) best = m;
  }
  return best;
}

/** Most frequent labels among mentions (for the selection toolbar quick buttons), padded with `fallback`. */
export function topLabels(
  mentions: readonly { label: PiiLabel; status: MentionStatus }[],
  n: number,
  fallback: readonly PiiLabel[],
): PiiLabel[] {
  const counts = new Map<PiiLabel, number>();
  for (const m of mentions) if (m.status !== "rejected") counts.set(m.label, (counts.get(m.label) ?? 0) + 1);
  const out = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([l]) => l)
    .slice(0, n);
  for (const l of fallback) {
    if (out.length >= n) break;
    if (!out.includes(l)) out.push(l);
  }
  return out;
}
