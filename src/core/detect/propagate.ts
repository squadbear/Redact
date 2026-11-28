// Mention propagation: finds unmarked occurrences of known entity surface forms in a document ("find more" for the
// pipeline). Pure TS, no DOM.
//
//   propagate(text, existingRanges, forms, { block }) → PropagatedSpan[]   (new, non-overlapping, sorted by start)
//
// Three matchers share ONE tokenization of the text and run in a single pass over its tokens (cost ~ text size +
// matches, not forms × text):
//  - exact:  case-insensitive whole-word token sequences; separators compared after whitespace/quote/dash
//            normalization ("Alfa Logistics Sp. z o.o.", "jan.kowalski@firma.pl").
//  - id:     identifiers / phones compared on a compact key (upper-case, no spaces/dashes/dots), so
//            "PL61 1090 1014 …" ≡ "PL61109010140…", "677-372-29-16" ≡ "6773722916" ≡ "PL6773722916".
//  - stems:  Polish inflection-aware person names (research/accuracy.md: +2.7 pts core recall, PERSON_NAME 84 → 98%):
//            capitalised tokens / token pairs whose stems match a known name ("Monikę Olszewską", "Marka Woźniaka").
// Guards (research/accuracy.md): role words are never forms, forms need ≥ 3 letters/digits and score ≥ 0.5, a
// capitalised form only matches capitalised text, a name/organization form that also occurs as an ordinary
// lower-case word in the document is dropped, nothing is added inside `block` ranges (legal citations, public bodies)
// or overlapping an existing mention.

import { bucketOf } from "../resolve/normalize.ts";
import type { PiiLabel, Span } from "../types.ts";
import { isRoleWord } from "./rules.ts";

/** Labels whose surface forms are propagated (bench/accuracy PROP_LABELS + exact-only URL / IP). */
export const PROPAGATE_LABELS: ReadonlySet<PiiLabel> = new Set<PiiLabel>([
  "PERSON_NAME",
  "ORGANIZATION_NAME",
  "PERSON_IDENTIFIER",
  "ORGANIZATION_IDENTIFIER",
  "DOCUMENT_IDENTIFIER",
  "DOCUMENT_REFERENCE",
  "VEHICLE_IDENTIFIER",
  "BANK_ACCOUNT_IDENTIFIER",
  "PAYMENT_CARD",
  "EMAIL_ADDRESS",
  "PHONE_NUMBER",
  "ACCOUNT_IDENTIFIER",
  "DEVICE_IDENTIFIER",
  "URL",
  "IDENTIFYING_LINK",
  "IP_ADDRESS",
]);

/** Labels whose forms are words that might also be common words (lower-case guard, case guard, hyphen guard). */
const WORDY_LABELS: ReadonlySet<PiiLabel> = new Set<PiiLabel>([
  "PERSON_NAME",
  "ORGANIZATION_NAME",
  "PERSON_ALIAS",
  "PROPER_NAME",
  "LOCATION",
]);

export type PropagationMode = "exact" | "inflected";

export interface PropagationForm {
  text: string;
  label: PiiLabel;
  entityId: string;
  /** "inflected" (PERSON_NAME only): also match any Polish case form via name stems. */
  mode: PropagationMode;
  /** Confidence of the mention the form comes from (model score). Forms below `minScore` are skipped. */
  score?: number;
}

export interface PropagateOptions {
  /** Ranges nothing is propagated into (findNonPersonalRanges: legal citations, courts, public bodies). */
  block?: ReadonlyArray<readonly [number, number]>;
  /** Drop name/organization forms that also occur as ordinary lower-case words in the text. Default true. */
  guardCommonWords?: boolean;
  /** A capitalised form only matches capitalised text. Default true. */
  guardCase?: boolean;
  /** Minimum form score. Default 0.5. */
  minScore?: number;
  /** Minimum letters/digits in a form. Default 3. */
  minChars?: number;
}

export type MatchKind = "exact" | "id" | "stem-full" | "stem-single";

export interface PropagatedSpan extends Span {
  /** Entities whose forms produced this match (length 1 = unambiguous). */
  entityIds: string[];
  kind: MatchKind;
  /** Name-like tokens covered by the match (a single-token person match should be linked by the resolver). */
  tokens: number;
}

