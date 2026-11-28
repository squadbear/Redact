// Keyword finder for special-category data the model does not detect (research/accuracy.md: the model touches
// 0 of 36 annotated health / criminal phrases): HEALTH_DATA and CRIMINAL_OFFENCE_DATA in Polish, English, German.
//
// Hits are REVIEW HINTS, not detections: every span returned here has `suggested: true` and rule
// "sensitive-keyword". The services layer stores them as MentionStatus "suggested", so they are never masked until
// the user accepts them. Precision is deliberately traded for recall here; the guards below only remove the
// frequent legal/contract false friends ("uzależnione od spełnienia warunku", "złamanie postanowień umowy",
// "Haftung", "ciąży na nim obowiązek", hospital names).
//
// A keyword is extended to the clause around it: back to the previous punctuation or subordinating conjunction
// ("że", "which", "dass"...), forward to the next punctuation, capped at MAX_BACK / MAX_FORWARD characters, and
// trimmed so it does not overlap spans that are already detected (e.g. the person's name before "był skazany").
//
// Pure TS: no DOM, no Node APIs.

import type { DetectedSpan } from "../../services/contracts";

export const SENSITIVE_RULE_ID = "sensitive-keyword";

type SensitiveLabel = "HEALTH_DATA" | "CRIMINAL_OFFENCE_DATA";

/** `\p{L}*` = any inflectional ending (Polish stems). Every pattern is matched at a word start, case-insensitively. */
const E = "\\p{L}*";

const HEALTH: readonly string[] = [
  // --- Polish
  `szpital${E}`,
  `hospitaliz${E}`,
  `leczeni${E}`,
  `leczon${E}`,
  `leczy${E}`,
  `wyleczon${E}`,
  `diagnoz${E}(?!\\s+(?:stanu|techniczn|tego|sytuacji|rynku|potrzeb))`,
  `zdiagnozowan${E}`,
  `zawał${E}`,
  `zawale`,
  `chorob${E}`,
  `chor(?:y|a|ego|ej|emu|ym|ych|zy|uje|ują|ował${E})`,
  `zachorowa${E}`,
  `schorzeni${E}`,
  `niepełnospraw${E}`,
  `inwalid${E}`,
  `ciąża`,
  `ciążę`,
  `ciążą`,
  `ciążow${E}`,
  `w\\s+ciąży`,
  `ciężarn${E}`,
  `poronieni${E}`,
  `uzależni${E}\\s+od\\s+(?:alkohol|narkoty|substancj|hazard|lek[óu]|opioid|nikotyn)${E}`,
  `alkoholizm${E}`,
  `narkomani${E}`,
  `terapi${E}`,
  `terapeut${E}`,
  `psychiatr${E}`,
  `depresj${E}`,
  `nowotw[oó]r${E}`,
  `onkolog${E}`,
  `cukrzyc${E}`,
  `padaczk${E}`,
  `epilep${E}`,
  `zapaleni${E}\\s+płuc`,
  `udar${E}\\s+mózgu`,
  `uraz${E}`,
  `złamani${E}\\s+(?:kości|nogi|ręki|kręgosłupa|żeber|żebra|obojczyka|miednicy|nadgarstka|szczęki|kostki)`,
  `wstrząśnieni${E}\\s+mózgu`,
  `rehabilitac${E}`,
  `zwolnieni${E}\\s+lekarsk${E}`,
  `zaświadczeni${E}\\s+lekarsk${E}`,
  `dokumentacj${E}\\s+medyczn${E}`,
  `niezdoln${E}\\s+do\\s+pracy`,
  `stan${E}\\s+zdrowia`,
  `zabieg${E}\\s+operacyjn${E}`,
  `operacj${E}\\s+(?:kolana|serca|biodra|kręgosłupa|oka|nogi|ręki|barku)`,
  `przyjmuj${E}\\s+leki`,
  `hiv`,
  // --- English
  `hospitali[sz]${E}`,
  `hospital${E}`,
  `diagnos(?:is|ed|es)`,
  `medical\\s+(?:treatment|condition|records?|history|certificate)`,
  `treated\\s+for`,
  `illness${E}`,
  `disease${E}`,
  `disabilit${E}`,
  `disabled`,
  `pregnan${E}`,
  `addict${E}`,
  `therap${E}`,
  `heart\\s+attack`,
  `cancer${E}`,
  `depression`,
  `sick\\s+leave`,
  `surgery`,
  `surgical`,
  `injur${E}`,
  `mental\\s+(?:health|illness|disorder)`,
  `diabet${E}`,
  // --- German
  `krankenhaus${E}`,
  `(?:ärztlich|medizinisch)${E}\\s+behandlung${E}`,
  `in\\s+behandlung`,
  `diagnose${E}`,
  `diagnostiziert${E}`,
  `krankheit${E}`,
  `erkrank${E}`,
  `krankgeschrieben${E}`,
  `krankschreibung${E}`,
  `arbeitsunfähig${E}`,
  `behinderung${E}`,
  `schwerbehindert${E}`,
  `schwanger${E}`,
  `(?:alkohol|drogen|spiel|tabletten)sucht${E}`,
  `(?:alkohol|drogen)abhängig${E}`,
  `herzinfarkt${E}`,
  `krebserkrank${E}`,
];

