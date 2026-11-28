// Splits a text range into renderable inline pieces: plain runs (with formatting flags) and mention marks. Overlapping
// mentions are flattened: each character belongs to its primary mention (see primaryMention), consecutive characters
// of the same mention form one mark, and a mark keeps its formatting sub-runs so bold/italic survive inside it.
import { type MentionLike, primaryMention } from "./mentions";

export interface RunFmt {
  start: number;
  end: number;
  f: number;
}
export interface InlinePart {
  start: number;
  end: number;
  f: number;
}

export type InlineNode<M extends MentionLike = MentionLike> =
  | { kind: "text"; start: number; end: number; f: number }
  | {
      kind: "mark";
      start: number;
      end: number;
      mention: M;
      parts: InlinePart[];
      /** This piece contains the mention's first character (preview mode prints the replacement only once). */
      head: boolean;
    };

/**
 * @param runs formatting runs sorted by start (may leave gaps = no formatting)
 * @param mentions mentions overlapping [start, end) (any order)
 */
export function buildInline<M extends MentionLike>(
  start: number,
  end: number,
  runs: readonly RunFmt[] | undefined,
  mentions: readonly M[],
): InlineNode<M>[] {
  if (end <= start) return [];
  const cuts = new Set<number>([start, end]);
  const rs = runs ?? [];
  for (const r of rs) {
    if (r.end <= start || r.start >= end) continue;
    if (r.start > start) cuts.add(r.start);
    if (r.end < end) cuts.add(r.end);
  }
  const ms = mentions.filter((m) => m.end > start && m.start < end);
  for (const m of ms) {
    if (m.start > start) cuts.add(m.start);
    if (m.end < end) cuts.add(m.end);
  }
  const points = [...cuts].sort((a, b) => a - b);

  const out: InlineNode<M>[] = [];
  let ri = 0;
  const fmtAt = (pos: number): number => {
    while (ri < rs.length && rs[ri].end <= pos) ri++;
    const r = rs[ri];
    return r && r.start <= pos && r.end > pos ? r.f : 0;
  };

  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i],
      b = points[i + 1];
    const f = fmtAt(a);
    const covering = ms.length ? ms.filter((m) => m.start <= a && m.end > a) : [];
    const m = covering.length ? primaryMention(covering) : undefined;
    const last = out[out.length - 1];
    if (!m) {
      if (last && last.kind === "text" && last.f === f && last.end === a) last.end = b;
      else out.push({ kind: "text", start: a, end: b, f });
      continue;
    }
    if (last && last.kind === "mark" && last.mention === m && last.end === a) {
      last.end = b;
      const lp = last.parts[last.parts.length - 1];
      if (lp.f === f && lp.end === a) lp.end = b;
      else last.parts.push({ start: a, end: b, f });
    } else {
      out.push({ kind: "mark", start: a, end: b, mention: m, parts: [{ start: a, end: b, f }], head: a <= m.start });
    }
  }
  return out;
}

/**
 * [start, end) cut at the given sorted, non-overlapping ranges: pieces inside a range are `covered` (text under an area
 * box, added for area redaction), the others are not. Empty pieces are left out.
 */
export function splitByRanges(
  start: number,
  end: number,
  ranges: ReadonlyArray<readonly [number, number]>,
): Array<{ start: number; end: number; covered: boolean }> {
  const out: Array<{ start: number; end: number; covered: boolean }> = [];
  let pos = start;
  for (const [s, e] of ranges) {
    if (e <= pos) continue;
    if (s >= end) break;
    const a = Math.max(s, pos),
      b = Math.min(e, end);
    if (a > pos) out.push({ start: pos, end: a, covered: false });
    out.push({ start: a, end: b, covered: true });
    pos = b;
  }
  if (pos < end) out.push({ start: pos, end, covered: false });
  return out;
}
