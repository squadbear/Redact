// Lightweight Polish morphology for personal names: paradigm generation + analysis of inflected forms.
//
// Design: GENERATE-AND-VERIFY. Analysis proposes candidate lemmas with liberal suffix rules (incl. fleeting "e",
// consonant alternations and soft stems) and keeps a candidate only if regenerating its paradigm reproduces the
// token. Analysis therefore can never disagree with generation, every analysis carries the exact set of cases
// the token can express for that lemma, and the same code inflects surrogate names (src/core/pseudo).
//
// Coverage (what Polish personal names need):
//   m-cons  consonant-final masculine nouns: Jan/Jana/Janowi/Janem/Janie, Nowak/Nowaka/Nowakiem/Nowaku,
//           Mazur/Mazurze, Paweł/Pawła/Pawle (fleeting e), Gołąb/Gołębia (ą→ę + soft labial), Banaś/Banasia
//   m-adj   Kowalski/Kowalskiego/Kowalskiemu/Kowalskim, Jerzy/Jerzego/Jerzym, Antoni/Antoniego
//   f-adj   Kowalska/Kowalskiej/Kowalską
//   a-noun  Anna/Anny/Annie/Annę/Anną/Anno, Agnieszka/Agnieszce, Zofia/Zofii, Zaręba/Zarębie, Sikora/Sikorze
//   indecl  female consonant surnames (Katarzyna Nowak) and foreign names
//
// Cases are handled as 7-bit masks (nom..voc) so agreement between first name and surname is a bitwise AND.

import {
  CASES,
  type Case,
  type DeclClass,
  type FirstNameEntry,
  firstNameLexicon,
  type Gender,
  type NameOrigin,
} from "./lexicon-pl.ts";

export type { Case, DeclClass, Gender } from "./lexicon-pl.ts";

// ---------------------------------------------------------------------------------------------------------------
// Case masks
// ---------------------------------------------------------------------------------------------------------------