const CRIMINAL: readonly string[] = [
  // --- Polish
  `skazan${E}`,
  `skazując${E}`,
  `(?:nie)?karan${E}`,
  `(?:nie)?karaln${E}`,
  `krajow${E}\\s+rejestr${E}\\s+karn${E}`,
  `krk`,
  `przestęp${E}`,
  `wykroczeni${E}(?!\\s+poza)`,
  `oskarżon${E}`,
  `podejrzan${E}(?=\\s+o\\s)`,
  `zarzut${E}\\s+popełnienia`,
  `pozbawieni${E}\\s+wolności`,
  `(?:tymczasow${E}\\s+)?aresztowan${E}`,
  `areszt${E}\\s+(?:tymczasow|śledcz)${E}`,
  `tymczasow${E}\\s+areszt${E}`,
  `zakład${E}\\s+karn${E}`,
  `więzieni${E}`,
  `doz[oó]r${E}\\s+kurator${E}`,
  `kradzież${E}`,
  `oszustw${E}`,
  `przywłaszcz${E}`,
  `rozb[oó]j${E}`,
  `pobici${E}`,
  `stan${E}\\s+nietrzeźwości`,
  `postępowani${E}\\s+karn${E}`,
  // --- English
  `convict${E}`,
  `criminal\\s+(?:record|offen[cs]e|conviction|proceedings|charges?)${E}`,
  `sentenced`,
  `imprison${E}`,
  `prison${E}`,
  `arrested`,
  `charged\\s+with`,
  `probation`,
  `theft`,
  `burglary`,
  `assault${E}`,
  `on\\s+bail`,
  `(?:pleaded|found)\\s+guilty`,
  `offender${E}`,
  // --- German
  `verurteil${E}`,
  `vorbestraft${E}`,
  `strafregister${E}`,
  `bundeszentralregister${E}`,
  `führungszeugnis${E}`,
  `straftat${E}`,
  `freiheitsstrafe${E}`,
  `haftstrafe${E}`,
  `haft`,
  `inhaftiert${E}`,
  `gefängnis${E}`,
  `bewährung${E}`,
  `diebstahl${E}`,
  `betrug${E}`,
  `angeklagt${E}`,
  `körperverletzung${E}`,
  `strafverfahren${E}`,
];

/** Institution words that often head a proper name ("Mazowiecki Szpital Specjalistyczny", "St Mary's Hospital"). */
const INSTITUTION = /^(?:szpital|hospital|krankenhaus)/iu;