// ---------------------------------------------------------------------------------------------------------------
// Shared text helpers (also used by src/core/search.ts)
// ---------------------------------------------------------------------------------------------------------------

const ALNUM_RE = /[\p{L}\p{N}]/u;
export const isAlnum = (c: string | undefined): boolean => c !== undefined && c !== "" && ALNUM_RE.test(c);
const isUpperStart = (s: string): boolean => /^\p{Lu}/u.test(s);
const isLowerStart = (s: string): boolean => /^\p{Ll}/u.test(s);
const alnumCount = (s: string): number => (s.match(/[\p{L}\p{N}]/gu) ?? []).length;
const QUOTES_RE = /[„“”‟"«»‹›‚‘’‛'`´]/g;
const DASHES_RE = /[‐‑‒–—―−]/g;

/** Separator normalization: unified quotes/dashes, whitespace runs (except page breaks) → one space. */
export function normSep(s: string): string {
  return s
    .replace(QUOTES_RE, '"')
    .replace(DASHES_RE, "-")
    .replace(/[^\S\f]+/g, " ");
}

/** Alnum tokens of a text (maximal runs of letters/digits) with a lazily lower-cased view. */
export class TextTokens {
  readonly text: string;
  readonly starts: Int32Array;
  readonly ends: Int32Array;
  readonly count: number;
  private readonly lowerText: string | null;

  constructor(text: string) {
    this.text = text;
    let starts = new Int32Array(Math.max(16, text.length >> 3));
    let ends = new Int32Array(starts.length);
    let n = 0;
    const re = /[\p{L}\p{N}]+/gu;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (n === starts.length) {
        const s2 = new Int32Array(n * 2);
        s2.set(starts);
        starts = s2;
        const e2 = new Int32Array(n * 2);
        e2.set(ends);
        ends = e2;
      }
      starts[n] = m.index;
      ends[n] = m.index + m[0].length;
      n++;
    }
    this.starts = starts;
    this.ends = ends;
    this.count = n;
    const lower = text.toLowerCase();
    this.lowerText = lower.length === text.length ? lower : null;
  }

  lower(i: number): string {
    return this.lowerText !== null
      ? this.lowerText.slice(this.starts[i], this.ends[i])
      : this.text.slice(this.starts[i], this.ends[i]).toLowerCase();
  }
  raw(i: number): string {
    return this.text.slice(this.starts[i], this.ends[i]);
  }
  /** Raw separator between token i and i+1. */
  sep(i: number): string {
    return this.text.slice(this.ends[i], this.starts[i + 1]);
  }
}