export const CASE_BIT: Readonly<Record<Case, number>> = { nom: 1, gen: 2, dat: 4, acc: 8, ins: 16, loc: 32, voc: 64 };
export const ALL_CASES = 127;
export const caseMask = (cs: readonly Case[]): number => cs.reduce((m, c) => m | CASE_BIT[c], 0);
export const casesOf = (mask: number): Case[] => CASES.filter((c) => (mask & CASE_BIT[c]) !== 0);
/** Preferred order when a mask is still ambiguous after agreement (most frequent in legal text first). */
const CASE_PRIORITY: readonly Case[] = ["nom", "gen", "acc", "dat", "ins", "loc", "voc"];
export function firstCase(mask: number): Case | undefined {
  for (const c of CASE_PRIORITY) if (mask & CASE_BIT[c]) return c;
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Paradigm generation
// ---------------------------------------------------------------------------------------------------------------

export type Paradigm = Readonly<Record<Case, string>>;

const SOFT_FINAL: Readonly<Record<string, string>> = { ś: "si", ć: "ci", ń: "ni", ź: "zi" };

/** Oblique stem of an m-cons noun when not given explicitly (soft finals: Banaś → Banasi, Kwiecień stays manual). */
export function defaultOblique(lemma: string): string {
  if (lemma.endsWith("dź")) return lemma.slice(0, -2) + "dzi";
  const last = lemma.slice(-1);
  const soft = SOFT_FINAL[last];
  return soft ? lemma.slice(0, -1) + soft : lemma;
}

const VOWELS = "aąeęioóuyAĄEĘIOÓUY";
const isVowel = (ch: string | undefined): boolean => ch !== undefined && VOWELS.includes(ch);

/** Locative/vocative of a masculine consonant stem (Janie, Piotrze, Nowaku, Robercie, Pawle, Gołębiu). */
function mascLocative(o: string): string {
  const l = o.toLowerCase();
  if (/i$/.test(l) && !isVowel(l.at(-2))) return o + "u"; // soft stem: Banasi-u, Gołębi-u
  if (/(k|g|ch|h|c|cz|sz|rz|ż|dż|dz|j|l)$/.test(l)) return o + "u"; // Nowaku, Tomaszu, Kamilu, Szulcu
  if (/st$/.test(l)) return o.slice(0, -2) + "ście"; // Ernest → Erneście
  if (/zd$/.test(l)) return o.slice(0, -2) + "ździe";
  if (/sł$/.test(l)) return o.slice(0, -2) + "śle";
  if (/zł$/.test(l)) return o.slice(0, -2) + "źle";
  if (/sn$/.test(l)) return o.slice(0, -2) + "śnie";
  if (/zn$/.test(l)) return o.slice(0, -2) + "źnie";
  if (/t$/.test(l)) return o.slice(0, -1) + "cie"; // Robert → Robercie
  if (/d$/.test(l)) return o.slice(0, -1) + "dzie"; // Dawid → Dawidzie
  if (/r$/.test(l)) return o + "ze"; // Piotr → Piotrze
  if (/ł$/.test(l)) return o.slice(0, -1) + "le"; // Michał → Michale
  if (/[nmbpfwsz]$/.test(l)) return o + "ie"; // Jan → Janie
  return o + "u";
}

/** Dative/locative of an -a noun stem (Annie, Agnieszce, Oldze, Barbarze, Dorocie, Zofii, Urszuli, Nataszy). */
function aNounDatLoc(s: string): string {
  const l = s.toLowerCase();
  if (/(ni|si|ci|zi)$/.test(l)) return s; // Ksenia → Kseni, Kania → Kani
  if (/[aeiouy]j$/.test(l)) return s.slice(0, -1) + "i"; // Maja → Mai
  if (/(i|j|l)$/.test(l)) return s + "i"; // Zofii, Patrycji, Urszuli
  if (/(cz|sz|rz|ż|dż|dz|c)$/.test(l)) return s + "y"; // Nataszy, Zawiszy, Róży
  if (/ch$/.test(l)) return s.slice(0, -2) + "sze"; // Mucha → Musze
  if (/k$/.test(l)) return s.slice(0, -1) + "ce"; // Agnieszka → Agnieszce
  if (/g$/.test(l)) return s.slice(0, -1) + "dze"; // Olga → Oldze
  if (/st$/.test(l)) return s.slice(0, -2) + "ście";
  if (/zd$/.test(l)) return s.slice(0, -2) + "ździe";
  if (/sł$/.test(l)) return s.slice(0, -2) + "śle";
  if (/zł$/.test(l)) return s.slice(0, -2) + "źle";
  if (/sn$/.test(l)) return s.slice(0, -2) + "śnie";
  if (/zn$/.test(l)) return s.slice(0, -2) + "źnie";
  if (/t$/.test(l)) return s.slice(0, -1) + "cie"; // Dorota → Dorocie
  if (/d$/.test(l)) return s.slice(0, -1) + "dzie"; // Duda → Dudzie
  if (/r$/.test(l)) return s + "ze"; // Barbara → Barbarze
  if (/ł$/.test(l)) return s.slice(0, -1) + "le"; // Bogumiła → Bogumile
  return s + "ie"; // Anna → Annie, Zaręba → Zarębie
}

function aNounGen(s: string): string {
  const l = s.toLowerCase();
  if (/(ni|si|ci|zi)$/.test(l)) return s; // Kseni, Kani (soft digraph)
  if (/[aeiouy]j$/.test(l)) return s.slice(0, -1) + "i"; // Mai
  if (/(i|j|l|k|g)$/.test(l)) return s + "i"; // Zofii, Patrycji, Urszuli, Agnieszki, Olgi
  return s + "y"; // Anny, Zaręby, Nataszy
}

/**
 * Full paradigm of a name word.
 * @param oblique  only for m-cons: stem used before endings (Marek → "Mark"); defaults to the soft-stem rule.
 */
export function paradigm(lemma: string, cls: DeclClass, oblique?: string): Paradigm {
  switch (cls) {
    case "m-cons": {
      const o = oblique ?? defaultOblique(lemma);
      const lo = o.toLowerCase();
      const ins = /[kg]$/.test(lo) ? o + "iem" : o + "em";
      const loc = mascLocative(o);
      return { nom: lemma, gen: o + "a", dat: o + "owi", acc: o + "a", ins, loc, voc: loc };
    }
    case "m-adj": {
      const isY = /y$/i.test(lemma);
      const s = isY ? lemma.slice(0, -1) : lemma; // Jerz / Kowalski
      return {
        nom: lemma,
        gen: s + "ego",
        dat: s + "emu",
        acc: s + "ego",
        ins: lemma + "m",
        loc: lemma + "m",
        voc: lemma,
      };
    }
    case "f-adj": {
      const s = lemma.slice(0, -1);
      const obl = /[kg]$/i.test(s) ? s + "iej" : s + "ej";
      return { nom: lemma, gen: obl, dat: obl, acc: s + "ą", ins: s + "ą", loc: obl, voc: lemma };
    }
    case "a-noun": {
      const s = lemma.slice(0, -1);
      const dl = aNounDatLoc(s);
      return { nom: lemma, gen: aNounGen(s), dat: dl, acc: s + "ę", ins: s + "ą", loc: dl, voc: s + "o" };
    }
    case "indecl":
    default:
      return { nom: lemma, gen: lemma, dat: lemma, acc: lemma, ins: lemma, loc: lemma, voc: lemma };
  }
}

/** One form of a name word. */
export function inflect(lemma: string, cls: DeclClass, c: Case, oblique?: string): string {
  return paradigm(lemma, cls, oblique)[c];
}

/** Masculine counterpart of a feminine adjectival surname (Kowalska → Kowalski, Wolna → Wolny). */
export function adjMasculine(fem: string): string {
  const s = fem.slice(0, -1);
  return /[kg]$/i.test(s) ? s + "i" : s + "y";
}

/** Feminine counterpart of a masculine adjectival surname (Kowalski → Kowalska, Wolny → Wolna). */
export function adjFeminine(masc: string): string {
  return masc.slice(0, -1) + "a";
}

/** Gender-specific nominative of a surname lemma stored in masculine form. */
export function surnameForGender(mascLemma: string, cls: DeclClass, gender: Gender): { lemma: string; cls: DeclClass } {
  if (cls === "m-adj" || cls === "f-adj") {
    return gender === "f" ? { lemma: adjFeminine(mascLemma), cls: "f-adj" } : { lemma: mascLemma, cls: "m-adj" };
  }
  if (cls === "m-cons" && gender === "f") return { lemma: mascLemma, cls: "indecl" };
  return { lemma: mascLemma, cls };
}

/** Inflect a surname whose lemma is stored in masculine form for a given gender and case (handles "-"). */
export function inflectSurname(
  mascLemma: string,
  cls: DeclClass | DeclClass[],
  gender: Gender,
  c: Case,
  oblique?: string,
): string {
  const parts = mascLemma.split("-");
  const classes = Array.isArray(cls) ? cls : [cls];
  return parts
    .map((p, i) => {
      const pc = classes[i] ?? classes[classes.length - 1];
      const g = surnameForGender(p, pc, gender);
      return inflect(g.lemma, g.cls, c, i === 0 && g.cls === "m-cons" ? oblique : undefined);
    })
    .join("-");
}

// ---------------------------------------------------------------------------------------------------------------
// Casing helpers
// ---------------------------------------------------------------------------------------------------------------

export type CaseStyle = "upper" | "title" | "lower";

export function caseStyleOf(s: string): CaseStyle {
  const letters = s.replace(/[^\p{L}]/gu, "");
  if (letters.length >= 2 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) return "upper";
  if (letters.length && letters[0] === letters[0].toLowerCase()) return "lower";
  return "title";
}

/** "kowalska-nowak" → "Kowalska-Nowak" */
export function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|[\s\-'’])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase());
}

export function applyCaseStyle(s: string, style: CaseStyle): string {
  return style === "upper" ? s.toUpperCase() : style === "lower" ? s.toLowerCase() : s;
}

// ---------------------------------------------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------------------------------------------

export interface WordAnalysis {
  /** Nominative lemma, title-cased (for adjectival surnames: the gender-specific nominative, e.g. "Kowalska"). */
  lemma: string;
  cls: DeclClass;
  gender: Gender | "u";
  /** Cases the token expresses for this lemma (bit mask, see CASE_BIT). */
  cases: number;
  /** Oblique stem (m-cons only, when irregular). */
  oblique?: string;
  /** Matching key: folded lower-case lemma; adjectival surnames use the masculine form (kowalska → kowalski). */
  key: string;
  /** Where the analysis came from: lexicon hit or rule. Lexicon hits are preferred. */
  source: "lexicon" | "rule";
  /** Plausibility adjustment (≤ 0 implausible, > 0 typical), used to rank competing readings. */
  penalty?: number;
  origin?: NameOrigin;
}

const foldCache = new Map<string, string>();
/** Diacritic folding for keys (ł → l, ß → ss...). Memoized (bounded): keys repeat a lot within a project. */
export function foldKey(s: string): string {
  let v = foldCache.get(s);
  if (v !== undefined) return v;
  v = s
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/ł/g, "l")
    .replace(/ß/g, "ss")
    .replace(/ø/g, "o")
    .replace(/đ/g, "d")
    .replace(/æ/g, "ae")
    .replace(/œ/g, "oe");
  if (foldCache.size > 100_000) foldCache.clear();
  foldCache.set(s, v);
  return v;
}

