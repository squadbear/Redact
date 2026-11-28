// Rule-based PII detectors that complement the bards.ai model: PL/EU identifiers with checksum validation,
// contact data with unambiguous formats, and document references gated by context words.
//
// Pure TS (no DOM, no Node APIs). Every detector returns RuleSpan (a Span with score 1 plus provenance).
//
// Precision policy (each rule documents its own rationale next to its definition):
//  - A checksum-bearing identifier is accepted when its checksum (and structure, e.g. the PESEL birth date) is valid,
//    usually without context. If the checksum fails it is only accepted when the identifier's own keyword stands right
//    in front of it ("PESEL 72080718831", "NIP: 521-883-78-44") - a typo in a real document is still personal data.
//  - Identifiers without a checksum (KRS, plates, passports, case numbers, invoice numbers...) need a context word
//    or a format that is unique in practice (KSeF numbers, invoice prefixes like FV/2025/03/001).
//  - Legal citations (statutes, Dz.U., case law) are never produced; `findLegalCitations` lists them so callers can
//    drop model spans inside them (dates and case numbers inside citations are not personal data).
//
// `mergeSpans(model, rules)` resolves conflicts between model output and rule output (see its doc comment).

import type { PiiLabel, Span } from "../types";

// ---------------------------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------------------------

export type RuleId =
  | "email"
  | "url"
  | "ipv4"
  | "ipv6"
  | "iban"
  | "nrb"
  | "payment-card"
  | "pesel"
  | "nip"
  | "regon"
  | "krs"
  | "vat-eu"
  | "hrb"
  | "uk-company"
  | "id-card"
  | "passport"
  | "driving-licence"
  | "imei"
  | "kw"
  | "ksef"
  | "case-signature"
  | "invoice-number"
  | "doc-number"
  | "phone-intl"
  | "phone-pl"
  | "plate"
  | "postal-address";

export interface RuleSpan extends Span {
  score: 1;
  rule: RuleId;
  /** true when a checksum (or equivalent structural check) passed; false when accepted on context/format only. */
  validated: boolean;
}

export interface RuleOptions {
  /** Disable individual rules (all enabled by default). */
  disable?: ReadonlyArray<RuleId>;
}

// ---------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------

const digitsOf = (s: string): string => s.replace(/\D/g, "");
/** Space characters that may separate groups inside an identifier (NBSP and narrow NBSP are common in PDFs). */
const SP = "[ \\u00a0\\u202f]";

function before(text: string, start: number, n: number): string {
  return text.slice(Math.max(0, start - n), start);
}

/** Context test on the `n` characters in front of `start` (on the same paragraph: stops at a blank line). */
function ctx(text: string, start: number, re: RegExp, n = 40): boolean {
  let w = before(text, start, n);
  const bl = w.lastIndexOf("\n\n");
  if (bl >= 0) w = w.slice(bl + 2);
  return re.test(w);
}

// ---------------------------------------------------------------------------------------------------------------
// Validators (exported for tests and for the UI's manual-mark dialog)
// ---------------------------------------------------------------------------------------------------------------

const PESEL_W = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3];

/** PESEL: 11 digits, weights 1-3-7-9, plus a real birth date (month offsets 80/0/20/40/60 for 1800..2299). */
export function isValidPesel(s: string): boolean {
  const d = digitsOf(s);
  if (d.length !== 11) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += Number(d[i]) * PESEL_W[i];
  if ((10 - (sum % 10)) % 10 !== Number(d[10])) return false;
  const yy = Number(d.slice(0, 2));
  let mm = Number(d.slice(2, 4));
  const dd = Number(d.slice(4, 6));
  let century: number;
  if (mm >= 81 && mm <= 92) {
    century = 1800;
    mm -= 80;
  } else if (mm >= 1 && mm <= 12) century = 1900;
  else if (mm >= 21 && mm <= 32) {
    century = 2000;
    mm -= 20;
  } else if (mm >= 41 && mm <= 52) {
    century = 2100;
    mm -= 40;
  } else if (mm >= 61 && mm <= 72) {
    century = 2200;
    mm -= 60;
  } else return false;
  const year = century + yy;
  const dim = new Date(Date.UTC(year, mm, 0)).getUTCDate();
  return dd >= 1 && dd <= dim;
}

const NIP_W = [6, 5, 7, 2, 3, 4, 5, 6, 7];

/** NIP: 10 digits, weights 6-5-7-2-3-4-5-6-7, mod 11 (remainder 10 never issued). Optional "PL" prefix. */
export function isValidNip(s: string): boolean {
  const d = digitsOf(s.replace(/^\s*PL/i, ""));
  if (d.length !== 10) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(d[i]) * NIP_W[i];
  const c = sum % 11;
  return c !== 10 && c === Number(d[9]);
}

const R9 = [8, 9, 2, 3, 4, 5, 6, 7];
const R14 = [2, 4, 8, 5, 0, 9, 7, 3, 6, 1, 2, 4, 8];
const regonCheck = (d: string, w: number[]): number => {
  let s = 0;
  for (let i = 0; i < w.length; i++) s += Number(d[i]) * w[i];
  const c = s % 11;
  return c === 10 ? 0 : c;
};

/** REGON: 9 digits (weights 8-9-2-3-4-5-6-7) or 14 digits (valid 9-digit base + weights 2-4-8-5-0-9-7-3-6-1-2-4-8). */
export function isValidRegon(s: string): boolean {
  const d = digitsOf(s);
  if (d.length === 9) return regonCheck(d, R9) === Number(d[8]);
  if (d.length === 14) return isValidRegon(d.slice(0, 9)) && regonCheck(d, R14) === Number(d[13]);
  return false;
}

/** IBAN lengths (EU/EEA + GB, CH and a few neighbours). Unknown countries fall back to 15..34. */
const IBAN_LEN: Record<string, number> = {
  AD: 24,
  AT: 20,
  BE: 16,
  BG: 22,
  CH: 21,
  CY: 28,
  CZ: 24,
  DE: 22,
  DK: 18,
  EE: 20,
  ES: 24,
  FI: 18,
  FO: 18,
  FR: 27,
  GB: 22,
  GI: 23,
  GL: 18,
  GR: 27,
  HR: 21,
  HU: 28,
  IE: 22,
  IS: 26,
  IT: 27,
  LI: 21,
  LT: 20,
  LU: 20,
  LV: 21,
  MC: 27,
  MT: 31,
  NL: 18,
  NO: 15,
  PL: 28,
  PT: 25,
  RO: 24,
  SE: 24,
  SI: 19,
  SK: 24,
  SM: 27,
  UA: 29,
  VA: 22,
  XK: 20,
  AL: 28,
  BA: 20,
  ME: 22,
  MK: 19,
  RS: 22,
  MD: 24,
  TR: 26,
};

function mod97(s: string): number {
  let r = 0;
  for (const ch of s) {
    const code = ch.charCodeAt(0);
    const v = code >= 65 ? String(code - 55) : ch;
    for (const c of v) r = (r * 10 + (c.charCodeAt(0) - 48)) % 97;
  }
  return r;
}

/** IBAN: country length table + ISO 13616 mod-97 == 1. Spaces ignored. */
export function isValidIban(s: string): boolean {
  const t = s.replace(/[\s\u00a0\u202f-]/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(t)) return false;
  const len = IBAN_LEN[t.slice(0, 2)];
  if (len ? t.length !== len : t.length < 15 || t.length > 34) return false;
  return mod97(t.slice(4) + t.slice(0, 4)) === 1;
}

/** Polish NRB (26 digits, IBAN without "PL"). */
export const isValidNrb = (s: string): boolean => {
  const d = digitsOf(s);
  return d.length === 26 && isValidIban("PL" + d);
};

const letterVal = (c: string): number => c.charCodeAt(0) - 55; // A=10 ... Z=35
const IDC_W = [7, 3, 1, 9, 7, 3, 1, 7, 3];

/** Polish ID card (dowód osobisty): AAA + 6 digits; 4th char is the check digit (weights 7-3-1-9-7-3-1-7-3 mod 10 == 0). */
export function isValidPlIdCard(s: string): boolean {
  const t = s.replace(/[\s\u00a0]/g, "").toUpperCase();
  if (!/^[A-Z]{3}\d{6}$/.test(t)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += (i < 3 ? letterVal(t[i]) : Number(t[i])) * IDC_W[i];
  return sum % 10 === 0;
}

const PASS_W = [7, 3, 9, 1, 7, 3, 1, 7, 3];

/** Polish passport: AA + 7 digits; 3rd char is the check digit (weights 7-3-9-1-7-3-1-7-3 mod 10 == 0). */
export function isValidPlPassport(s: string): boolean {
  const t = s.replace(/[\s\u00a0]/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{7}$/.test(t)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += (i < 2 ? letterVal(t[i]) : Number(t[i])) * PASS_W[i];
  return sum % 10 === 0;
}

/** Luhn checksum (payment cards, IMEI). */
export function luhn(s: string): boolean {
  const d = digitsOf(s);
  if (d.length < 2) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let x = d.charCodeAt(d.length - 1 - i) - 48;
    if (i % 2 === 1) {
      x *= 2;
      if (x > 9) x -= 9;
    }
    sum += x;
  }
  return sum % 10 === 0;
}

const KW_VAL: Record<string, number> = {
  X: 10,
  A: 11,
  B: 12,
  C: 13,
  D: 14,
  E: 15,
  F: 16,
  G: 17,
  H: 18,
  I: 19,
  J: 20,
  K: 21,
  L: 22,
  M: 23,
  N: 24,
  O: 25,
  P: 26,
  R: 27,
  S: 28,
  T: 29,
  U: 30,
  W: 31,
  Y: 32,
  Z: 33,
};

/** Land register number (księga wieczysta) "WA1M/00012345/6": weights 1-3-7 over court code + number, mod 10. */
export function isValidKw(s: string): boolean {
  const m = /^([A-Z0-9]{4})\/(\d{8})\/(\d)$/.exec(s.trim().toUpperCase());
  if (!m) return false;
  const body = m[1] + m[2];
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const c = body[i];
    const v = c >= "0" && c <= "9" ? Number(c) : KW_VAL[c];
    if (v === undefined) return false;
    sum += v * [1, 3, 7][i % 3];
  }
  return sum % 10 === Number(m[3]);
}

