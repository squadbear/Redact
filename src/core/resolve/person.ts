// Person-name parsing: mention text → tokens with roles + morphological READINGS.
//
// A reading is one consistent hypothesis: given-name lemma, surname lemma, gender and the set of grammatical cases
// in which the whole name can stand. Readings are built from per-token analyses (morph-pl.ts) and must AGREE:
// same gender (or unknown) and a non-empty intersection of cases. "Jana Kowalskiego" → (Jan, Kowalski, m, gen|acc);
// "Jana Kowalska" → (Jana, Kowalska, f, nom|voc), never (Jan, Kowalska). Honorifics ("Pana", "Pani") inside the
// mention or right before it add gender/case evidence.

import { HONORIFICS, type Honorific, NAME_PARTICLES } from "./lexicon-pl.ts";
import {
  ALL_CASES,
  analyzeFirstName,
  analyzeSurnameCompound,
  CASE_BIT,
  type CaseStyle,
  caseMask,
  caseStyleOf,
  type DeclClass,
  foldKey,
  type Gender,
  titleCase,
  type WordAnalysis,
} from "./morph-pl.ts";

export type NameRole = "first" | "middle" | "last" | "firstInitial" | "lastInitial" | "honorific";

export interface NameToken {
  /** Surface text as in the mention (punctuation trimmed, particles kept with their surname). */
  text: string;
  start: number;
  end: number;
  kind: "word" | "initial" | "honorific";
  style: CaseStyle;
}

export interface SurnameAnalysis extends WordAnalysis {
  /** Per-part classes of a hyphenated surname. */
  partClasses?: DeclClass[];
  /** Particle prefix kept verbatim ("van der "). */
  prefix?: string;
}

export interface PersonReading {
  /** Role of each token (same indices as ParsedPersonName.tokens). */
  roles: NameRole[];
  first?: WordAnalysis;
  last?: SurnameAnalysis;
  /** Folded initial letter(s) of the given name ("j", "l" for "Ł."). */
  firstInitial?: string;
  lastInitial?: string;
  gender: Gender | "u";
  /** Case mask shared by all inflected tokens. */
  cases: number;
  score: number;
}

export interface ParsedPersonName {
  tokens: NameToken[];
  /** Readings in the top score band, best first (deterministic order). */
  readings: PersonReading[];
  honorific?: Honorific;
}