function casesFor(p: Paradigm, token: string): number {
  const t = token.toLowerCase();
  let m = 0;
  for (const c of CASES) if (p[c].toLowerCase() === t) m |= CASE_BIT[c];
  return m;
}

// ---- first names: reverse index generated from the lexicon -----------------------------------------------------

interface FirstFormHit {
  entry: FirstNameEntry;
  cases: number;
}
let FIRST_FORMS: Map<string, FirstFormHit[]> | null = null;
let FIRST_FORMS_FOLDED: Map<string, FirstFormHit[]> | null = null;

function firstForms(): Map<string, FirstFormHit[]> {
  if (FIRST_FORMS) return FIRST_FORMS;
  const m = new Map<string, FirstFormHit[]>();
  const f = new Map<string, FirstFormHit[]>();
  for (const entries of firstNameLexicon().values()) {
    for (const entry of entries) {
      const p = paradigm(entry.lemma, entry.cls, entry.oblique);
      const byForm = new Map<string, number>();
      for (const c of CASES) {
        const k = p[c].toLowerCase();
        byForm.set(k, (byForm.get(k) ?? 0) | CASE_BIT[c]);
      }
      for (const [k, cases] of byForm) {
        (m.get(k) ?? m.set(k, []).get(k)!).push({ entry, cases });
        const fk = foldKey(k);
        (f.get(fk) ?? f.set(fk, []).get(fk)!).push({ entry, cases });
      }
    }
  }
  FIRST_FORMS_FOLDED = f;
  return (FIRST_FORMS = m);
}

