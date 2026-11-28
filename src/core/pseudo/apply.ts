// Apply replacements to a document's text. Pure and deterministic.
//
//   applyReplacements(text, mentions, render) → { output, replacements }
//
// Overlaps: mentions whose spans overlap (start < previous end) form a group; the group's region is the UNION of
// the spans (nothing of the original leaks) and its text comes from the DOMINANT mention: longest span, then source
// priority (manual > search > propagated > rule > model), then earliest start, then id. Adjacent spans (end ==
// start) stay separate replacements. Rejected mentions and mentions whose render returns null (kept) are skipped;
// when the dominant mention is kept, the next one in dominance order that is replaced takes over the group.
// Every replacement carries original offsets AND output offsets (for highlighting in the viewer).

import type { MentionSource, MentionStatus, PiiLabel } from "../types.ts";
import { type PolicyEntity, type PseudoSettings, renderReplacement } from "./policy.ts";
import type { PseudonymRegistry } from "./surrogates.ts";

export interface ApplyMention {
  id?: string;
  start: number;
  end: number;
  label: PiiLabel;
  entityId?: string;
  source?: MentionSource;
  status?: MentionStatus;
}

export interface Replacement {
  start: number;
  end: number;
  outStart: number;
  outEnd: number;
  replacement: string;
  label: PiiLabel;
  entityId?: string;
  /** All mentions merged into this region (overlap group), dominant first. */
  mentionIds: string[];
}

export interface ApplyResult {
  output: string;
  replacements: Replacement[];
}

/** Render callback: replacement text for a mention or null to keep the original. `before` = ≈40 chars of context. */
export type RenderFn = (m: ApplyMention, original: string, before: string) => string | null;

const SOURCE_RANK: Record<MentionSource, number> = { manual: 5, search: 4, propagated: 3, rule: 2, model: 1 };

function dominates(a: ApplyMention, b: ApplyMention): boolean {
  const la = a.end - a.start,
    lb = b.end - b.start;
  if (la !== lb) return la > lb;
  const sa = SOURCE_RANK[a.source ?? "model"],
    sb = SOURCE_RANK[b.source ?? "model"];
  if (sa !== sb) return sa > sb;
  if (a.start !== b.start) return a.start < b.start;
  return (a.id ?? "") < (b.id ?? "");
}

export function applyReplacements(text: string, mentions: readonly ApplyMention[], render: RenderFn): ApplyResult {
  const ms = mentions
    .filter((m) => m.status !== "rejected" && m.end > m.start && m.start >= 0 && m.end <= text.length)
    .slice()
    .sort((a, b) => a.start - b.start || b.end - a.end || (a.id ?? "").localeCompare(b.id ?? ""));
  // group overlapping spans
  const groups: ApplyMention[][] = [];
  let cur: ApplyMention[] = [];
  let curEnd = -1;
  for (const m of ms) {
    if (cur.length && m.start < curEnd) {
      cur.push(m);
      curEnd = Math.max(curEnd, m.end);
    } else {
      if (cur.length) groups.push(cur);
      cur = [m];
      curEnd = m.end;
    }
  }
  if (cur.length) groups.push(cur);

  const parts: string[] = [];
  const replacements: Replacement[] = [];
  let pos = 0,
    outPos = 0;
  for (const g0 of groups) {
    // members in dominance order; the dominant is the first one that is actually replaced (not kept)
    const order = g0.slice().sort((a, b) => (dominates(a, b) ? -1 : dominates(b, a) ? 1 : 0));
    const rendered = order.map((m) =>
      render(m, text.slice(m.start, m.end), text.slice(Math.max(0, m.start - 40), m.start)),
    );
    const di = rendered.findIndex((r) => r !== null);
    if (di < 0) continue;
    const dom = order[di];
    const rep = rendered[di]!;
    const g = order.filter((_, i) => rendered[i] !== null);
    const start = Math.min(...g.map((m) => m.start));
    const end = Math.max(...g.map((m) => m.end));
    const keep = fixPreposition(text.slice(pos, start), rep);
    parts.push(keep, rep);
    outPos += keep.length;
    replacements.push({
      start,
      end,
      outStart: outPos,
      outEnd: outPos + rep.length,
      replacement: rep,
      label: dom.label,
      entityId: dom.entityId,
      mentionIds: [dom, ...g.filter((m) => m !== dom)].map((m) => m.id ?? `${m.start}:${m.end}`),
    });
    outPos += rep.length;
    pos = end;
  }
  parts.push(text.slice(pos));
  return { output: parts.join(""), replacements };
}

/**
 * Polish vocalic prepositions: "w"/"we" and "z"/"ze" right before a replacement must agree with its first sounds
 * ("we Wrocławiu", "w Gdańsku", "ze Szczecina", "z Gdańska", "we wrześniu"). Only a standalone preposition directly
 * before the replacement is touched.
 */
export function fixPreposition(before: string, replacement: string): string {
  const m = /(^|[\s(„"])([wWzZ])([eE]?)(\s+)$/.exec(before);
  if (!m) return before;
  const p = m[2].toLowerCase();
  const head = replacement.toLowerCase();
  const VOWEL = /^[aąeęioóuy]/;
  let needE: boolean;
  if (p === "w")
    needE = /^[wf]/.test(head) && head.length > 1 && !VOWEL.test(head.slice(1)); // we Wrocławiu, w Wiśle
  else {
    const sib = /^(sz|rz|s|z|ś|ź|ż)/.exec(head); // ze Szczecina, z Szymonem
    needE = !!sib && head.length > sib[0].length && !VOWEL.test(head.slice(sib[0].length));
  }
  const hasE = m[3] !== "";
  if (needE === hasE) return before;
  const e = m[2] === m[2].toUpperCase() && m[3] === m[3].toUpperCase() && m[3] ? "E" : "e";
  return before.slice(0, m.index) + m[1] + m[2] + (needE ? e : "") + m[4];
}

/**
 * Convenience: replacements from resolved entities + settings (+ registry for pseudonym mode).
 * `entities` maps entityId → entity (ResolvedEntity / Entity with pseudonym fields).
 */
export function applyPolicy(
  text: string,
  mentions: readonly ApplyMention[],
  entities: ReadonlyMap<string, PolicyEntity>,
  settings: PseudoSettings,
  registry?: PseudonymRegistry,
): ApplyResult {
  return applyReplacements(text, mentions, (m, original, before) => {
    const entity = m.entityId ? entities.get(m.entityId) : undefined;
    if (entity?.pseudonymLocked && entity.pseudonym && settings.mode === "pseudonym" && !registry)
      return entity.pseudonym;
    return renderReplacement({ text: original, label: m.label, before, entity }, settings, registry);
  });
}