const INITIAL_RE = /^\p{Lu}\p{Ll}?\.$|^\p{Lu}$/u;
const TRIM_RE = /^[\s"'„”“«»()[\]{},;:]+|[\s"'„”“«»()[\]{},;:]+$/gu;

function tokenize(text: string): NameToken[] {
  const out: NameToken[] = [];
  const re = /\S+/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const raw = m[0];
    const lead = raw.length - raw.replace(/^[\s"'„”“«»()[\]{},;:]+/u, "").length;
    const t = raw.replace(TRIM_RE, "");
    if (!t) continue;
    const start = m.index + lead;
    const lower = t.toLowerCase();
    let kind: NameToken["kind"] = "word";
    if (HONORIFICS.has(lower) || HONORIFICS.has(lower.replace(/\.$/, ""))) kind = "honorific";
    else if (INITIAL_RE.test(t)) kind = "initial";
    out.push({ text: t, start, end: start + t.length, kind, style: caseStyleOf(t) });
  }
  // Particles join the following word (they belong to the surname): "van der Berg" → one token.
  for (let i = out.length - 2; i >= 0; i--) {
    if (
      out[i].kind === "word" &&
      NAME_PARTICLES.has(out[i].text.toLowerCase()) &&
      out[i + 1].kind === "word" &&
      i > 0
    ) {
      out[i] = {
        ...out[i],
        text: text.slice(out[i].start, out[i + 1].end),
        end: out[i + 1].end,
        style: out[i + 1].style,
      };
      out.splice(i + 1, 1);
    }
  }
  // Honorifics only count at the start ("Pan Jan Kowalski"); elsewhere they are words.
  let lead = true;
  for (const t of out) {
    if (t.kind === "honorific" && !lead) t.kind = "word";
    if (t.kind !== "honorific") lead = false;
  }
  return out;
}

const forAnalysis = (t: string): string => (caseStyleOf(t) === "upper" ? titleCase(t) : t);

function surnameAnalyses(token: string): SurnameAnalysis[] {
  const m = /^((?:\p{Ll}+\s+)+)(.+)$/u.exec(token); // particle prefix "van der "
  if (m)
    return analyzeSurnameCompound(forAnalysis(m[2])).map((a) => ({
      ...a,
      prefix: m[1],
      lemma: m[1] + a.lemma,
      key: foldKey(m[1]) + a.key,
    }));
  return analyzeSurnameCompound(forAnalysis(token)) as SurnameAnalysis[];
}

function givenAnalyses(token: string): { list: WordAnalysis[]; known: boolean } {
  const t = forAnalysis(token);
  const known = analyzeFirstName(t);
  if (known.length) return { list: known, known: true };
  // unknown given name: same rules as surnames (it still declines in Polish text)
  return { list: analyzeSurnameCompound(t).filter((a) => a.cls !== "f-adj" && a.cls !== "m-adj"), known: false };
}

const initialOf = (t: string): string => foldKey(t.replace(/\.$/, ""));
const genderOk = (a: Gender | "u", b: Gender | "u"): boolean => a === "u" || b === "u" || a === b;
const joinGender = (a: Gender | "u", b: Gender | "u"): Gender | "u" => (a === "u" ? b : a);

interface Assignment {
  roles: NameRole[];
  prior: number;
}

/** Plausible role assignments for the non-honorific tokens. */
function assignments(kinds: Array<NameToken["kind"]>, words: string[]): Assignment[] {
  const n = kinds.length;
  const sig = kinds.map((k) => (k === "initial" ? "I" : "W")).join("");
  const hits = words.map((w) => analyzeFirstName(forAnalysis(w)));
  const known = hits.map((h) => h.length > 0);
  const out: Assignment[] = [];
  switch (sig) {
    case "W": {
      // a word known only as a FOREIGN given name may well be a Polish surname form ("Lisa" = gen. of Lis):
      // keep both readings in the top band and let the entity / context decide
      const foreignOnly = known[0] && hits[0].every((a) => a.origin !== "pl");
      out.push(
        { roles: ["first"], prior: known[0] ? (foreignOnly ? 0.6 : 1) : -2 },
        { roles: ["last"], prior: known[0] ? (foreignOnly ? 0.5 : 0) : 1 },
      );
      break;
    }
    case "I":
      out.push({ roles: ["firstInitial"], prior: -3 });
      break;
    case "WW":
      out.push(
        { roles: ["first", "last"], prior: known[0] ? 3 : 0.5 },
        { roles: ["last", "first"], prior: known[1] ? (known[0] ? 1 : 2.5) : -1 },
      );
      break;
    case "IW":
      out.push({ roles: ["firstInitial", "last"], prior: 2 });
      break;
    case "WI":
      out.push(
        { roles: ["first", "lastInitial"], prior: known[0] ? 2 : 0 },
        { roles: ["last", "firstInitial"], prior: known[0] ? 0.5 : 1.5 },
      );
      break;
    case "IIW":
      out.push({ roles: ["firstInitial", "honorific", "last"], prior: 2 });
      break;
    case "WWW":
      out.push({ roles: ["first", "middle", "last"], prior: known[0] && known[1] ? 3 : known[0] ? 1 : 0 });
      out.push({ roles: ["first", "last", "last"], prior: known[0] && !known[1] ? 2 : 0 });
      out.push({ roles: ["last", "first", "middle"], prior: known[1] && known[2] ? 2.5 : -1 });
      break;
    case "WIW":
      out.push({ roles: ["first", "middle", "last"], prior: known[0] ? 3 : 1 });
      break;
    default: {
      // Long names: given names = known first-name tokens, the rest is the surname (last word declines).
      const roles: NameRole[] = kinds.map((k, i) => (k === "initial" ? (i === 0 ? "firstInitial" : "middle") : "last"));
      let firstSet = false;
      for (let i = 0; i < n; i++) {
        if (kinds[i] === "word" && known[i]) {
          roles[i] = firstSet ? "middle" : "first";
          firstSet = true;
        }
      }
      if (!firstSet && kinds[0] === "word") roles[0] = "first";
      out.push({ roles, prior: 1 });
    }
  }
  return out;
}

const parseCache = new Map<string, ParsedPersonName>();

/** Last word of the left context, if it is an honorific / role noun ("Pana", "Pani", "powódka"). */
export function contextHonorific(before?: string): Honorific | undefined {
  if (!before) return undefined;
  const m = /([\p{L}.]+)\s*$/u.exec(before);
  if (!m) return undefined;
  return HONORIFICS.get(m[1].toLowerCase());
}

/**
 * Parse a PERSON_NAME mention. `before` is optional left context (≈30 chars) used for honorific evidence.
 * Deterministic; cached per (text, context honorific).
 */
export function parsePersonName(text: string, before?: string): ParsedPersonName {
  const ctx = contextHonorific(before);
  const cacheKey = text + "\u0000" + (ctx ? `${ctx.gender ?? ""}${ctx.cases?.join(",") ?? ""}` : "");
  const hit = parseCache.get(cacheKey);
  if (hit) return hit;

  const tokens = tokenize(text);
  const nameIdx = tokens.map((t, i) => (t.kind === "honorific" ? -1 : i)).filter((i) => i >= 0);
  // honorific evidence: inside the mention wins over the context
  let hon: Honorific | undefined = ctx;
  for (const t of tokens)
    if (t.kind === "honorific")
      hon = HONORIFICS.get(t.text.toLowerCase()) ?? HONORIFICS.get(t.text.toLowerCase().replace(/\.$/, "")) ?? hon;
  const honCases = hon?.cases ? caseMask(hon.cases) : ALL_CASES;

  const readings: PersonReading[] = [];
  if (nameIdx.length) {
    const kinds = nameIdx.map((i) => tokens[i].kind);
    const words = nameIdx.map((i) => tokens[i].text);
    for (const asg of assignments(kinds, words)) {
      // per-token option lists
      type Opt = {
        first?: WordAnalysis;
        last?: SurnameAnalysis;
        firstInitial?: string;
        lastInitial?: string;
        gender: Gender | "u";
        cases: number;
        bonus: number;
      };
      let partial: Opt[] = [{ gender: "u", cases: ALL_CASES, bonus: 0 }];
      const lastTokens: number[] = [];
      asg.roles.forEach((r, j) => {
        if (r === "last") lastTokens.push(j);
      });
      for (let j = 0; j < asg.roles.length; j++) {
        const role = asg.roles[j];
        const w = words[j];
        let opts: Array<{ apply: (o: Opt) => Opt | null }> = [];
        if (role === "first" || role === "middle") {
          const g = givenAnalyses(w);
          // middle names never constrain the reading ("Jan Maria Rokita": a male with a female middle name)
          if (role === "middle") {
            opts = [{ apply: (o) => o }];
          } else
            opts = g.list.map((a) => ({
              apply: (o: Opt) => {
                if (!genderOk(o.gender, a.gender)) return null;
                const cases = o.cases & a.cases;
                if (!cases) return null;
                return {
                  ...o,
                  first: a,
                  gender: joinGender(o.gender, a.gender),
                  cases,
                  bonus: o.bonus + (g.known ? 0 : -0.5 + (a.penalty ?? 0)),
                };
              },
            }));
        } else if (role === "last") {
          const isFinal = j === lastTokens.at(-1);
          const as = surnameAnalyses(w);
          // a known given name in a surname slot is unlikely — unless it is the only word (prior handles that)
          const looksGiven = asg.roles.length > 1 && analyzeFirstName(forAnalysis(w)).length > 0;
          opts = as.map((a) => ({
            apply: (o: Opt) => {
              if (!genderOk(o.gender, a.gender)) return null;
              const cases = o.cases & a.cases;
              if (!cases) return null;
              const bonus = o.bonus + (looksGiven ? -1 : 0) + (a.penalty ?? 0);
              const last: SurnameAnalysis =
                o.last && !isFinal
                  ? o.last
                  : o.last
                    ? { ...a, lemma: o.last.lemma + " " + a.lemma, key: o.last.key + " " + a.key }
                    : a;
              return { ...o, last, gender: joinGender(o.gender, a.gender), cases, bonus };
            },
          }));
        } else if (role === "firstInitial") {
          opts = [{ apply: (o) => ({ ...o, firstInitial: initialOf(w) }) }];
        } else if (role === "lastInitial") {
          opts = [{ apply: (o) => ({ ...o, lastInitial: initialOf(w) }) }];
        } else {
          opts = [{ apply: (o) => o }];
        }
        const next: Opt[] = [];
        for (const o of partial)
          for (const op of opts) {
            const r = op.apply(o);
            if (r) next.push(r);
          }
        partial = next.length > 48 ? next.slice(0, 48) : next;
        if (!partial.length) break;
      }
      for (const o of partial) {
        let gender = o.gender;
        let cases = o.cases;
        let bonus = o.bonus;
        if (hon?.gender) {
          if (!genderOk(gender, hon.gender)) {
            bonus -= 2;
          } // contradicting honorific: keep the reading, rank it low
          else gender = joinGender(gender, hon.gender);
        }
        if ((cases & honCases) !== 0) cases &= honCases;
        else if (hon?.cases) bonus -= 0.5;
        // single surname reading: a male consonant surname in nominative and a female indeclinable one are both fine
        const roles: NameRole[] = tokens.map(() => "honorific");
        nameIdx.forEach((ti, j) => {
          roles[ti] = asg.roles[j];
        });
        readings.push({
          roles,
          first: o.first,
          last: o.last,
          firstInitial: o.firstInitial,
          lastInitial: o.lastInitial,
          gender,
          cases,
          score: asg.prior + bonus,
        });
      }
    }
  }
  // keep the top band, deterministic order
  readings.sort((a, b) => b.score - a.score || readingId(a).localeCompare(readingId(b)));
  const best = readings[0]?.score ?? 0;
  const top = readings.filter((r) => r.score >= best - 0.25);
  // de-duplicate identical identities (same keys, gender) by OR-ing cases
  const byId = new Map<string, PersonReading>();
  for (const r of top) {
    const id = readingId(r);
    const prev = byId.get(id);
    if (prev) prev.cases |= r.cases;
    else byId.set(id, { ...r });
  }
  const res: ParsedPersonName = { tokens, readings: [...byId.values()], honorific: hon };
  if (parseCache.size > 50_000) parseCache.clear();
  parseCache.set(cacheKey, res);
  return res;
}

/** Identity string of a reading: first|last|initials|gender. */
export function readingId(r: PersonReading): string {
  return `${r.first?.key ?? ""}|${r.firstInitial ?? ""}|${r.last?.key ?? ""}|${r.lastInitial ?? ""}|${r.gender}|${r.roles.join(",")}`;
}

export const hasCase = (mask: number, c: keyof typeof CASE_BIT): boolean => (mask & CASE_BIT[c]) !== 0;