const firstCache = new Map<string, WordAnalysis[]>();

/**
 * Analyse a token as a GIVEN NAME using the lexicon (exact spelling first, then diacritic-insensitive).
 * Returns [] for unknown names.
 */
export function analyzeFirstName(token: string): WordAnalysis[] {
  const t = token.toLowerCase();
  const hit = firstCache.get(t);
  if (hit) return hit;
  let hits = firstForms().get(t);
  if (!hits) hits = FIRST_FORMS_FOLDED!.get(foldKey(t));
  const out: WordAnalysis[] = (hits ?? []).map(({ entry, cases }) => ({
    lemma: entry.lemma,
    cls: entry.cls,
    gender: entry.gender,
    cases,
    oblique: entry.oblique,
    key: foldKey(entry.lemma),
    source: "lexicon" as const,
    origin: entry.origin,
  }));
  firstCache.set(t, out);
  return out;
}

export function isKnownFirstNameForm(token: string): boolean {
  return analyzeFirstName(token).length > 0;
}

// ---- surnames (and unknown given names): rules + verification ----------------------------------------------------

interface Cand {
  lemma: string;
  cls: DeclClass;
  oblique?: string;
}

/** Reverse soft stems / alternations / fleeting e: oblique stem → possible m-cons lemmas (each with its oblique). */
function mConsLemmas(o: string): Cand[] {
  const out: Cand[] = [{ lemma: o, cls: "m-cons" }];
  const l = o.toLowerCase();
  // soft stems: Banasi → Banaś, Kwietni → (not handled), Gołębi → Gołęb (+ ą/ę below)
  const soft = /^(.*?)(dzi|si|ci|ni|zi|bi|pi|wi|mi|fi)$/.exec(l);
  const bases: Array<[string, string | undefined]> = [[o, undefined]];
  if (soft && soft[1].length >= 2) {
    const pre = o.slice(0, soft[1].length);
    const back: Record<string, string> = {
      dzi: "dź",
      si: "ś",
      ci: "ć",
      ni: "ń",
      zi: "ź",
      bi: "b",
      pi: "p",
      wi: "w",
      mi: "m",
      fi: "f",
    };
    const lemma = pre + back[soft[2]];
    out.push({ lemma, cls: "m-cons", oblique: o });
    bases.push([lemma, o]);
  }
  for (const [base, obl] of bases) {
    const bl = base.toLowerCase();
    // fleeting e: Dudk → Dudek, Pawł → Paweł, Wróbl → Wróbel, Kacpr → Kacper, Wawrzyńc → Wawrzyniec
    const fe = /^(.*[^aąeęioóuy])([kcłlrnń])$/.exec(bl);
    if (fe && fe[1].length >= 2) {
      const pre = base.slice(0, fe[1].length);
      const lastCh = base.slice(-1);
      if (/ń$/.test(pre)) out.push({ lemma: pre.slice(0, -1) + "nie" + lastCh, cls: "m-cons", oblique: obl ?? base });
      else out.push({ lemma: pre + "e" + lastCh, cls: "m-cons", oblique: obl ?? base });
    }
    // ą → ę alternation in the last syllable (Gołąb → Gołęb-), ó → o (Mróz → Mroz-)
    const ei = bl.lastIndexOf("ę");
    if (ei >= 0 && ei >= bl.length - 3)
      out.push({ lemma: base.slice(0, ei) + "ą" + base.slice(ei + 1), cls: "m-cons", oblique: obl ?? base });
    const oi = bl.lastIndexOf("o");
    if (oi >= 0 && oi === bl.length - 2)
      out.push({ lemma: base.slice(0, oi) + "ó" + base.slice(oi + 1), cls: "m-cons", oblique: obl ?? base });
  }
  return out;
}