/** German USt-IdNr: DE + 9 digits, ISO 7064 MOD 11,10. */
export function isValidDeVat(s: string): boolean {
  const m = /^DE(\d{8})(\d)$/.exec(s.replace(/[\s\u00a0]/g, "").toUpperCase());
  if (!m) return false;
  let p = 10;
  for (const ch of m[1]) {
    let x = (Number(ch) + p) % 10;
    if (x === 0) x = 10;
    p = (2 * x) % 11;
  }
  const c = 11 - p;
  return (c === 10 ? 0 : c) === Number(m[2]);
}

/** UK VAT: GB + 9 digits, weights 8..2 + check pair; mod 97 (legacy) or mod 9755 (new scheme). */
export function isValidGbVat(s: string): boolean {
  const d = digitsOf(s);
  if (d.length !== 9 && d.length !== 12) return false;
  let t = 0;
  for (let i = 0; i < 7; i++) t += Number(d[i]) * (8 - i);
  const chk = Number(d.slice(7, 9));
  return (t + chk) % 97 === 0 || (t + chk + 55) % 97 === 0;
}

/** EU VAT number formats (after the country prefix, separators removed). */
const VAT_FORMAT: Record<string, RegExp> = {
  AT: /^U\d{8}$/,
  BE: /^[01]\d{9}$/,
  BG: /^\d{9,10}$/,
  CY: /^\d{8}[A-Z]$/,
  CZ: /^\d{8,10}$/,
  DE: /^\d{9}$/,
  DK: /^\d{8}$/,
  EE: /^\d{9}$/,
  EL: /^\d{9}$/,
  ES: /^[A-Z0-9]\d{7}[A-Z0-9]$/,
  FI: /^\d{8}$/,
  FR: /^[A-HJ-NP-Z0-9]{2}\d{9}$/,
  HR: /^\d{11}$/,
  HU: /^\d{8}$/,
  IE: /^\d[A-Z0-9+*]\d{5}[A-Z]{1,2}$/,
  IT: /^\d{11}$/,
  LT: /^(\d{9}|\d{12})$/,
  LU: /^\d{8}$/,
  LV: /^\d{11}$/,
  MT: /^\d{8}$/,
  NL: /^\d{9}B\d{2}$/,
  PL: /^\d{10}$/,
  PT: /^\d{9}$/,
  RO: /^\d{2,10}$/,
  SE: /^\d{12}$/,
  SI: /^\d{8}$/,
  SK: /^\d{10}$/,
  GB: /^(\d{9}|\d{12})$/,
  XI: /^(\d{9}|\d{12})$/,
};

/** EU VAT id: format per country; checksum where implemented (PL, DE, GB/XI). Returns null if the format fails. */
export function checkEuVat(s: string): { valid: boolean; checksum: boolean } | null {
  const t = s.replace(/[\s\u00a0.-]/g, "").toUpperCase();
  const cc = t.slice(0, 2);
  const rest = t.slice(2);
  const fmt = VAT_FORMAT[cc];
  if (!fmt || !fmt.test(rest)) return null;
  if (cc === "PL") return { valid: isValidNip(rest), checksum: true };
  if (cc === "DE") return { valid: isValidDeVat(t), checksum: true };
  if (cc === "GB" || cc === "XI") return { valid: isValidGbVat(rest), checksum: true };
  return { valid: true, checksum: false };
}

// ---------------------------------------------------------------------------------------------------------------
// Legal citations (negative rule)
// ---------------------------------------------------------------------------------------------------------------

const PL_MONTHS = "stycznia|lutego|marca|kwietnia|maja|czerwca|lipca|sierpnia|września|października|listopada|grudnia";
const CITATION_RES: RegExp[] = [
  // art. 471 k.c.; art. 98 § 1¹ k.p.c.; art. 10 ust. 1 pkt 1 ustawy ...; art. 187 § 1 pkt 3 k.p.c.
  /\bart\.\s*\d+[a-z]?[¹²³⁴⁵⁶⁷⁸⁹⁰]*(?:\s*(?:§|ust\.|pkt|lit\.|zd\.|i|oraz|,)\s*\d+[a-z]?[¹²³⁴⁵⁶⁷⁸⁹⁰]*)*(?:\s*(?:k\.?c\.|k\.?p\.?c\.|k\.?p\.?k\.|k\.?k\.|k\.?p\.?a\.|k\.?r\.?o\.|k\.?s\.?h\.|k\.?p\.|k\.?w\.|o\.?p\.|p\.?p\.?s\.?a\.))?/giu,
  // Dz.U. z 2020 r. poz. 8 ; Dz. U. Nr 16, poz. 93
  /\bDz\.\s?U\.(?:\s*(?:UE\s*)?(?:z\s*\d{4}\s*r\.|Nr\s*\d+|L\s*\d+)[,.]?)*\s*(?:poz\.|s\.)\s*\d+/gu,
  // ustawy z dnia 23 kwietnia 1964 r.; rozporządzenia Ministra ... z dnia 22 października 2015 r.
  new RegExp(
    `\\b(?:ustaw\\p{L}*|rozporządzeni\\p{L}*|dyrektyw\\p{L}*|obwieszczeni\\p{L}*|uchwał\\p{L}*|kodeks\\p{L}*)(?:\\s+[\\p{L}()\\-–,]+){0,14}?\\s+z\\s+dnia\\s+\\d{1,2}\\s+(?:${PL_MONTHS})\\s+\\d{4}\\s*r\\.`,
    "giu",
  ),
  // wyrok Sądu Najwyższego z dnia 26 maja 2017 r., I CSK 470/16; postanowienie SN z dnia ...; uchwała ... III CZP 1/20
  new RegExp(
    `\\b(?:wyrok\\p{L}*|postanowieni\\p{L}*|uchwał\\p{L}*)\\s+(?:(?:Sądu|SN|SA|NSA|WSA|TK|TSUE|ETS|ETPC|Trybunału|Naczelnego)[\\p{L}\\s.]{0,60}?)?z\\s+dnia\\s+\\d{1,2}\\s+(?:${PL_MONTHS})\\s+\\d{4}\\s*r\\.(?:,?\\s*(?:sygn\\.\\s*(?:akt\\s*)?)?[IVXL]{1,5}\\s+[A-Z][A-Za-z]{0,4}\\s+\\d{1,5}\\/\\d{2,4})?(?:,?\\s*C-\\d+\\/\\d{2})?`,
    "gu",
  ),
  // bare SN/NSA signature right after a citation-like comma: ", IV CSK 166/12" preceded by "r."
  /(?<=r\.,\s{0,2})[IVXL]{1,5}\s+(?:CSK|CSKP|CNP|CNPP|CZP|CK|PK|KK|KZP|UK|PSK|PZP|PUG|GSK|FSK|OSK|OPS|ACa|AGa|Ca|Ga)\s+\d{1,5}\/\d{2,4}/gu,
  // EU law: (UE) 2016/679, Regulation (EU) 2016/679, Directive 2006/112/EC, C-311/18
  /\b(?:rozporządzeni\p{L}*|dyrektyw\p{L}*|Regulation|Directive|Verordnung|Richtlinie)?\s*(?:Parlamentu Europejskiego i Rady\s*|\(UE\)|\(EU\)|\(EG\)|\(WE\))?\s*(?:\(UE\)|\(EU\)|\(EG\)|\(WE\))\s*(?:nr\s*|No\s*)?\d{3,4}\/\d{1,4}/gu,
  /\b(?:Council\s+)?Directive\s+\d{2,4}\/\d{1,4}\/E[CUG]\b/gu,
  /\b(?:Case|sprawa|sprawie|Rs\.)\s+C-\d{1,4}\/\d{2}\b/gu,
  /\bC-\d{1,4}\/\d{2}\b/gu,
  // German: § 288 Abs. 2 BGB; Art. 6 Abs. 1 lit. b DSGVO; § 4 Nr. 1b UStG
  /(?:§§?|Art\.)\s*\d+[a-z]?(?:\s*(?:Abs\.|Nr\.|S\.|lit\.|Satz)\s*\d*[a-z]?)*\s*(?:BGB|HGB|UStG|DSGVO|ZPO|StGB|GmbHG|AktG|InsO|AO|EStG|GG)\b/gu,
];