const build = (alts: readonly string[]): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${alts.join("|")})(?![\\p{L}\\p{N}])`, "giu");
const PATTERNS: ReadonlyArray<readonly [SensitiveLabel, RegExp]> = [
  ["HEALTH_DATA", build(HEALTH)],
  ["CRIMINAL_OFFENCE_DATA", build(CRIMINAL)],
];

/** Max characters the phrase extends before / after the keyword. */
const MAX_BACK = 40;
const MAX_FORWARD = 60;
/** Clause boundaries (both directions). A "." only counts when followed by whitespace (not "o.o.", "1.5"). */
const STOP_CHARS = new Set([...'\n\r\f\t;:!?()[]{}"„”“«»|•,']);
/** Words after which a new clause starts. */
const CLAUSE_OPENERS = new Set([
  "że",
  "iż",
  "gdyż",
  "ponieważ",
  "bo",
  "który",
  "która",
  "które",
  "którego",
  "której",
  "którym",
  "którzy",
  "gdy",
  "jeśli",
  "jeżeli",
  "a",
  "oraz",
  "lecz",
  "ale",
  "lub",
  "that",
  "which",
  "who",
  "whom",
  "because",
  "since",
  "whereas",
  "and",
  "but",
  "or",
  "dass",
  "weil",
  "welche",
  "welcher",
  "und",
  "aber",
  "oder",
]);
const EDGE_TRIM_LEAD = /^[\s\-–—,.;:'"„”“«»]+/u;
const EDGE_TRIM_TAIL = /[\s\-–—,;:'"„”“«»]+$/u;

const isUpper = (c: string): boolean => c !== c.toLowerCase() && c === c.toUpperCase();
const isWordChar = (c: string | undefined): boolean => !!c && /[\p{L}\p{N}]/u.test(c);
/** Clause boundary at text[i]: punctuation, a "." before whitespace, a spaced dash. */
function isStop(text: string, i: number): boolean {
  const c = text[i];
  if (STOP_CHARS.has(c)) return true;
  if (c === ".") return /\s/u.test(text[i + 1] ?? " ");
  if (c === "–" || c === "—") return text[i + 1] === " " || text[i - 1] === " ";
  return false;
}

export interface SensitiveOptions {
  /**
   * Spans already detected in this text (names, IDs...). A keyword inside one is ignored; the phrase is trimmed so it
   * does not overlap them.
   */
  avoid?: ReadonlyArray<{ start: number; end: number }>;
  /** Ranges where keywords are ignored, e.g. findNonPersonalRanges (statute titles, court names, registers). */
  exclude?: ReadonlyArray<readonly [number, number]>;
}

/**
 * Health / criminal-record phrases in `text`, as review-only spans (`suggested: true`, source "rule", rule
 * "sensitive-keyword", score 0.5), sorted by start and non-overlapping.
 */
export function findSensitivePhrases(text: string, opts: SensitiveOptions = {}): DetectedSpan[] {
  const avoid = [...(opts.avoid ?? [])].sort((a, b) => a.start - b.start);
  const exclude = opts.exclude ?? [];
  const hits: Array<{ start: number; end: number; label: SensitiveLabel }> = [];
  for (const [label, re] of PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const ks = m.index;
      const ke = ks + m[0].length;
      if (exclude.some(([a, b]) => ks >= a && ke <= b)) continue;
      if (avoid.some((s) => ks < s.end && s.start < ke)) continue;
      if (looksLikeProperName(text, ks, ke, m[0])) continue;
      const clause = extendToClause(text, ks, ke, avoid);
      if (clause) hits.push({ ...clause, label });
    }
  }
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: typeof hits = [];
  for (const h of hits) {
    const last = merged[merged.length - 1];
    if (last && h.start <= last.end) {
      last.end = Math.max(last.end, h.end);
      continue;
    }
    merged.push({ ...h });
  }
  return merged.map(({ start, end, label }) => ({
    start,
    end,
    label,
    text: text.slice(start, end),
    score: 0.5,
    source: "rule",
    rule: SENSITIVE_RULE_ID,
    suggested: true,
  }));
}

/**
 * "Mazowieckim Szpitalu Specjalistycznym", "St Mary's Hospital": a capitalized institution keyword next to another
 * capitalized word (other than a sentence-initial one) is part of a name, not a statement about a person.
 */
function looksLikeProperName(text: string, ks: number, ke: number, kw: string): boolean {
  if (!isUpper(kw[0]) || !INSTITUTION.test(kw)) return false;
  const prev = /(\p{L}+)[\s ]+$/u.exec(text.slice(Math.max(0, ks - 40), ks));
  const next = /^[\s ]+(\p{L}+)/u.exec(text.slice(ke, ke + 40));
  // German capitalizes every noun: only a capitalized neighbour that is not itself sentence-initial counts.
  const prevCap =
    !!prev && isUpper(prev[1][0]) && !/[.!?\n]\s*$/u.test(text.slice(Math.max(0, ks - 60), ks - prev[0].length));
  const nextCap = !!next && isUpper(next[1][0]) && !/^(?:ist|war|wurde|hat|is|was|has)$/iu.test(next[1]);
  return prevCap || nextCap;
}

/** The clause around [ks, ke): bounded by punctuation, clause-opening words, the caps and `avoid` spans. */
function extendToClause(
  text: string,
  ks: number,
  ke: number,
  avoid: ReadonlyArray<{ start: number; end: number }>,
): { start: number; end: number } | null {
  // backwards, word by word
  let start = ks;
  const minStart = Math.max(0, ks - MAX_BACK);
  for (let i = ks; i > minStart; ) {
    const j = i - 1;
    if (isStop(text, j)) break;
    if (!isWordChar(text[j])) {
      i = j;
      continue;
    }
    let ws = j;
    while (ws > 0 && isWordChar(text[ws - 1])) ws--;
    if (ws < minStart || CLAUSE_OPENERS.has(text.slice(ws, i).toLowerCase())) break;
    start = ws;
    i = ws;
  }
  // forwards
  let end = ke;
  const maxEnd = Math.min(text.length, ke + MAX_FORWARD);
  let i = ke;
  for (; i < maxEnd; i++) {
    if (isStop(text, i)) break;
    if (isWordChar(text[i])) end = i + 1;
  }
  if (i >= maxEnd && i < text.length && isWordChar(text[i])) {
    // cap reached inside a word: back off to the previous word end (never into the keyword)
    let we = end;
    while (we > ke && !/\s/u.test(text[we - 1])) we--;
    end = Math.max(ke, we);
  }
  // keep clear of spans that are already detected
  for (const s of avoid) {
    if (s.end <= ks && s.end > start) start = s.end;
    if (s.start >= ke && s.start < end) end = s.start;
  }
  let t = text.slice(start, end);
  const lead = t.length - t.replace(EDGE_TRIM_LEAD, "").length;
  t = t.slice(lead);
  const trail = t.length - t.replace(EDGE_TRIM_TAIL, "").length;
  start += lead;
  end -= trail;
  return end > start ? { start, end } : null;
}