function surnameCandidates(token: string): Cand[] {
  const t = token;
  const l = t.toLowerCase();
  const n = l.length;
  const cands: Cand[] = [];
  const cut = (k: number) => t.slice(0, n - k);
  const endsC = (s: string) => /[bcćdfghjklłmnńprsśtwzźż]$/.test(s);

  // --- adjectival masculine (Kowalski, Kowalskiego, Kowalskiemu, Kowalskim; Wolny, Wolnego)
  if (/(ski|cki|dzki|ny|ły|ty|wy|ki|gi)$/.test(l)) cands.push({ lemma: t, cls: "m-adj" });
  if (/ego$/.test(l) && n > 5) {
    cands.push({ lemma: cut(3), cls: "m-adj" });
    cands.push({ lemma: cut(3) + "y", cls: "m-adj" });
  }
  if (/emu$/.test(l) && n > 5) {
    cands.push({ lemma: cut(3), cls: "m-adj" });
    cands.push({ lemma: cut(3) + "y", cls: "m-adj" });
  }
  if (/[iy]m$/.test(l) && n > 4) cands.push({ lemma: cut(1), cls: "m-adj" });
  // --- adjectival feminine (Kowalska, Kowalskiej, Kowalską)
  if (/(ska|cka|dzka|na|ła|ta|wa)$/.test(l)) cands.push({ lemma: t, cls: "f-adj" });
  if (/[kg]iej$/.test(l)) cands.push({ lemma: cut(3) + "a", cls: "f-adj" });
  else if (/ej$/.test(l) && n > 4) cands.push({ lemma: cut(2) + "a", cls: "f-adj" });
  if (/ą$/.test(l) && n > 3) cands.push({ lemma: cut(1) + "a", cls: "f-adj" });
  // --- -a nouns (Zaręba, Sikora, Kępa; also unknown female given names)
  if (/a$/.test(l)) cands.push({ lemma: t, cls: "a-noun" });
  if (/[yiąęo]$/.test(l) && n > 2) cands.push({ lemma: cut(1) + "a", cls: "a-noun" });
  if (/[aeouy]i$/.test(l)) cands.push({ lemma: cut(1) + "ja", cls: "a-noun" }); // Mai → Maja
  if (/(ni|si|ci|zi)$/.test(l)) cands.push({ lemma: t + "a", cls: "a-noun" }); // Kseni → Ksenia
  const aRev: Array<[RegExp, number, string]> = [
    [/ce$/, 2, "ka"],
    [/dze$/, 3, "ga"],
    [/sze$/, 3, "cha"],
    [/rze$/, 2, "a"],
    [/ście$/, 4, "sta"],
    [/ździe$/, 5, "zda"],
    [/cie$/, 3, "ta"],
    [/dzie$/, 4, "da"],
    [/śle$/, 3, "sła"],
    [/le$/, 2, "ła"],
    [/ie$/, 2, "a"],
  ];
  for (const [re, k, add] of aRev) if (re.test(l) && n - k >= 2) cands.push({ lemma: cut(k) + add, cls: "a-noun" });
  // --- consonant-final masculine nouns (Nowak, Nowaka, Nowakowi, Nowakiem, Nowaku, Mazurze, Lisie, Gołębia)
  const obliques: string[] = [];
  if (endsC(l)) cands.push(...mConsLemmas(t)); // nominative (with soft/fleeting candidates for verification)
  if (/owi$/.test(l) && n > 4) obliques.push(cut(3));
  if (/iem$/.test(l) && n > 4) {
    obliques.push(cut(3));
    obliques.push(cut(2));
  } else if (/em$/.test(l) && n > 3) obliques.push(cut(2));
  if (/a$/.test(l) && n > 2) obliques.push(cut(1));
  if (/u$/.test(l) && n > 2) obliques.push(cut(1));
  const locRev: Array<[RegExp, number, string]> = [
    [/rze$/, 2, ""],
    [/ście$/, 4, "st"],
    [/ździe$/, 5, "zd"],
    [/cie$/, 3, "t"],
    [/dzie$/, 4, "d"],
    [/śle$/, 3, "sł"],
    [/źle$/, 3, "zł"],
    [/śnie$/, 4, "sn"],
    [/le$/, 2, "ł"],
    [/ie$/, 2, ""],
  ];
  for (const [re, k, add] of locRev) if (re.test(l) && n - k >= 2) obliques.push(cut(k) + add);
  for (const o of obliques) {
    const ol = o.toLowerCase();
    if (endsC(ol) || /[bcćdfghjklłmnńprsśtwzźż]i$/.test(ol)) cands.push(...mConsLemmas(o));
  }
  // --- indeclinable (female consonant surnames, foreign names); -a words are covered by the a-noun reading
  if (!/a$/.test(l)) cands.push({ lemma: t, cls: "indecl" });
  return cands;
}