/** Courts, registers and public offices: public authorities, not personal data (corpus policy: courts are decoys). */
const PUBLIC_BODY_RES: RegExp[] = [
  // Sąd Rejonowy dla m.st. Warszawy w Warszawie; Sądu Okręgowego w Poznaniu; Sąd Rejonowy Gdańsk-Północ w Gdańsku
  /\bS[ąa]d(?:u|em|zie|owi|y|ów)?\s+(?:Rejonow|Okręgow|Apelacyjn|Najwyższ|Wojewódzk|Naczeln|Gospodarcz)\p{L}*(?:\s+Administracyjn\p{L}*)?(?:\s+dla\s+(?:m\.\s?st\.\s+)?\p{Lu}[\p{L}.-]+(?:[ -]\p{Lu}[\p{L}.-]+)*|\s+\p{Lu}[\p{L}]+-\p{Lu}[\p{L}]+)?(?:\s+w\s+\p{Lu}[\p{L}]+(?:[ -]\p{Lu}[\p{L}]+)?)?(?:,?\s+[IVXL]{1,6}\s+Wydzia\p{L}*(?:\s+\p{L}+){1,2})?/gu,
  /\b(?:Amtsgericht|Landgericht|Oberlandesgericht|Arbeitsgericht|Bundesgerichtshof|Finanzgericht)(?:\s+\p{Lu}[\p{L}-]+)?/gu,
  /\b(?:High Court of Justice|County Court at \p{Lu}\p{L}+|Supreme Court|Court of Appeal|Crown Court at \p{Lu}\p{L}+)/gu,
  /\b(?:Trybunał\p{L}*\s+(?:Konstytucyjn|Sprawiedliwości)\p{L}*(?:\s+Unii\s+Europejskiej)?|TSUE)\b/gu,
  // registers and offices
  /\bKrajow\p{L}*\s+Rejestr\p{L}*\s+(?:Sądow|Karn|Długów)\p{L}*|\bCentraln\p{L}*\s+Ewidencj\p{L}*\s+i\s+Informacji\s+o\s+Działalności\s+Gospodarczej\b/gu,
  /\b(?:Rzeczypospolitej|Rzeczpospolit\p{L}*)\s+Polsk\p{L}*|\bRZECZYPOSPOLITEJ\s+POLSKIEJ\b|\bSkarb\p{L}*\s+Państwa\b/gu,
  /\b(?:Prezes\p{L}*\s+)?Urz\p{L}*\s+(?:Ochrony\s+Danych\s+Osobowych|Skarbow\p{L}*|Patentow\p{L}*|Miasta(?:\s+Stołecznego)?\s+\p{Lu}\p{L}+|Ochrony\s+Konkurencji\s+i\s+Konsumentów)\b/gu,
  /\b(?:Okręgow\p{L}*\s+Izb\p{L}*\s+Radców\s+Prawnych|Okręgow\p{L}*\s+Rad\p{L}*\s+Adwokack\p{L}*|Naczeln\p{L}*\s+Rad\p{L}*\s+Adwokack\p{L}*|Krajow\p{L}*\s+Izb\p{L}*\s+Radców\s+Prawnych)(?:\s+w\s+\p{Lu}\p{L}+)?/gu,
  /\bInformation Commissioner's Office\b|\bFinanzamt(?:\s+\p{Lu}[\p{L}-]+)?/gu,
];

function collectRanges(text: string, res: RegExp[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const re of res) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      let s = m.index;
      let e = s + m[0].length;
      while (s < e && /\s/u.test(text[s])) s++;
      while (e > s && /[\s,]/u.test(text[e - 1])) e--;
      if (e - s >= 4) out.push([s, e]);
    }
  }
  return out;
}

function mergeRanges(out: Array<[number, number]>): Array<[number, number]> {
  out.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Array<[number, number]> = [];
  for (const r of out) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}

/** Statute / regulation / case-law citations: [start, end) ranges. Model spans inside them are not personal data. */
export function findLegalCitations(text: string): Array<[number, number]> {
  return mergeRanges(collectRanges(text, CITATION_RES));
}

/** Court names, public registers and offices: [start, end) ranges (public authorities are not personal data). */
export function findPublicBodies(text: string): Array<[number, number]> {
  return mergeRanges(collectRanges(text, PUBLIC_BODY_RES));
}

/** Legal citations + public bodies: the default `suppress` input of mergeSpans. */
export function findNonPersonalRanges(text: string): Array<[number, number]> {
  return mergeRanges([...collectRanges(text, CITATION_RES), ...collectRanges(text, PUBLIC_BODY_RES)]);
}

// ---------------------------------------------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------------------------------------------

interface Candidate {
  start: number;
  end: number;
  label: PiiLabel;
  rule: RuleId;
  validated: boolean;
  prio: number;
}

type Emit = (start: number, end: number, label: PiiLabel, validated: boolean) => void;

interface RuleDef {
  id: RuleId;
  /** Higher wins when two rule candidates overlap (validated candidates always beat unvalidated ones first). */
  prio: number;
  run: (text: string, emit: Emit) => void;
}

const NOT_ALNUM_BEFORE = "(?<![\\p{L}\\p{N}])";
const NOT_ALNUM_AFTER = "(?![\\p{L}\\p{N}])";
/** Rejects a digit group that continues as "-12", "/12", ",12" or ".12" (dates, amounts, longer codes). */
const NO_NUM_CONT = "(?![\\p{L}\\p{N}]|[\\-/.,]\\d)";
const NO_NUM_PREFIX = "(?<![\\p{L}\\p{N}\\-/.,+])";