/** A lower-case occurrence is "free-standing" (an ordinary word), not part of a URL, e-mail or domain. */
export function freeStanding(text: string, start: number, end: number): boolean {
  const b = start > 0 ? text[start - 1] : "";
  if (b && !/[\s(„"'«“]/u.test(b)) return false;
  const a = end < text.length ? text[end] : "";
  if (!a) return true;
  if (/[\s,;:!?)”"'»]/u.test(a)) return true;
  return a === "." && (end + 1 >= text.length || /\s/u.test(text[end + 1]));
}

/** True when [start,end) is glued to a hyphenated word, an e-mail or a domain ("transport-kowalski.pl"). */
function gluedToWord(text: string, start: number, end: number): boolean {
  const b = text[start - 1],
    b2 = text[start - 2];
  if ((b === "-" || b === "@" || b === "." || b === "_") && isAlnum(b2)) return true;
  const a = text[end],
    a2 = text[end + 1];
  return (a === "-" || a === "@" || a === "." || a === "_") && isAlnum(a2);
}

// ---------------------------------------------------------------------------------------------------------------
// Polish name stems (ported from bench/accuracy/evaluate.mjs, improved)
// ---------------------------------------------------------------------------------------------------------------

const PL_ENDINGS = [
  "iego",
  "iemu",
  "owie",
  "ach",
  "ami",
  "emu",
  "ego",
  "iej",
  "ich",
  "imi",
  "owi",
  "iem",
  "em",
  "om",
  "ie",
  "ym",
  "im",
  "ą",
  "ę",
  "a",
  "y",
  "i",
  "u",
  "e",
  "o",
];
const stemCache = new Map<string, string>();
const SOFT: Record<string, string> = { s: "ś", c: "ć", n: "ń", z: "ź" };

/**
 * Stem of a name token: one Polish case ending stripped (stem keeps ≥ 3 letters), final consonant alternations folded
 * (Piotrze → piotr, Monice → monik, Oldze → olg, Michale → michal), soft stems (Banasia → banaś, Kamienia → kamień)
 * and the fleeting e (Marek/Marka → mark, Paweł/Pawła → pawl). Lower-case; diacritics kept.
 */
export function nameStem(tok: string): string {
  const hit = stemCache.get(tok);
  if (hit !== undefined) return hit;
  let t = tok.toLowerCase();
  for (const e of PL_ENDINGS)
    if (t.length - e.length >= 3 && t.endsWith(e)) {
      t = t.slice(0, -e.length);
      break;
    }
  if (tok.length > 5 && /[sczn]iem$/iu.test(tok)) t = t.replace(/[sczn]$/u, (c) => SOFT[c]); // Banasiem → banaś
  t = t
    .replace(/rz$/u, "r")
    .replace(/(?<=\p{L}{2})c$/u, "k")
    .replace(/dz$/u, "g")
    .replace(/ł$/u, "l");
  if (t.length >= 4) t = t.replace(/ni$/u, "ń").replace(/si$/u, "ś").replace(/ci$/u, "ć").replace(/zi$/u, "ź");
  t = t.replace(/(?<=\p{L}[^aąeęioóuy\P{L}])e([klnń])$/u, "$1");
  if (stemCache.size > 200_000) stemCache.clear();
  stemCache.set(tok, t);
  return t;
}

/** Stem of a (possibly hyphenated) name token: "Wiśniewskiej-Sobczak" → "wiśniewsk-sobczak". */
export const nameTokenStem = (t: string): string =>
  t.includes("-") ? t.split("-").map(nameStem).join("-") : nameStem(t);

/** Capitalised (or all-caps) name tokens, hyphenated compounds kept together. */
export const NAME_TOKEN_RE = /\p{Lu}\p{Ll}+(?:-\p{Lu}\p{Ll}+)?|\p{Lu}{2,}(?:-\p{Lu}{2,})?/gu;

// ---------------------------------------------------------------------------------------------------------------
// Exact matcher (also used by search)
// ---------------------------------------------------------------------------------------------------------------

interface ExactPattern<T> {
  tokens: string[];
  seps: string[];
  prefix: string;
  suffix: string;
  cap: boolean;
  payload: T;
}

/** Whole-word, case-insensitive token-sequence matcher for many forms at once. */
export class ExactMatcher<T> {
  private byFirst = new Map<string, Array<ExactPattern<T>>>();
  size = 0;

  /** Adds a form; returns false when it has no letters/digits. */
  add(formText: string, payload: T): boolean {
    const t = formText.trim();
    const toks = [...t.matchAll(/[\p{L}\p{N}]+/gu)];
    if (!toks.length) return false;
    const seps: string[] = [];
    for (let k = 0; k + 1 < toks.length; k++)
      seps.push(normSep(t.slice(toks[k].index! + toks[k][0].length, toks[k + 1].index!)));
    const last = toks[toks.length - 1];
    const p: ExactPattern<T> = {
      tokens: toks.map((m) => m[0].toLowerCase()),
      seps,
      prefix: normSep(t.slice(0, toks[0].index!)),
      suffix: normSep(t.slice(last.index! + last[0].length)),
      cap: isUpperStart(toks[0][0]),
      payload,
    };
    const arr = this.byFirst.get(p.tokens[0]);
    if (arr) arr.push(p);
    else this.byFirst.set(p.tokens[0], [p]);
    this.size++;
    return true;
  }

  /** Calls onMatch for every occurrence starting at token i (several forms may match at the same token). */
  matchAt(
    tt: TextTokens,
    i: number,
    lower: string,
    onMatch: (start: number, end: number, p: ExactPattern<T>) => void,
  ): void {
    const pats = this.byFirst.get(lower);
    if (!pats) return;
    const text = tt.text;
    for (const p of pats) {
      const n = p.tokens.length;
      if (i + n > tt.count) continue;
      let ok = true;
      for (let k = 1; k < n && ok; k++) {
        const gapS = tt.ends[i + k - 1],
          gapE = tt.starts[i + k];
        if (gapE - gapS > p.seps[k - 1].length + 6) {
          ok = false;
          break;
        }
        if (normSep(text.slice(gapS, gapE)) !== p.seps[k - 1]) {
          ok = false;
          break;
        }
        if (tt.lower(i + k) !== p.tokens[k]) ok = false;
      }
      if (!ok) continue;
      let start = tt.starts[i];
      let end = tt.ends[i + n - 1];
      if (p.prefix) {
        if (start < p.prefix.length || normSep(text.slice(start - p.prefix.length, start)) !== p.prefix) continue;
        start -= p.prefix.length;
        if (p.prefix.trim() === p.prefix && isAlnum(text[start - 1])) continue;
      }
      if (p.suffix) {
        if (normSep(text.slice(end, end + p.suffix.length)) !== p.suffix) continue;
        end += p.suffix.length;
        if (p.suffix.trim() === p.suffix && isAlnum(text[end])) continue;
      }
      onMatch(start, end, p);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Identifier matcher
// ---------------------------------------------------------------------------------------------------------------

/** Compact identifier key: upper-case, without whitespace, dashes, dots, parentheses and "+". Slashes stay. */
export const idCompact = (s: string): string => s.toUpperCase().replace(/[\s\-.()+‐‑‒–—―−]/g, "");

/** Equivalent compact keys: PL VAT id ≡ NIP, IBAN "PL…" ≡ bare 26-digit NRB, +48 phone ≡ national number. */
function idKeys(compact: string, label: PiiLabel): string[] {
  const out = [compact];
  if (/^\d{10}$/.test(compact) || /^\d{26}$/.test(compact)) out.push("PL" + compact);
  if (/^PL(\d{10}|\d{26})$/.test(compact)) out.push(compact.slice(2));
  if (label === "PHONE_NUMBER") {
    const d = compact.replace(/^00/, "");
    if (/^48\d{9}$/.test(d)) out.push(d.slice(2), "0048" + d.slice(2));
    if (/^\d{9}$/.test(d)) out.push("48" + d, "0048" + d);
  }
  return [...new Set(out)];
}

/** Both characters are digits, or both are letters. */
const sameClass = (a: string | undefined, b: string | undefined): boolean =>
  !!a && !!b && ((/\p{N}/u.test(a) && /\p{N}/u.test(b)) || (/\p{L}/u.test(a) && /\p{L}/u.test(b)));

const ID_SEP_RE = /^(?:[  \t]{1,2}|\n|[  ]?[-‐‑–/.][  ]?|\)[  ]?|[  ]\(|-\n)$/;

interface IdForm {
  label: PiiLabel;
  entityId: string;
  formIdx: number;
}

// ---------------------------------------------------------------------------------------------------------------
// propagate()
// ---------------------------------------------------------------------------------------------------------------

interface Cand {
  start: number;
  end: number;
  label: PiiLabel;
  entityIds: Set<string>;
  kind: MatchKind;
  tokens: number;
  forms: Set<number>;
}

const KIND_RANK: Record<MatchKind, number> = { id: 0, exact: 1, "stem-full": 2, "stem-single": 3 };

/**
 * New mention candidates for `text`: occurrences of `forms` that do not overlap `existing` (mentions of any status,
 * so rejected spots stay rejected) or `block` ranges. Results are non-overlapping and sorted by start.
 */
export function propagate(
  text: string,
  existing: ReadonlyArray<{ start: number; end: number }>,
  forms: readonly PropagationForm[],
  opts: PropagateOptions = {},
): PropagatedSpan[] {
  const guardCommon = opts.guardCommonWords ?? true;
  const guardCase = opts.guardCase ?? true;
  const minScore = opts.minScore ?? 0.5;
  const minChars = opts.minChars ?? 3;

  // ---- index the forms ------------------------------------------------------------------------------------------
  const exact = new ExactMatcher<number>();
  const idIdx = new Map<string, IdForm[]>();
  const idPrefixes = new Set<string>();
  let idMaxLen = 0;
  const full = new Map<string, Set<number>>(); // stem pair key → form indexes
  const single = new Map<string, Set<number>>(); // stem key → form indexes
  const addTo = (m: Map<string, Set<number>>, k: string, v: number): void => {
    const s = m.get(k);
    if (s) s.add(v);
    else m.set(k, new Set([v]));
  };

  forms.forEach((f, fi) => {
    if (f.score !== undefined && f.score < minScore) return;
    const t = f.text.replace(/\s+/gu, " ").trim();
    if (alnumCount(t) < minChars) return;
    const words = t.match(/[\p{L}\p{N}][\p{L}\p{N}.]*/gu) ?? [];
    if (words.length && words.every((w) => isRoleWord(w))) return;
    const idLike = bucketOf(f.label) === "id" || f.label === "PHONE_NUMBER";
    const compact = idLike ? idCompact(t) : "";
    if (idLike && alnumCount(compact) >= 5 && /\d/.test(compact)) {
      for (const k of idKeys(compact, f.label)) {
        const arr = idIdx.get(k);
        const v: IdForm = { label: f.label, entityId: f.entityId, formIdx: fi };
        if (arr) arr.push(v);
        else idIdx.set(k, [v]);
        for (let j = 1; j <= k.length; j++) idPrefixes.add(k.slice(0, j));
        idMaxLen = Math.max(idMaxLen, k.length);
      }
      return;
    }
    exact.add(t, fi);
    if (f.mode === "inflected" && f.label === "PERSON_NAME") {
      const toks = (t.match(NAME_TOKEN_RE) ?? []).filter((x) => !isRoleWord(x));
      const keysOf = (x: string): string[] => [...new Set([nameTokenStem(x), x.toLowerCase()])];
      for (let k = 0; k < toks.length; k++) {
        for (const a of keysOf(toks[k])) if (a.replace(/-/g, "").length >= 4) addTo(single, a, fi);
        if (k + 1 < toks.length) {
          for (const a of keysOf(toks[k]))
            for (const b of keysOf(toks[k + 1])) {
              addTo(full, a + " " + b, fi);
              addTo(full, b + " " + a, fi);
            }
        }
      }
    }
  });
  if (!exact.size && !idIdx.size && !single.size && !full.size) return [];

  // ---- scan --------------------------------------------------------------------------------------------------------
  const tt = new TextTokens(text);
  const cands = new Map<string, Cand>();
  const commonForms = new Set<number>();
  const lowerFree = new Set<string>();
  const add = (
    start: number,
    end: number,
    fi: number,
    label: PiiLabel,
    entityId: string,
    kind: MatchKind,
    tokens: number,
  ): void => {
    const key = start + ":" + end;
    const c = cands.get(key);
    if (c) {
      c.entityIds.add(entityId);
      c.forms.add(fi);
      if (KIND_RANK[kind] < KIND_RANK[c.kind]) c.kind = kind;
      return;
    }
    cands.set(key, { start, end, label, entityIds: new Set([entityId]), kind, tokens, forms: new Set([fi]) });
  };

  const needLowerFree = guardCommon && single.size > 0;
  for (let i = 0; i < tt.count; i++) {
    const lw = tt.lower(i);
    if (exact.size) {
      exact.matchAt(tt, i, lw, (start, end, p) => {
        const f = forms[p.payload];
        const wordy = WORDY_LABELS.has(f.label);
        if (wordy) {
          if (gluedToWord(text, start, end)) return;
          const lowerHit = isLowerStart(text.slice(start, end).replace(/^[^\p{L}\p{N}]+/u, ""));
          if (guardCommon && lowerHit && p.cap && freeStanding(text, start, end)) {
            commonForms.add(p.payload);
            return;
          }
          if (guardCase && p.cap && lowerHit) return;
        }
        add(
          start,
          end,
          p.payload,
          f.label,
          f.entityId,
          "exact",
          f.label === "PERSON_NAME" ? countNameTokens(text.slice(start, end)) : p.tokens.length,
        );
      });
    }
    if (
      needLowerFree &&
      lw.length >= 4 &&
      isLowerStart(text[tt.starts[i]]) &&
      freeStanding(text, tt.starts[i], tt.ends[i])
    )
      lowerFree.add(lw);
    if (idIdx.size && idPrefixes.has(lw.slice(0, 1).toUpperCase())) scanId(i);
  }

  function scanId(i: number): void {
    let acc = "";
    for (let j = i; j < tt.count; j++) {
      if (j > i) {
        const sep = tt.sep(j - 1);
        if (!ID_SEP_RE.test(sep)) break;
        if (sep.includes("/")) acc += "/";
      }
      acc += tt.raw(j).toUpperCase();
      if (acc.length > idMaxLen || !idPrefixes.has(acc)) break;
      const hits = idIdx.get(acc);
      if (!hits) continue;
      let start = tt.starts[i];
      const end = tt.ends[j];
      // part of a longer identifier ("5/17/2023", "17/2023-01"); "WPI 52718/WPI 9N274" are two
      if (/[/\-.]/.test(text[start - 1] ?? "") && sameClass(text[start - 2], text[start])) continue;
      if (/[/\-.]/.test(text[end] ?? "") && sameClass(text[end - 1], text[end + 1])) continue;
      if (text[start - 1] === "+") start--;
      for (const h of hits) add(start, end, h.formIdx, h.label, h.entityId, "id", 0);
    }
  }

  if (single.size || full.size) {
    const commonStems = new Set<string>();
    for (const w of lowerFree) {
      const s = nameTokenStem(w);
      if (single.has(s)) commonStems.add(s);
    }
    const toks: Array<{ s: number; e: number; st: string; raw: string }> = [];
    NAME_TOKEN_RE.lastIndex = 0;
    for (let m = NAME_TOKEN_RE.exec(text); m; m = NAME_TOKEN_RE.exec(text)) {
      const s = m.index,
        e = s + m[0].length;
      if (isAlnum(text[s - 1]) || isAlnum(text[e])) continue; // "McDonald", "Kowalski2"
      toks.push({ s, e, st: nameTokenStem(m[0]), raw: m[0] });
    }
    for (let i = 0; i < toks.length; i++) {
      const a = toks[i],
        b = toks[i + 1];
      if (isRoleWord(a.raw)) continue;
      if (b && /^[  \n]$/u.test(text.slice(a.e, b.s)) && !isRoleWord(b.raw)) {
        const fis = full.get(a.st + " " + b.st) ?? full.get(a.raw.toLowerCase() + " " + b.raw.toLowerCase());
        if (fis && !gluedToWord(text, a.s, b.e)) {
          for (const fi of fis)
            if (!commonForms.has(fi)) add(a.s, b.e, fi, "PERSON_NAME", forms[fi].entityId, "stem-full", 2);
          i++;
          continue;
        }
      }
      const fis = single.get(a.st) ?? single.get(a.raw.toLowerCase());
      if (!fis || commonStems.has(a.st) || gluedToWord(text, a.s, a.e)) continue;
      for (const fi of fis)
        if (!commonForms.has(fi)) add(a.s, a.e, fi, "PERSON_NAME", forms[fi].entityId, "stem-single", 1);
    }
  }

  // ---- place: longest first, then stronger kind, then earliest ---------------------------------------------------
  const list = [...cands.values()]
    .map((c) => ({ ...c, forms: new Set([...c.forms].filter((fi) => !commonForms.has(fi))) }))
    .filter((c) => c.forms.size > 0);
  if (!list.length) return [];
  for (const c of list) c.entityIds = new Set([...c.forms].map((fi) => forms[fi].entityId));
  list.sort(
    (a, b) => b.end - b.start - (a.end - a.start) || KIND_RANK[a.kind] - KIND_RANK[b.kind] || a.start - b.start,
  );
  const owner = new Uint8Array(text.length + 1);
  const mark = (s: number, e: number): void => {
    owner.fill(1, Math.max(0, s), Math.min(text.length, e));
  };
  for (const r of existing) mark(r.start, r.end);
  for (const [s, e] of opts.block ?? []) mark(s, e);
  const out: PropagatedSpan[] = [];
  for (const c of list) {
    let free = true;
    for (let k = c.start; k < c.end; k++)
      if (owner[k]) {
        free = false;
        break;
      }
    if (!free) continue;
    owner.fill(1, c.start, c.end);
    out.push({
      start: c.start,
      end: c.end,
      label: c.label,
      text: text.slice(c.start, c.end),
      entityIds: [...c.entityIds],
      kind: c.kind,
      tokens: c.tokens,
    });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Name-like tokens in a matched person surface ("J. Kowalski" = 2, "Kowalskiego" = 1). */
function countNameTokens(s: string): number {
  return (s.match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !isRoleWord(w)).length;
}