const surnameCache = new Map<string, WordAnalysis[]>();

/** Valid nominative shapes for masculine adjectives: -ki/-gi, -y after a non-velar, soft -i (Antoni). */
const M_ADJ_VALID = /([kg]i|[^kgiy]y|[^kgaeiouyąęó]i)$/i;

/** Plausibility of a surname lemma in a class (0 = neutral). Rejects impossible shapes with -Infinity. */
function plausibility(c: Cand, token: string, cases: number): number {
  const l = c.lemma.toLowerCase();
  const t = token.toLowerCase();
  switch (c.cls) {
    case "m-adj":
      return M_ADJ_VALID.test(l) ? (/(ski|cki|dzki)$/.test(l) ? 0.3 : 0) : -Infinity;
    case "f-adj":
      return /(ska|cka|dzka)$/.test(l) ? 0.3 : -0.3;
    case "a-noun":
      return /(ska|cka|dzka)$/.test(l) ? -1.5 : 0;
    case "m-cons":
      if (/[aeiouyąęó]$/.test(l)) return -Infinity;
      if (/(sk|ck|dzk)$/.test(l)) return -1.5;
      if (/i$/.test(l) || /(sek|cek|dzek)$/.test(l)) return -1;
      return 0;
    case "indecl":
      if (cases !== ALL_CASES) return 0;
      if (/[aeiouyąę]$/.test(t)) return -0.5; // vowel-final: looks like an inflected form
      if (/(owi|iem|em)$/.test(t)) return -0.8; // Nowakiem/Krukowi as a female surname: unlikely
      return 0;
    default:
      return 0;
  }
}