const EMAIL_RE =
  /(?<![\p{L}\p{N}_.+-])[\p{L}\p{N}_.+-]+@[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*\.[A-Za-z]{2,}(?![\p{L}\p{N}_-])/gu;

const CURRENCY = new Set([
  "PLN",
  "EUR",
  "USD",
  "GBP",
  "CHF",
  "CZK",
  "SEK",
  "NOK",
  "DKK",
  "HUF",
  "RON",
  "BGN",
  "HRK",
  "ISK",
  "JPY",
  "CNY",
  "UAH",
  "RUB",
  "ZŁ",
]);
/** Upper-case abbreviations that look like plate district codes or ID-card series but are ordinary words. */
const ABBREV = new Set([
  ...CURRENCY,
  "NIP",
  "KRS",
  "ZUS",
  "VAT",
  "PKD",
  "PKO",
  "BIC",
  "REGON",
  "PESEL",
  "IBAN",
  "NRB",
  "SWIFT",
  "BDO",
  "CEO",
  "CFO",
  "GDPR",
  "RODO",
  "ISO",
  "EAN",
  "PCV",
  "PDF",
  "DOC",
  "TEL",
  "FAX",
  "WWW",
  "NR",
  "ART",
  "UST",
  "PKT",
  "POZ",
  "DZ",
  "SA",
  "SP",
  "KC",
  "KPC",
  "KP",
  "KSH",
  "OC",
  "AC",
  "NW",
  "CMR",
  "FV",
  "PO",
  "NO",
  "KW",
  "SN",
  "NSA",
  "WSA",
  "TK",
  "UE",
  "EU",
  "USA",
  "GB",
  "DE",
  "PL",
  "LP",
  "LP.",
  "RE",
]);

/** Upper-case words that are never a plate district code (district codes such as PO, NO, KR are real). */
const PLATE_STOP = new Set([
  ...CURRENCY,
  "NIP",
  "KRS",
  "ZUS",
  "VAT",
  "REGON",
  "PESEL",
  "IBAN",
  "NRB",
  "SWIFT",
  "BIC",
  "BDO",
  "GDPR",
  "RODO",
  "ISO",
  "EAN",
  "PDF",
  "TEL",
  "FAX",
  "WWW",
  "ART",
  "UST",
  "PKT",
  "POZ",
  "CMR",
  "SSO",
  "SSR",
  "SSA",
]);

const RULES: RuleDef[] = [
  // E-mail: '@' plus a dotted domain with an alphabetic TLD; identical to the decoder's regex.
  {
    id: "email",
    prio: 100,
    run(text, emit) {
      for (const m of text.matchAll(EMAIL_RE)) emit(m.index, m.index + m[0].length, "EMAIL_ADDRESS", true);
    },
  },
  // URL: explicit scheme or "www." prefix only (bare domains collide with abbreviations such as "k.c.").
  {
    id: "url",
    prio: 90,
    run(text, emit) {
      for (const m of text.matchAll(/(?<![\p{L}\p{N}@./])(?:https?:\/\/|www\.)[^\s<>"'()[\]{}„”«»|]+/giu)) {
        let e = m.index + m[0].length;
        while (e > m.index && /[.,;:!?)\]'"”]/u.test(text[e - 1])) e--;
        if (e - m.index > 8) emit(m.index, e, "URL", true);
      }
    },
  },
  // IPv4: 4 octets <= 255; section numbers ("1.2.3.4") are rejected unless "IP" is nearby: at least two octets
  // must have 2+ digits.
  {
    id: "ipv4",
    prio: 80,
    run(text, emit) {
      for (const m of text.matchAll(
        /(?<![\p{L}\p{N}.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\p{L}\p{N}]|\.\d)/gu,
      )) {
        const oct = [m[1], m[2], m[3], m[4]];
        if (oct.some((o) => Number(o) > 255 || (o.length > 1 && o[0] === "0"))) continue;
        const long = oct.filter((o) => o.length >= 2).length;
        if (long >= 2 || ctx(text, m.index, /\bIP\b|adres\p{L}* IP|IP[- ]?Adresse/iu, 30))
          emit(m.index, m.index + m[0].length, "IP_ADDRESS", true);
      }
    },
  },
  // IPv6: 8 hex groups, or 2-7 groups with one "::"; at least one group with a letter or 3+ digits (never a time).
  {
    id: "ipv6",
    prio: 80,
    run(text, emit) {
      for (const m of text.matchAll(
        /(?<![\p{L}\p{N}:])[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7}(?![\p{L}\p{N}:])/gu,
      )) {
        const v = m[0];
        const halves = v.split("::");
        if (halves.length > 2) continue;
        const groups = halves.flatMap((h) => (h ? h.split(":") : []));
        if (groups.some((g) => g.length === 0 || g.length > 4)) continue;
        const ok = halves.length === 2 ? groups.length >= 2 && groups.length <= 7 : groups.length === 8;
        if (ok && groups.some((g) => /[a-f]/i.test(g) || g.length >= 3))
          emit(m.index, m.index + v.length, "IP_ADDRESS", true);
      }
    },
  },
  // IBAN: country code + check digits + groups; mod-97 and the country's exact length. A failed checksum is only
  // accepted after a bank-account keyword (letters often contain typos in account numbers).
  {
    id: "iban",
    prio: 95,
    run(text, emit) {
      // groups may be separated by a space or by one line break (PDF text wraps long account numbers)
      const re = new RegExp(
        `${NOT_ALNUM_BEFORE}([A-Z]{2}\\d{2}(?:(?:${SP}|\\r?\\n)?[A-Z0-9]{4}){2,7}(?:(?:${SP}|\\r?\\n)?[A-Z0-9]{1,3})?)${NOT_ALNUM_AFTER}`,
        "gu",
      );
      for (const m of text.matchAll(re)) {
        const raw = m[1];
        const cc = raw.slice(0, 2);
        const len = IBAN_LEN[cc];
        if (!len) continue;
        // cut to the country's length (a following upper-case word may have been absorbed)
        let n = 0,
          e = 0;
        for (; e < raw.length && n < len; e++) if (/[A-Z0-9]/.test(raw[e])) n++;
        if (n < len) continue;
        if (e < raw.length && /[A-Z0-9]/.test(raw[e]) && !/\s/.test(raw[e - 1] ?? "")) continue;
        const v = raw.slice(0, e);
        if (isValidIban(v)) emit(m.index, m.index + e, "BANK_ACCOUNT_IDENTIFIER", true);
        else if (ctx(text, m.index, /IBAN|rachun\p{L}*|kont\p{L}*|account|Konto|Bankverbindung|nr\.?\s*rach/iu, 50))
          emit(m.index, m.index + e, "BANK_ACCOUNT_IDENTIFIER", false);
      }
    },
  },
  // Polish NRB (26 digits, usually "61 1090 1014 0000 0712 1981 2874"): validated as PL + digits; failed checksum
  // only after a bank-account keyword.
  {
    id: "nrb",
    prio: 94,
    run(text, emit) {
      const re = new RegExp(`${NO_NUM_PREFIX}(\\d{2}(?:(?:${SP}|\\r?\\n)?\\d{4}){6})${NOT_ALNUM_AFTER}`, "gu");
      for (const m of text.matchAll(re)) {
        if (isValidNrb(m[1])) emit(m.index, m.index + m[1].length, "BANK_ACCOUNT_IDENTIFIER", true);
        else if (ctx(text, m.index, /rachun\p{L}*|kont\p{L}*|account|IBAN|NRB|przelew/iu, 50))
          emit(m.index, m.index + m[1].length, "BANK_ACCOUNT_IDENTIFIER", false);
      }
    },
  },
  // Payment card: 13-19 digits, Luhn, issuer prefix (Visa 4, Mastercard 51-55/2221-2720, Amex 34/37, 6x).
  // Ungrouped digit runs additionally need a card keyword (Luhn alone passes 10% of random numbers).
  {
    id: "payment-card",
    prio: 85,
    run(text, emit) {
      const re = new RegExp(
        `${NO_NUM_PREFIX}(\\d{4}(?:[ \\u00a0-]\\d{4}){2}[ \\u00a0-]\\d{1,4}(?:[ \\u00a0-]\\d{1,3})?|\\d{13,19})${NO_NUM_CONT}`,
        "gu",
      );
      for (const m of text.matchAll(re)) {
        const d = digitsOf(m[1]);
        if (d.length < 13 || d.length > 19 || !luhn(d)) continue;
        if (!/^(4|5[1-5]|2[2-7]|3[47]|6)/.test(d)) continue;
        // a 4-digit group run that continues an account number on the previous/next line is not a card
        if (
          /\d{2,4}[  ]?\n?$/u.test(before(text, m.index, 6)) ||
          /^[  \n]\d{2,4}(?!\d)/u.test(text.slice(m.index + m[1].length, m.index + m[1].length + 6))
        )
          continue;
        const grouped = /\D/.test(m[1]);
        if (grouped || ctx(text, m.index, /kart\p{L}*|card|Visa|Master\s?card|Maestro|Amex|Kreditkarte/iu, 50))
          emit(m.index, m.index + m[1].length, "PAYMENT_CARD", true);
      }
    },
  },
  // IMEI: 15 digits, Luhn, after "IMEI".
  {
    id: "imei",
    prio: 86,
    run(text, emit) {
      for (const m of text.matchAll(/(?<![\p{L}\p{N}])(\d{15})(?![\p{L}\p{N}])/gu)) {
        if (luhn(m[1]) && ctx(text, m.index, /IMEI/u, 25)) emit(m.index, m.index + 15, "DEVICE_IDENTIFIER", true);
      }
    },
  },
  // KSeF invoice number: NIP-YYYYMMDD-hex-hex (unique format: embedded 10 digits, a date and a hex block).
  {
    id: "ksef",
    prio: 92,
    run(text, emit) {
      for (const m of text.matchAll(
        /(?<![\p{L}\p{N}])\d{10}-(\d{4})(\d{2})(\d{2})-[0-9A-F]{6,14}-[0-9A-F]{2}(?![\p{L}\p{N}])/gu,
      )) {
        const y = Number(m[1]),
          mo = Number(m[2]),
          d = Number(m[3]);
        if (y >= 2020 && y <= 2099 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)
          emit(m.index, m.index + m[0].length, "DOCUMENT_REFERENCE", true);
      }
    },
  },
  // PESEL: 11 digits with valid checksum AND a valid birth date (2 independent checks: ~2% of random 11-digit
  // numbers pass, vs 10% for the checksum alone). A failing number is accepted only right after "PESEL".
  {
    id: "pesel",
    prio: 70,
    run(text, emit) {
      for (const m of text.matchAll(/(?<![\p{L}\p{N}\-/.,+])(\d{11})(?![\p{L}\p{N}]|[-/.,]\d)/gu)) {
        if (isValidPesel(m[1])) emit(m.index, m.index + 11, "PERSON_IDENTIFIER", true);
        else if (ctx(text, m.index, /PESEL\s*(?:nr\.?|numer)?\s*:?\s*$/iu, 20))
          emit(m.index, m.index + 11, "PERSON_IDENTIFIER", false);
      }
    },
  },
  // NIP: 10 digits (3-3-2-2, 3-2-2-3 or plain, optional "PL" prefix), mod-11 checksum. A plain 10-digit run needs a
  // keyword (NIP/VAT/tax) nearby; separated or PL-prefixed formats are distinctive. A failing checksum is accepted
  // only right after "NIP".
  {
    id: "nip",
    prio: 75,
    run(text, emit) {
      const re =
        /(?<![\p{L}\p{N}\-/.,+])(PL[ \u00a0]?)?(\d{3}[- \u00a0]\d{3}[- \u00a0]\d{2}[- \u00a0]\d{2}|\d{3}[- \u00a0]\d{2}[- \u00a0]\d{2}[- \u00a0]\d{3}|\d{10})(?![\p{L}\p{N}]|[-/.,]\d)/gu;
      for (const m of text.matchAll(re)) {
        const body = m[2];
        const sep = /\D/.test(body);
        // space-separated groups collide with amounts ("123 456 78 90" is unusual, but "583 654 01 08" exists)
        if (sep && /[ \u00a0]/.test(body) && !ctx(text, m.index, /NIP|VAT|Tax|USt/iu, 30)) continue;
        const kw = ctx(
          text,
          m.index,
          /\bNIP\b|\bVAT\b|VAT[- ]?(?:ID|UE|EU|No)|Tax\s*(?:ID|No|number)|\bTIN\b|USt/iu,
          40,
        );
        if (isValidNip(body)) {
          if (sep || m[1] || kw) emit(m.index, m.index + m[0].length, "ORGANIZATION_IDENTIFIER", true);
        } else if (ctx(text, m.index, /\bNIP\s*(?:nr\.?|numer)?\s*:?\s*$/iu, 16))
          emit(m.index, m.index + m[0].length, "ORGANIZATION_IDENTIFIER", false);
      }
    },
  },
  // REGON: 9 or 14 digits with checksum. 9-digit numbers (= length of PL phone numbers) need "REGON" nearby;
  // 14-digit ones are distinctive. A failing checksum is accepted only right after "REGON".
  {
    id: "regon",
    prio: 72,
    run(text, emit) {
      for (const m of text.matchAll(/(?<![\p{L}\p{N}\-/.,+])(\d{9}|\d{14})(?![\p{L}\p{N}]|[-/.,]\d)/gu)) {
        const kw = ctx(text, m.index, /REGON/iu, 30);
        if (isValidRegon(m[1])) {
          if (kw || m[1].length === 14) emit(m.index, m.index + m[1].length, "ORGANIZATION_IDENTIFIER", true);
        } else if (ctx(text, m.index, /REGON\s*(?:nr\.?|numer)?\s*:?\s*$/iu, 16))
          emit(m.index, m.index + m[1].length, "ORGANIZATION_IDENTIFIER", false);
      }
    },
  },
  // KRS: 10 digits (no checksum). Needs "KRS" nearby, or the zero-padded form "0000123456" which is how KRS
  // numbers are always written.
  {
    id: "krs",
    prio: 74,
    run(text, emit) {
      for (const m of text.matchAll(/(?<![\p{L}\p{N}\-/.,+])(\d{10})(?![\p{L}\p{N}]|[-/.,]\d)/gu)) {
        if (ctx(text, m.index, /\bKRS\b|Krajow\p{L}* Rejestr\p{L}* Sądow\p{L}*/iu, 60) || /^000\d{7}$/.test(m[1]))
          emit(m.index, m.index + 10, "ORGANIZATION_IDENTIFIER", false);
      }
    },
  },
  // EU VAT number: country prefix + the country's exact format; checksum for PL/DE/GB. Formats without a checksum
  // need a VAT keyword nearby.
  {
    id: "vat-eu",
    prio: 76,
    run(text, emit) {
      const re =
        /(?<![\p{L}\p{N}])(AT|BE|BG|CY|CZ|DE|DK|EE|EL|ES|FI|FR|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK|GB|XI)[ \u00a0]?([0-9A-Z](?:[0-9A-Z]|[ \u00a0.-](?=[0-9A-Z])){6,15})(?![\p{L}\p{N}])/gu;
      for (const m of text.matchAll(re)) {
        // try the longest prefix of the candidate that satisfies the country format (a following word may be glued)
        const full = m[0];
        let best: { e: number; valid: boolean; checksum: boolean } | null = null;
        for (let e = full.length; e >= 8; e--) {
          if (!/[0-9A-Z]/.test(full[e - 1])) continue;
          const r = checkEuVat(full.slice(0, e));
          if (r) {
            best = { e, ...r };
            break;
          }
        }
        if (!best) continue;
        // separators inside the number are only accepted in the national layouts (PL NIP 3-3-2-2 / 3-2-2-3,
        // GB 3-4-2); "PL56 1146 2910" (2-4-4) is the start of an IBAN, not a VAT id
        const body = full.slice(2, best.e).replace(/^[  ]/u, "");
        if (/[  .-]/u.test(body)) {
          const groups = body
            .split(/[  .-]/u)
            .map((g) => g.length)
            .join("-");
          const cc = full.slice(0, 2);
          const ok =
            (cc === "PL" && (groups === "3-3-2-2" || groups === "3-2-2-3")) ||
            ((cc === "GB" || cc === "XI") && /^3-4-2(-3)?$/.test(groups));
          if (!ok) continue;
        }
        const kw = ctx(text, m.index, /VAT|USt|UID|TVA|IVA|BTW|MwSt|DI[ČC]|NIP|Tax/iu, 40);
        if (best.checksum ? best.valid : kw) emit(m.index, m.index + best.e, "ORGANIZATION_IDENTIFIER", best.checksum);
      }
    },
  },
  // German commercial register number: "HRB 96800 B", "HRA 1234" (fixed keyword is part of the format).
  {
    id: "hrb",
    prio: 70,
    run(text, emit) {
      for (const m of text.matchAll(
        /(?<![\p{L}\p{N}])HR[AB][ \u00a0]?\d{2,6}(?:[ \u00a0][A-Z]{1,2})?(?![\p{L}\p{N}])/gu,
      ))
        emit(m.index, m.index + m[0].length, "ORGANIZATION_IDENTIFIER", false);
    },
  },
  // UK company number (8 digits or 2 letters + 6 digits) right after "Company No." / "registered in England ... No.".
  {
    id: "uk-company",
    prio: 68,
    run(text, emit) {
      for (const m of text.matchAll(/(?<![\p{L}\p{N}])(?:\d{8}|(?:SC|NI|OC|SO|NC|R0)\d{6})(?![\p{L}\p{N}])/gu)) {
        if (
          ctx(
            text,
            m.index,
            /company\s*(?:no\.?|number|reg(?:istration)?\.?\s*no\.?)\s*:?\s*$|registered in England(?: and Wales)?(?: under)?(?: number| No\.?)?\s*:?\s*$/iu,
            60,
          )
        )
          emit(m.index, m.index + m[0].length, "ORGANIZATION_IDENTIFIER", false);
      }
    },
  },
  // Polish ID card: AAA + 6 digits with checksum (1 in 10 random strings pass, so currency codes and common
  // abbreviations are excluded); without a valid checksum only after an ID-card keyword.
  {
    id: "id-card",
    prio: 60,
    run(text, emit) {
      for (const m of text.matchAll(/(?<![\p{L}\p{N}])([A-Z]{3})[ \u00a0]?(\d{6})(?![\p{L}\p{N}]|[-/.,]\d)/gu)) {
        if (ABBREV.has(m[1])) continue;
        const kw = ctx(
          text,
          m.index,
          /dow[oó]d\p{L}*|seri[ai]\s+i\s+(?:nr|numer)|ID[- ]?card|identity card|Personalausweis/iu,
          60,
        );
        if (isValidPlIdCard(m[1] + m[2])) emit(m.index, m.index + m[0].length, "DOCUMENT_IDENTIFIER", true);
        else if (kw) emit(m.index, m.index + m[0].length, "DOCUMENT_IDENTIFIER", false);
      }
    },
  },
  // Passport: AA + 7 digits (PL format) only after a passport keyword; checksum reported in `validated`.
  {
    id: "passport",
    prio: 60,
    run(text, emit) {
      for (const m of text.matchAll(/(?<![\p{L}\p{N}])([A-Z]{2})[ \u00a0]?(\d{7})(?![\p{L}\p{N}])/gu)) {
        if (ctx(text, m.index, /paszport\p{L}*|passport|Reisepass/iu, 60))
          emit(m.index, m.index + m[0].length, "DOCUMENT_IDENTIFIER", isValidPlPassport(m[1] + m[2]));
      }
    },
  },
  // Polish driving licence "00417/19/1421" only after "prawo jazdy"/"driving licence".
  {
    id: "driving-licence",
    prio: 58,
    run(text, emit) {
      for (const m of text.matchAll(/(?<![\p{L}\p{N}/])\d{5}\/\d{2}\/\d{4}(?![\p{L}\p{N}/])/gu)) {
        if (ctx(text, m.index, /praw\p{L}* jazdy|driving licen[cs]e|Führerschein/iu, 60))
          emit(m.index, m.index + m[0].length, "DOCUMENT_IDENTIFIER", false);
      }
    },
  },
  // Land register (KW) "WA1M/00012345/6": court code + 8 digits + check digit (1-3-7 weights). A failing checksum
  // only after "KW"/"księga wieczysta".
  {
    id: "kw",
    prio: 90,
    run(text, emit) {
      for (const m of text.matchAll(/(?<![\p{L}\p{N}])[A-Z]{2}\d[A-Z]\/\d{8}\/\d(?![\p{L}\p{N}])/gu)) {
        if (isValidKw(m[0])) emit(m.index, m.index + m[0].length, "DOCUMENT_REFERENCE", true);
        else if (ctx(text, m.index, /\bKW\b|księg\p{L}*\s+wieczyst\p{L}*/iu, 50))
          emit(m.index, m.index + m[0].length, "DOCUMENT_REFERENCE", false);
      }
    },
  },
  // Court case signature (own case number): only right after "sygn. akt", "sygnatura", "Az.", "Case No." - case-law
  // citations have the same shape ("I CSK 470/16") and are not personal data.
  {
    id: "case-signature",
    prio: 88,
    run(text, emit) {
      const re =
        /(?:\bsygn(?:atur\p{L}*)?\.?(?:\s*akt)?|\bAz\.|\bAktenzeichen|\bGeschäftszeichen|\bCase\s+(?:No\.?|number)|\bClaim\s+No\.?)\s*:?\s*((?:[IVXLC]{1,6}[ \u00a0]+)?[A-Z][A-Za-z]{0,4}(?:[ \u00a0-][A-Z][a-z]{0,3})?[ \u00a0]+\d{1,6}\/\d{2,4}|\d{1,3}[ \u00a0]?[A-Z][a-z]{0,2}[ \u00a0]?\d{1,5}\/\d{2,4}|[A-Z]{1,3}\d{2}[A-Z]{0,2}\d{3,6})(?![\p{L}\p{N}]|\/\d)/giu;
      for (const m of text.matchAll(re)) {
        const s = m.index + m[0].length - m[1].length;
        if (/^[IVXLC]{1,6}$/i.test(m[1].split(/\s/)[0]) && !/^[IVXLC]+$/.test(m[1].split(/\s/)[0])) continue; // lower-case roman = prose
        emit(s, s + m[1].length, "DOCUMENT_REFERENCE", false);
      }
    },
  },
  // Invoice-style numbers with a document prefix (FV/2025/03/001, FVK/12/2024, INV-2025-0042, PO/1/2019,
  // NO/61/2022): prefix + 2..5 separated groups with digits. The prefixes are document-type codes in PL/EU practice.
  {
    id: "invoice-number",
    prio: 84,
    run(text, emit) {
      const re =
        /(?<![\p{L}\p{N}/-])(?:FV|FVAT|FVS|FVK|FVZ|FVM|FA|FS|FK|FZ|FKOR|KOR|INV|RE|RG|PO|ZAM|ZO|NO|NK|WZ|PZ|PAR|PS|UM)[A-Z]{0,3}(?:[/-][A-Z0-9]{1,10}){2,5}(?![\p{L}\p{N}]|[/-][A-Z0-9])/gu;
      for (const m of text.matchAll(re)) {
        const v = m[0];
        if ((v.match(/\d/g) ?? []).length >= 3) emit(m.index, m.index + v.length, "DOCUMENT_REFERENCE", false);
      }
    },
  },
  // Document numbers after a document noun + "nr"/"No."/":" (umowy nr 17/2023, polisa nr 907312055841,
  // Rechnung Nr. NW-2025-0412, PO number: TX-PO-2025-114, Kundennummer: K-40217). The token must contain a digit
  // and is never a date or an amount.
  {
    id: "doc-number",
    prio: 50,
    run(text, emit) {
      const re =
        /(?:\bfaktur\p{L}*(?:\s+VAT)?(?:\s+korygując\p{L}*)?|\bkorekt\p{L}*|\bnot\p{L}*\s+(?:obciążeniow|uznaniow|księgow|korygując)\p{L}*|\bumow\p{L}*|\bzleceni\p{L}*|\bzamówieni\p{L}*|\bprotok[oó]ł\p{L}*(?:\s+\p{L}+){0,2}|\bpolis\p{L}*|\bdziennik\p{L}*\s+budowy|\binvoice|\bpurchase\s+order|\bPO|\border|\bcontract|\bagreement|\bpolicy|\bRechnung|\bBestellung|\bAuftrag|\bVertrag|\bLieferschein|\bGutschrift|\bKundennummer|\bKunden-?Nr\.?|\bcustomer\s+(?:no\.?|number|ID)|\breference|\bRef\.|\bReferenz)\s*(?:nr\.?|numer(?:ze)?|no\.?|number|Nr\.?|#)?\s*:?\s*([A-Z0-9][A-Z0-9/\-.]{1,38}[A-Z0-9])(?![\p{L}\p{N}]|[/\-.][A-Z0-9])/giu;
      for (const m of text.matchAll(re)) {
        const tok = m[1];
        const s = m.index + m[0].length - tok.length;
        if (!/\d/.test(tok)) continue;
        if (/^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/.test(tok) || /^\d{4}-\d{2}-\d{2}$/.test(tok)) continue; // dates
        if (/^\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{2})?$/.test(tok) && !/\//.test(tok)) {
          if (!/^\d{4,}$/.test(tok)) continue;
        } // amounts
        if (/^\d{1,2}$/.test(tok)) continue;
        // the keyword must be followed by nr/No./: or directly by a code containing / or -
        const glue = m[0].slice(0, m[0].length - tok.length);
        if (!/(nr\.?|numer(?:ze)?|no\.?|number|Nr\.?|#|:)\s*$/iu.test(glue) && !/[/-]/.test(tok)) continue;
        emit(s, s + tok.length, "DOCUMENT_REFERENCE", false);
      }
    },
  },
  // International phone numbers: "+CC" (EU/EEA/UK/US country codes) followed by 6-13 more digits in groups.
  {
    id: "phone-intl",
    prio: 65,
    run(text, emit) {
      const re =
        /(?<![\p{L}\p{N}+])(?:\+|00(?=[1-9]))(\d{1,3})(?:[ \u00a0.-]?\(0\))?(?:[ \u00a0.\-/]?\(?\d{1,5}\)?){2,6}(?![\p{L}\p{N}]|[.,]\d)/gu;
      const CC = /^(1|7|3[0-6]|39|4[0-9]|35\d|37\d|38[0-9]|42[01]|423)$/;
      for (const m of text.matchAll(re)) {
        let v = m[0];
        const total = digitsOf(v).length;
        let cc = m[1];
        // the country-code capture is greedy (up to 3 digits); accept the longest valid prefix
        let ok = false;
        for (let k = Math.min(3, cc.length); k >= 1; k--)
          if (CC.test(cc.slice(0, k))) {
            ok = true;
            cc = cc.slice(0, k);
            break;
          }
        if (!ok || total < 9 || total > 15) continue;
        if (v.startsWith("00") && !ctx(text, m.index, /tel|phone|fax|kom|mobile|Handy|Mobil/iu, 30)) continue;
        v = v.replace(/[ \u00a0.\-/]+$/, "");
        // a closing parenthesis belongs to the number only if it opened inside it: "(tel. +48 600 100 200)"
        while (v.endsWith(")") && (v.match(/\(/g) ?? []).length < (v.match(/\)/g) ?? []).length)
          v = v.slice(0, -1).replace(/[ \u00a0.\-/]+$/, "");
        emit(m.index, m.index + v.length, "PHONE_NUMBER", false);
      }
    },
  },
  // Polish national phone numbers: mobile "530 016 732"/"530-016-732" (first digit 4-8, one consistent separator,
  // not followed by ",00"/a currency, not part of a longer number group = not an amount); landline "(58) 466-58-93";
  // plain 9 digits or "22 123 45 67" only after a phone keyword.
  {
    id: "phone-pl",
    prio: 64,
    run(text, emit) {
      const amountAfter = /^(?:[ \u00a0]?(?:,\d|\.\d{2}\b|zł|PLN|EUR|€|USD|\$|gr\b|tys)|[ \u00a0]\d)/u;
      const kwRe = /\btel\.?|telefon\p{L}*|phone|\bkom\.?|komórk\p{L}*|mobile|\bfax\b|Handy|Mobil|Telefonnummer/iu;
      for (const m of text.matchAll(
        /(?<![\p{L}\p{N}+,.\-/])([4-8]\d{2})([ \u00a0-])(\d{3})\2(\d{3})(?![\p{L}\p{N}])/gu,
      )) {
        const e = m.index + m[0].length;
        if (amountAfter.test(text.slice(e, e + 5))) continue;
        if (/\d[ \u00a0]$/u.test(before(text, m.index, 2))) continue;
        emit(m.index, e, "PHONE_NUMBER", false);
      }
      for (const m of text.matchAll(
        /(?<![\p{L}\p{N}])\(\d{2}\)[ \u00a0]?\d{3}(?:[ \u00a0-]\d{2}[ \u00a0-]\d{2}|\d{4}|[ \u00a0-]\d{4})(?![\p{L}\p{N}])/gu,
      ))
        emit(m.index, m.index + m[0].length, "PHONE_NUMBER", false);
      for (const m of text.matchAll(
        /(?<![\p{L}\p{N}+,.\-/])(\d{9}|\d{2}[ \u00a0-]\d{3}[ \u00a0-]\d{2}[ \u00a0-]\d{2}|0\d{2,4}[ \u00a0/-]\d{3,8})(?![\p{L}\p{N}]|[.,]\d)/gu,
      )) {
        if (ctx(text, m.index, kwRe, 25)) emit(m.index, m.index + m[0].length, "PHONE_NUMBER", false);
      }
    },
  },
  // Polish licence plates "WPI 52718", "WA 12345", "KR 9N274": voivodeship letter + 1-2 letters, space, 4-5
  // alphanumerics with a digit. Only near a vehicle keyword (plates have no checksum and the shape is common).
  {
    id: "plate",
    prio: 55,
    run(text, emit) {
      const kwRe =
        /rejestr\p{L}*|nr\.?\s*rej|pojazd\p{L}*|samoch\p{L}*|ciągnik\p{L}*|ciagnik\p{L}*|naczep\p{L}*|przyczep\p{L}*|\bauto\p{L}*|plate|registration|Kennzeichen|vehicle|\bCMR\b|zestaw\p{L}*|ciężar\p{L}*/iu;
      for (const m of text.matchAll(
        /(?<![\p{L}\p{N}])([BCDEFGKLNOPRSTWZ][A-Z]{1,2})[ \u00a0]([0-9A-Z]{4,5})(?![\p{L}\p{N}])/gu,
      )) {
        if (PLATE_STOP.has(m[1]) || !/\d/.test(m[2])) continue;
        const prevPlate =
          /[A-Z]{2,3}[ \u00a0][0-9A-Z]{4,5}\s*[/,]\s*$|[A-Z]{2,3}[ \u00a0][0-9A-Z]{4,5}\s+(?:i|oraz|and|und)\s+$/u.test(
            before(text, m.index, 20),
          );
        if (prevPlate || ctx(text, m.index, kwRe, 80))
          emit(m.index, m.index + m[0].length, "VEHICLE_IDENTIFIER", false);
      }
    },
  },
  // Polish postal address: "ul./al./pl./os. Street 12[/3], 00-123 City" (street part optional), or a postal code
  // followed by a capitalised city name. The NN-NNN code + capitalised word is the anchor.
  {
    id: "postal-address",
    prio: 40,
    run(text, emit) {
      const city = "\\p{Lu}[\\p{Ll}]+(?:[ \\u00a0-]\\p{Lu}[\\p{Ll}]+){0,2}";
      const street =
        "(?:(?:ul\\.|al\\.|pl\\.|os\\.|ulica|aleja|plac|osiedle|Al\\.|Ul\\.|Pl\\.|Os\\.)\\s?)?(?:\\d{1,2}[ \\u00a0])?\\p{Lu}[\\p{L}.\\-]*(?:[ \\u00a0](?:\\p{Lu}[\\p{L}.\\-]*|\\d{1,2}\\.?|[a-z]{1,3}\\.?)){0,4}?[ \\u00a0]\\d{1,4}[A-Za-z]?(?:\\s?\\/\\s?\\d{1,4}[A-Za-z]?|[ \\u00a0](?:lok\\.|m\\.)\\s?\\d{1,4})?";
      const re = new RegExp(
        `(?:(${street})(?:,[ \\u00a0]*|[ \\u00a0]+|\\n))?(?<![\\p{N}\\-])(\\d{2}-\\d{3})[ \\u00a0]+(${city})(?![\\p{L}\\p{N}])`,
        "dgu",
      );
      // court addresses are public ("Sąd Okręgowy w Warszawie\nul. Czerniakowska 100A, 00-454 Warszawa")
      const court =
        /S[ąa]d\p{L}*\s+(?:Rejonow|Okręgow|Apelacyjn|Najwyższ|Administracyjn)\p{L}*[^\n]{0,80}(?:\n[^\n]{0,20}Wydzia\p{L}*[^\n]{0,60})?\n?[^\n]{0,10}$|(?:Amtsgericht|Landgericht)[^\n]{0,40}\n?$/u;
      for (const m of text.matchAll(re)) {
        let s = m.index;
        if (court.test(before(text, s, 120))) continue;
        if (m[1]) {
          // "Jan Kowalski ul. Długa 96": start at the last street prefix inside the street part
          const inner = [
            ...m[1].matchAll(
              /(?<![\p{L}])(?:ul|al|pl|os|Ul|Al|Pl|Os)\.|(?<![\p{L}])(?:ulica|aleja|plac|osiedle)(?![\p{L}])/gu,
            ),
          ].pop();
          if (inner && inner.index > 0) s += inner.index;
          else if (!inner) {
            // no prefix: at most 2 words before the house number, at a line start or after , : tab ·
            // (otherwise start at the postal code - avoids absorbing a company or person name)
            const words = m[1].trim().split(/[ \u00a0]+/u).length - 1;
            if (words > 2 || !(s === 0 || /[\n\t,:·]\s*$/u.test(before(text, s, 3)))) s = m.indices![2]![0];
          }
        }
        emit(s, m.index + m[0].length, "POSTAL_ADDRESS", false);
      }
      // inflected street address without postal code: "przy ul. Długiej 5 w Warszawie"
      const re2 = new RegExp(
        `(?<![\\p{L}])(?:ul\\.|al\\.|pl\\.|os\\.)\\s?(?:\\d{1,2}[ \\u00a0])?\\p{Lu}[\\p{L}.\\-]*(?:[ \\u00a0]\\p{Lu}[\\p{L}.\\-]*){0,3}[ \\u00a0]\\d{1,4}[A-Za-z]?(?:\\s?\\/\\s?\\d{1,4}[A-Za-z]?)?(?:[ \\u00a0]we?[ \\u00a0]${city})?`,
        "gu",
      );
      for (const m of text.matchAll(re2))
        if (!court.test(before(text, m.index, 120))) emit(m.index, m.index + m[0].length, "POSTAL_ADDRESS", false);
    },
  },
];

export const RULE_IDS: readonly RuleId[] = RULES.map((r) => r.id);

/**
 * Runs all enabled rules over `text`. Overlapping candidates are resolved inside the rule layer: validated
 * (checksum) candidates first, then rule priority, then length. Returns non-overlapping spans sorted by start.
 */
export function detectRules(text: string, opts: RuleOptions = {}): RuleSpan[] {
  const disabled = new Set(opts.disable ?? []);
  const cands: Candidate[] = [];
  for (const r of RULES) {
    if (disabled.has(r.id)) continue;
    r.run(text, (start, end, label, validated) => {
      if (end > start) cands.push({ start, end, label, rule: r.id, validated, prio: r.prio });
    });
  }
  cands.sort(
    (a, b) =>
      Number(b.validated) - Number(a.validated) ||
      b.prio - a.prio ||
      b.end - b.start - (a.end - a.start) ||
      a.start - b.start,
  );
  const taken: Candidate[] = [];
  // owner[i] = index in `taken` of the candidate covering char i (linear in text length, no O(n^2) overlap scans)
  const owner = new Int32Array(text.length).fill(-1);
  for (const c of cands) {
    const hit = new Set<number>();
    for (let i = c.start; i < c.end; i++) if (owner[i] >= 0) hit.add(owner[i]);
    if (!hit.size) {
      taken.push(c);
      owner.fill(taken.length - 1, c.start, c.end);
      continue;
    }
    // the same address found by the two address patterns: keep the union
    const hs = [...hit].map((k) => taken[k]);
    if (c.label === "POSTAL_ADDRESS" && hs.every((h) => h.label === "POSTAL_ADDRESS")) {
      for (const k of hit) {
        const h = taken[k];
        h.start = Math.min(h.start, c.start);
        h.end = Math.max(h.end, c.end);
        for (let i = h.start; i < h.end; i++) if (owner[i] < 0) owner[i] = k;
      }
    }
  }
  taken.sort((a, b) => a.start - b.start || a.end - b.end);
  // address unions may now overlap each other: merge
  const out: Candidate[] = [];
  for (const t of taken) {
    const last = out[out.length - 1];
    if (last && t.start < last.end) {
      if (last.label === t.label) {
        last.end = Math.max(last.end, t.end);
        continue;
      }
      continue;
    }
    out.push(t);
  }
  return out.map((c) => ({
    start: c.start,
    end: c.end,
    label: c.label,
    text: text.slice(c.start, c.end),
    score: 1 as const,
    rule: c.rule,
    validated: c.validated,
  }));
}

// ---------------------------------------------------------------------------------------------------------------
// Merge
// ---------------------------------------------------------------------------------------------------------------

/** Labels where the model's language understanding beats any pattern (names, free-text categories). */
const MODEL_PREFERRED: ReadonlySet<PiiLabel> = new Set<PiiLabel>([
  "PERSON_NAME",
  "PERSON_ALIAS",
  "ORGANIZATION_NAME",
  "PROPER_NAME",
  "LOCATION",
  "HEALTH_DATA",
  "BIOMETRIC_DATA",
  "ETHNIC_ORIGIN",
  "POLITICAL_OPINION",
  "RELIGION_OR_BELIEF",
  "SEXUAL_ORIENTATION",
  "TRADE_UNION_MEMBERSHIP",
  "CRIMINAL_OFFENCE_DATA",
  "PERSON_ATTRIBUTE",
]);
/** Generic model labels that a specific rule label replaces when they cover the same characters. */
const MODEL_WEAK: ReadonlySet<PiiLabel> = new Set<PiiLabel>([
  "DATE_TIME",
  "FINANCIAL_AMOUNT",
  "PERSON_ROLE_OR_TITLE",
  "URL",
]);

/**
 * Role words, honorifics and court abbreviations the model sometimes tags as a name (or as CRIMINAL_OFFENCE_DATA:
 * "SSO" = judge of a regional court). A model span made only of these words is dropped by mergeSpans.
 */
const ROLE_WORDS = new Set([
  "pan",
  "pani",
  "panie",
  "panu",
  "panem",
  "panią",
  "państwo",
  "państwa",
  "świadek",
  "świadka",
  "świadkowi",
  "świadkiem",
  "świadkowie",
  "powód",
  "powoda",
  "powodem",
  "powódka",
  "powódki",
  "powódce",
  "pozwany",
  "pozwana",
  "pozwanego",
  "pozwanej",
  "pozwanemu",
  "pozwaną",
  "sąd",
  "sądu",
  "sędzia",
  "sędziego",
  "majster",
  "majstra",
  "kierownik",
  "kierownika",
  "inspektor",
  "inspektora",
  "prezes",
  "prezesa",
  "członek",
  "prokurent",
  "pełnomocnik",
  "pełnomocnika",
  "adwokat",
  "adwokata",
  "radca",
  "radcy",
  "mecenas",
  "notariusz",
  "biegły",
  "biegłego",
  "ławnik",
  "protokolant",
  "protokolantka",
  "dyrektor",
  "właściciel",
  "wspólnik",
  "komplementariusz",
  "wnioskodawca",
  "uczestnik",
  "strona",
  "sso",
  "ssr",
  "ssa",
  "ssn",
  "r.pr",
  "adw",
  "apl",
  "mr",
  "mrs",
  "ms",
  "dr",
  "herr",
  "frau",
  "witness",
  "claimant",
  "defendant",
  "judge",
  "zeuge",
  "kläger",
  "beklagte",
  "beklagter",
  "richter",
  // table header words that end up next to a role word in flattened PDF tables ("Świadek Funkcja")
  "funkcja",
  "stanowisko",
  "imię",
  "nazwisko",
  "rola",
]);
/** True for a role word/honorific token ("Świadek", "pani", "SSO", "r.pr."). */
export const isRoleWord = (token: string): boolean => ROLE_WORDS.has(token.toLowerCase().replace(/\.+$/u, ""));
const isRoleWordSpan = (text: string): boolean => {
  const toks = text
    .toLowerCase()
    .split(/[\s.,]+/u)
    .filter(Boolean);
  return toks.length > 0 && toks.every((t) => ROLE_WORDS.has(t));
};
/** Trims leading/trailing role words from a name span: "Świadek Monika Olszewska" -> "Monika Olszewska". */
function trimRoleWords<T extends Span>(s: T): T {
  let { start, text } = s;
  for (;;) {
    const m = /^(\p{L}+\.?)[\s\u00a0]+/u.exec(text);
    if (!m || !isRoleWord(m[1]) || text.length - m[0].length < 2) break;
    start += m[0].length;
    text = text.slice(m[0].length);
  }
  for (;;) {
    const m = /[\s\u00a0]+(\p{L}+\.?)$/u.exec(text);
    if (!m || !isRoleWord(m[1])) break;
    text = text.slice(0, m.index);
  }
  return text === s.text ? s : { ...s, start, end: start + text.length, text };
}

export interface MergeOptions {
  /** Ranges (e.g. from findNonPersonalRanges) inside which spans are dropped. */
  suppress?: ReadonlyArray<readonly [number, number]>;
  /** Drop model spans that consist only of role words/honorifics ("Świadek", "Pan", "SSO"). Default true. */
  dropRoleWords?: boolean;
  /** Labels exempt from suppression (default: PERSON_NAME - a judge's or party's name is never a public body). */
  suppressExempt?: ReadonlyArray<PiiLabel>;
}

interface Item {
  start: number;
  end: number;
  label: PiiLabel;
  text: string;
  score?: number;
  auth: number;
  src: "model" | "rule";
  validated: boolean;
  rule?: RuleId;
}

/** A merged span with its provenance (mergeSpansWithSource). */
export interface MergedSpan extends Span {
  source: "model" | "rule";
  /** Rule id when `source` is "rule". */
  rule?: RuleId;
}

const ALNUM_RE = /[\p{L}\p{N}]/gu;
const alnumCount = (s: string): number => (s.match(ALNUM_RE) ?? []).length;
const digitCount = (s: string): number => (s.match(/\p{Nd}/gu) ?? []).length;
const ID_LIKE: ReadonlySet<PiiLabel> = new Set<PiiLabel>([
  "PERSON_IDENTIFIER",
  "DOCUMENT_IDENTIFIER",
  "DOCUMENT_REFERENCE",
  "ORGANIZATION_IDENTIFIER",
  "VEHICLE_IDENTIFIER",
  "ACCOUNT_IDENTIFIER",
  "DEVICE_IDENTIFIER",
  "BANK_ACCOUNT_IDENTIFIER",
  "PAYMENT_CARD",
]);

/** Text of the union of two overlapping spans. */
function unionText(
  a: { start: number; end: number; text: string },
  b: { start: number; end: number; text: string },
): string {
  const [x, y] = a.start <= b.start ? [a, b] : [b, a];
  return y.end > x.end ? x.text + y.text.slice(x.end - y.start) : x.text;
}

/**
 * Merges model spans and rule spans into one non-overlapping list (sorted by start).
 *
 * Every span gets an authority: checksum-validated rule span 4 > model name/sensitive label (PERSON_NAME,
 * ORGANIZATION_NAME, LOCATION, HEALTH_DATA...) 3 > other model labels 2 > unvalidated rule span 1.5 > generic model
 * labels (DATE_TIME, FINANCIAL_AMOUNT, URL, PERSON_ROLE_OR_TITLE) 1. Spans are placed strongest first:
 *  1. No overlap: kept (union of both detectors).
 *  2. Overlap with a span of the same label group (address/address, ID/ID, phone/phone...) that is not a
 *     checksum-validated rule span: the two become their union ("ul. Długa 5" + "ul. Długa 5, 00-238 Warszawa").
 *     In the ID group the rule's label wins (the rule saw the keyword: "KRS", "sygn. akt"), elsewhere the stronger
 *     side's label.
 *  3. Otherwise the weaker span keeps only its parts outside the stronger spans, trimmed of edge punctuation, if a part
 *     still has >= 3 letters/digits (ID-like labels: >= 2 digits; phones: >= 5 digits). So a validated PESEL/NIP/IBAN
 *     keeps its exact extent and label against any model guess (the model calls many NIPs PERSON_IDENTIFIER), a
 *     model "NIP 525-000-12-33" loses the keyword, names beat unvalidated rule spans, and "17/2023" after "umowy nr"
 *     becomes a DOCUMENT_REFERENCE instead of a DATE_TIME.
 * Model spans made only of role words/honorifics ("Świadek", "Pan", "SSO") are dropped, and model PERSON_NAME spans
 * lose leading/trailing role words ("Świadek Monika Olszewska" -> "Monika Olszewska") (opts.dropRoleWords).
 * Spans that lie entirely inside `opts.suppress` ranges (findNonPersonalRanges: legal citations, courts, public
 * registers) are dropped first, except PERSON_NAME.
 * Runs in O(total span length + n log n).
 */
export function mergeSpans(
  modelSpans: ReadonlyArray<Span>,
  ruleSpans: ReadonlyArray<Span>,
  opts: MergeOptions = {},
): Span[] {
  return mergeSpansWithSource(modelSpans, ruleSpans, opts).map(({ start, end, label, text, score }) =>
    score === undefined ? { start, end, label, text } : { start, end, label, text, score },
  );
}

/**
 * Same as `mergeSpans`, but every output span says which detector it came from. A union of a model span and a rule
 * span is attributed to the side whose label it carries (the rule when an ID-group rule label wins).
 */
export function mergeSpansWithSource(
  modelSpans: ReadonlyArray<Span>,
  ruleSpans: ReadonlyArray<Span>,
  opts: MergeOptions = {},
): MergedSpan[] {
  const exempt = new Set<PiiLabel>(opts.suppressExempt ?? ["PERSON_NAME"]);
  const sup = [...(opts.suppress ?? [])].sort((a, b) => a[0] - b[0]);
  let maxEnd = 0;
  for (const s of modelSpans) maxEnd = Math.max(maxEnd, s.end);
  for (const s of ruleSpans) maxEnd = Math.max(maxEnd, s.end);
  for (const r of sup) maxEnd = Math.max(maxEnd, r[1]);
  // supCover[i] = end of the suppression range covering i (0 if none)
  let inSup: (s: Span) => boolean = () => false;
  if (sup.length) {
    const cover = new Int32Array(maxEnd + 1);
    for (const [a, b] of sup) for (let i = a; i < b; i++) cover[i] = Math.max(cover[i], b);
    inSup = (s) => s.end <= cover[s.start];
  }
  const items: Item[] = [];
  const dropRole = opts.dropRoleWords ?? true;
  for (let s of modelSpans) {
    if (!exempt.has(s.label) && inSup(s)) continue;
    if (dropRole && s.label !== "PERSON_ROLE_OR_TITLE" && isRoleWordSpan(s.text)) continue;
    if (dropRole && s.label === "PERSON_NAME") s = trimRoleWords(s);
    items.push({
      ...s,
      auth: MODEL_PREFERRED.has(s.label) ? 3 : MODEL_WEAK.has(s.label) ? 1 : 2,
      src: "model",
      validated: false,
    });
  }
  for (const s of ruleSpans) {
    const validated = (s as Partial<RuleSpan>).validated ?? false;
    if (inSup(s)) continue;
    items.push({
      ...s,
      score: 1,
      auth: validated ? 4 : 1.5,
      src: "rule",
      validated,
      rule: (s as Partial<RuleSpan>).rule,
    });
  }
  items.sort((a, b) => b.auth - a.auth || b.end - b.start - (a.end - a.start) || a.start - b.start);
  const kept: Array<Item | null> = [];
  const owner = new Int32Array(maxEnd).fill(-1);
  const place = (it: Item): void => {
    kept.push(it);
    owner.fill(kept.length - 1, it.start, it.end);
  };
  const groupOf = (l: PiiLabel): string => GROUP_FOR_MERGE[l] ?? l;
  for (const it of items) {
    const hitIdx = new Set<number>();
    for (let i = it.start; i < it.end; i++) if (owner[i] >= 0) hitIdx.add(owner[i]);
    if (!hitIdx.size) {
      place({ ...it });
      continue;
    }
    const hits = [...hitIdx].map((k) => kept[k]!);
    // rule 2: compatible group, not against a validated rule span -> union of all of them (unless the union would
    // run into another span). A rule address also absorbs the model's LOCATION inside it ("ul. Długiej 5 w Warszawie").
    const keys = [...hitIdx];
    if (hits.every((h) => !h.validated && compatible(h.label, it.label))) {
      const s = Math.min(it.start, ...hits.map((h) => h.start)),
        e = Math.max(it.end, ...hits.map((h) => h.end));
      let clash = false;
      for (let i = s; i < e && !clash; i++) if (owner[i] >= 0 && !hitIdx.has(owner[i])) clash = true;
      if (!clash) {
        const h = hits.reduce((a, b) =>
          b.auth > a.auth || (b.auth === a.auth && b.end - b.start > a.end - a.start) ? b : a,
        );
        const k = keys[hits.indexOf(h)];
        // every hit overlaps `it`, so growing from `it` keeps the pieces contiguous
        let cur = { start: it.start, end: it.end, text: it.text };
        for (const o of hits)
          cur = { start: Math.min(cur.start, o.start), end: Math.max(cur.end, o.end), text: unionText(cur, o) };
        const labels = [h.label, it.label, ...hits.map((x) => x.label)];
        if (labels.includes("POSTAL_ADDRESS")) {
          if (h.label !== "POSTAL_ADDRESS") {
            const src = [it, ...hits].find((x) => x.label === "POSTAL_ADDRESS")!;
            h.src = src.src;
            h.rule = src.rule;
          }
          h.label = "POSTAL_ADDRESS";
        } else if (groupOf(h.label) === "id" && it.src === "rule") {
          h.label = it.label;
          h.src = "rule";
          h.rule = it.rule;
        }
        h.start = cur.start;
        h.end = cur.end;
        h.text = cur.text;
        for (const kk of keys) if (kk !== k) kept[kk] = null;
        owner.fill(k, s, e);
        continue;
      }
    }
    // rule 3: keep the outside remainders
    for (const frag of outside(it, hits)) {
      let free = true;
      for (let i = frag.start; i < frag.end && free; i++) if (owner[i] >= 0) free = false;
      if (free) place(frag);
    }
  }
  const out = kept.filter((k): k is Item => k !== null).sort((a, b) => a.start - b.start || a.end - b.end);
  return out.map(({ start, end, label, text, score, src, rule }) => {
    const m: MergedSpan =
      score === undefined ? { start, end, label, text, source: src } : { start, end, label, text, score, source: src };
    if (src === "rule" && rule) m.rule = rule;
    return m;
  });
}

/** Labels whose overlapping spans are merged into one (same group; addresses absorb locations). */
function compatible(a: PiiLabel, b: PiiLabel): boolean {
  const ga = GROUP_FOR_MERGE[a] ?? a,
    gb = GROUP_FOR_MERGE[b] ?? b;
  if (ga === gb) return true;
  return (a === "POSTAL_ADDRESS" && b === "LOCATION") || (a === "LOCATION" && b === "POSTAL_ADDRESS");
}

const GROUP_FOR_MERGE: Partial<Record<PiiLabel, string>> = {
  POSTAL_ADDRESS: "address",
  LOCATION: "location",
  PERSON_IDENTIFIER: "id",
  DOCUMENT_IDENTIFIER: "id",
  DOCUMENT_REFERENCE: "id",
  ORGANIZATION_IDENTIFIER: "id",
  VEHICLE_IDENTIFIER: "id",
  ACCOUNT_IDENTIFIER: "id",
  DEVICE_IDENTIFIER: "id",
  BANK_ACCOUNT_IDENTIFIER: "bank",
  PAYMENT_CARD: "card",
  PHONE_NUMBER: "phone",
  EMAIL_ADDRESS: "email",
  URL: "url",
  IDENTIFYING_LINK: "url",
  IP_ADDRESS: "ip",
};

/** Parts of `it` outside all `blockers`, trimmed of edge whitespace/punctuation, with >= 3 letters/digits. */
function outside(it: Item, blockers: ReadonlyArray<{ start: number; end: number }>): Item[] {
  const bs = [...blockers].sort((a, b) => a.start - b.start);
  const out: Item[] = [];
  let p = it.start;
  const push = (s: number, e: number): void => {
    let t = it.text.slice(s - it.start, e - it.start);
    const lead = t.length - t.replace(/^[\s,;:.\-–/()]+/u, "").length;
    t = t.slice(lead);
    const trail = t.length - t.replace(/[\s,;:\-–/(]+$/u, "").length;
    t = t.slice(0, t.length - trail);
    if (alnumCount(t) < 3) return;
    if (ID_LIKE.has(it.label) && digitCount(t) < 2) return;
    if (it.label === "PHONE_NUMBER" && digitCount(t) < 5) return;
    out.push({ ...it, start: s + lead, end: s + lead + t.length, text: t, validated: false });
  };
  for (const b of bs) {
    if (b.end <= p) continue;
    if (b.start >= it.end) break;
    if (b.start > p) push(p, b.start);
    p = Math.max(p, b.end);
  }
  if (p < it.end) push(p, it.end);
  return out;
}