function genderOf(cls: DeclClass, lemma: string): Gender | "u" {
  switch (cls) {
    case "m-cons":
    case "m-adj":
      return "m";
    case "f-adj":
      return "f";
    case "indecl":
      return /[bcćdfghjklłmnńprsśtwxzźż]$/i.test(lemma) ? "f" : "u";
    default:
      return "u";
  }
}

/**
 * Analyse a token as a SURNAME (or an unknown given name). Every returned analysis is verified: the token is
 * in the generated paradigm of `lemma` at `cases`. Results are cached per token.
 */
export function analyzeSurname(tokenIn: string): WordAnalysis[] {
  const cached = surnameCache.get(tokenIn);
  if (cached) return cached;
  const token = caseStyleOf(tokenIn) === "upper" ? titleCase(tokenIn) : tokenIn;
  const out: WordAnalysis[] = [];
  const seen = new Set<string>();
  for (const c of surnameCandidates(token)) {
    if (c.lemma.length < 2) continue;
    const p = paradigm(c.lemma, c.cls, c.oblique);
    const cases = casesFor(p, token);
    if (!cases || cases === CASE_BIT.voc) continue; // vocative-only surname readings are noise in documents
    const penalty = plausibility(c, token, cases);
    if (penalty === -Infinity) continue;
    const id = `${c.cls}|${c.lemma}|${c.oblique ?? ""}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const gender = genderOf(c.cls, c.lemma);
    const keyLemma = c.cls === "f-adj" ? adjMasculine(c.lemma) : c.lemma;
    out.push({
      lemma: c.lemma,
      cls: c.cls,
      gender,
      cases,
      oblique: c.oblique,
      key: foldKey(keyLemma),
      source: "rule",
      penalty,
    });
  }
  surnameCache.set(tokenIn, out);
  return out;
}

/** Analyse a hyphenated surname part by part ("Kamińskiego-Kruka"): gender-agreeing combinations, cases ANDed. */
export function analyzeSurnameCompound(token: string): WordAnalysis[] {
  if (!token.includes("-")) return analyzeSurname(token);
  const parts = token.split("-").filter(Boolean);
  if (parts.length < 2) return analyzeSurname(token.replace(/-/g, ""));
  let acc: Array<{
    lemmas: string[];
    keys: string[];
    cls: DeclClass[];
    gender: Gender | "u";
    cases: number;
    penalty: number;
  }> = [{ lemmas: [], keys: [], cls: [], gender: "u", cases: ALL_CASES, penalty: 0 }];
  for (const part of parts) {
    const as = analyzeSurname(part);
    const next: typeof acc = [];
    for (const a of acc) {
      for (const b of as) {
        if (a.gender !== "u" && b.gender !== "u" && a.gender !== b.gender) continue;
        const cases = a.cases & b.cases;
        if (!cases) continue;
        next.push({
          lemmas: [...a.lemmas, b.lemma],
          keys: [...a.keys, b.key],
          cls: [...a.cls, b.cls],
          gender: a.gender === "u" ? b.gender : a.gender,
          cases,
          penalty: a.penalty + (b.penalty ?? 0),
        });
      }
    }
    acc = next;
    if (acc.length > 64) acc = acc.slice(0, 64);
  }
  return acc.map(
    (a) =>
      ({
        lemma: a.lemmas.join("-"),
        cls: a.cls[0],
        gender: a.gender,
        cases: a.cases,
        key: a.keys.join("-"),
        source: "rule" as const,
        partClasses: a.cls,
        penalty: a.penalty,
      }) as WordAnalysis & { partClasses: DeclClass[] },
  );
}

/** Rough class of a surname lemma (nominative), used to pick a surrogate of the same class. */
export function surnameClassOf(lemma: string, gender: Gender | "u"): DeclClass {
  const l = lemma.toLowerCase();
  if (/(ski|cki|dzki)$/.test(l)) return "m-adj";
  if (/(ska|cka|dzka)$/.test(l)) return "f-adj";
  if (/a$/.test(l)) return "a-noun";
  if (/[bcćdfghjklłmnńprsśtwxzźż]$/.test(l)) return gender === "f" ? "indecl" : "m-cons";
  return "indecl";
}
