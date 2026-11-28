// Normalization for MATCHING (never for display): every function returns a key; originals are kept by callers.
//
//   matchKey("„ALFA  Logistics”")            → "alfa logistics"
//   orgKey("ALFA LOGISTICS SP. Z O.O.")      → "alfa logistics"           (legal form, quotes, case stripped)
//   canonicalIdentifier("PL 677-372-29-16")  → "6773722916"               (NIP / PESEL / REGON → digits)
//   canonicalIban("27 1059 4551 ...")        → "PL27105945514242..."      (26-digit NRB gets "PL")
//   canonicalPhone("504-394-573")            → "504394573"                (+48 / 0048 stripped)
//   addressParts("ul. Leśnej 72 w Gdańsku")  → { street: "lesn", number: "72", city: "gdansk" }
//
// Pure TS, no DOM. All functions are deterministic and allocation-light; callers cache per distinct string.

import { LABEL_GROUP, type PiiLabel } from "../types.ts";
import { foldKey } from "./morph-pl.ts";
import { dateKey, parseAmount, parseDate } from "./values.ts";

export { foldKey as fold };

// ---------------------------------------------------------------------------------------------------------------
// Generic text normalization
// ---------------------------------------------------------------------------------------------------------------

const QUOTES_RE = /[„“”‟"«»‹›‚‘’‛'`´]/g;
const DASHES_RE = /[‐‑‒–—―−]/g;
const SPACES_RE = /[\s  -​  　]+/g;
const EDGE_PUNCT_RE = /^[\s.,;:!?()[\]{}<>"'*•·\-–—/\\|]+|[\s,;:!?()[\]{}<>"'*•·\-–—/\\|]+$/g;

/** NFKC + unified quotes/dashes/spaces, trimmed. Keeps case and diacritics. */
export function cleanText(s: string): string {
  return s.normalize("NFKC").replace(QUOTES_RE, '"').replace(DASHES_RE, "-").replace(SPACES_RE, " ").trim();
}

/** Case-, diacritic-, quote- and whitespace-insensitive key. Edge punctuation is dropped ("Kowalski," → "kowalski"). */
export function matchKey(s: string): string {
  return foldKey(cleanText(s).replace(/"/g, "")).replace(EDGE_PUNCT_RE, "").replace(/\s+/g, " ");
}

/** Digits only. */
export const digitsOnly = (s: string): string => s.replace(/\D+/g, "");

// ---------------------------------------------------------------------------------------------------------------
// Polish light stemmer (place names, street names, company names in oblique cases)
// ---------------------------------------------------------------------------------------------------------------

/** Folded-ending → replacement, longest first. Works on FOLDED words (ą→a, ę→e, ł→l...). No "-ce → -k" rule:
 *  it would mangle plural nominatives (Katowice, Gliwice, Kielce). */
const STEM_RULES: ReadonlyArray<readonly [string, string]> = [
  ["owie", ""],
  ["ach", ""],
  ["ami", ""],
  ["iego", ""],
  ["iemu", ""],
  ["ego", ""],
  ["emu", ""],
  ["iej", ""],
  ["dzie", "d"],
  ["rze", "r"],
  ["cie", "t"],
  ["owi", ""],
  ["ej", ""],
  ["om", ""],
  ["em", ""],
  ["ym", ""],
  ["im", ""],
  ["ia", ""],
  ["ii", ""],
  ["io", ""],
  ["ie", ""],
  ["iu", ""],
  ["u", ""],
  ["y", ""],
  ["i", ""],
  ["a", ""],
  ["o", ""],
  ["e", ""],
];

/** Strip one Polish case ending from a folded lower-case word ("gdansku" → "gdansk", "zielonej" → "zielon"). */
export function plStem(folded: string): string {
  if (folded.length <= 3 || /\d/.test(folded)) return folded;
  for (const [end, rep] of STEM_RULES) {
    if (folded.endsWith(end) && folded.length - end.length + rep.length >= 3)
      return folded.slice(0, folded.length - end.length) + rep;
  }
  return folded;
}

/** Stem every word of a phrase (after matchKey); "x" is spelled "ks" so Termex ≡ Termeksu. */
export function stemPhrase(s: string): string {
  return matchKey(s)
    .replace(/x/g, "ks")
    .split(/[\s-]+/)
    .filter(Boolean)
    .map(plStem)
    .join(" ");
}

// ---------------------------------------------------------------------------------------------------------------
// Organizations
// ---------------------------------------------------------------------------------------------------------------

const SP = "\\s*";
/** Legal-form patterns (regex source over FOLDED lower-case text). Longest/compound first. */
const LEGAL_FORM_PATTERNS: readonly string[] = [
  // Polish (abbreviated + spelled out, any case of "spółka")
  `sp\\.?${SP}z${SP}o\\.?${SP}o\\.?${SP}sp\\.?${SP}k\\.?`,
  `sp\\.?${SP}z${SP}o\\.?${SP}o\\.?${SP}s\\.?${SP}k\\.?${SP}a\\.?`,
  `sp\\.?${SP}z${SP}o\\.?${SP}o\\.?`,
  `spolk[aiea]?\\s+z\\s+ograniczon[aeya]\\s+odpowiedzialnosci[aą]?`,
  `spolk[aiea]?\\s+komandytowo-akcyjn[aeya]j?`,
  `spolk[aiea]?\\s+komandytow[aeya]j?`,
  `spolk[aiea]?\\s+akcyjn[aeya]j?`,
  `prost[aeya]j?\\s+spolk[aiea]?\\s+akcyjn[aeya]j?`,
  `spolk[aiea]?\\s+jawn[aeya]j?`,
  `spolk[aiea]?\\s+cywiln[aeya]j?`,
  `spolk[aiea]?\\s+partnersk[aeiy]e?j?`,
  `s\\.?${SP}k\\.?${SP}a\\.`,
  `sp\\.${SP}k\\.?`,
  `sp\\.${SP}j\\.?`,
  `sp\\.${SP}p\\.?`,
  `p\\.${SP}s\\.${SP}a\\.?`,
  `s\\.${SP}c\\.?`,
  `s\\.${SP}a\\.?`,
  `sa`,
  `spzoo`,
  // German
  `gmbh${SP}&${SP}co\\.?${SP}kg`,
  `gmbh`,
  `ag${SP}&${SP}co\\.?${SP}kg`,
  `ug${SP}\\(haftungsbeschrankt\\)`,
  `kgaa`,
  `ohg`,
  `ag`,
  `kg`,
  `ug`,
  `e\\.${SP}k\\.?`,
  `e\\.${SP}v\\.?`,
  // English
  `limited`,
  `ltd\\.?`,
  `llp`,
  `l\\.?l\\.?c\\.?`,
  `llc`,
  `inc\\.?`,
  `incorporated`,
  `corp\\.?`,
  `corporation`,
  `plc`,
  `lp`,
  `co\\.`,
  // French / Italian / Spanish / Benelux / Czech-Slovak / Nordic / others
  `s\\.?a\\.?s\\.?u?`,
  `s\\.?a\\.?r\\.?l\\.?`,
  `s\\.?a${SP}r\\.?l\\.?`,
  `eurl`,
  `s\\.?r\\.?l\\.?`,
  `s\\.?p\\.?a\\.?`,
  `s\\.?n\\.?c\\.?`,
  `s\\.?l\\.?u?\\.?`,
  `s\\.?a\\.?u\\.?`,
  `b\\.?v\\.?`,
  `n\\.?v\\.?`,
  `v\\.?o\\.?f\\.?`,
  `spol\\.${SP}s${SP}r\\.${SP}o\\.?`,
  `s\\.${SP}r\\.${SP}o\\.?`,
  `a\\.${SP}s\\.?`,
  `oyj`,
  `oy`,
  `ab`,
  `aps`,
  `a\\/s`,
  `asa`,
  `kft\\.?`,
  `zrt\\.?`,
  `nyrt\\.?`,
  `d\\.${SP}o\\.${SP}o\\.?`,
  `d\\.${SP}d\\.?`,
  `lda\\.?`,
  `se`,
];
const LEGAL_TAIL_RE = new RegExp(`(?:^|[\\s,])(?:${LEGAL_FORM_PATTERNS.join("|")})\\s*$`, "u");
/** Generic leading words that are not part of the name ("spółka Alfa Logistics", "firma Orion"). */
const ORG_LEAD_RE =
  /^(?:spolk[aieę]?|spolce|firm[aeyię]|firmie|company|the|przedsiebiorstw[aoue]|przedsiebiorstwie)\s+/u;

export interface OrgParts {
  /** Folded core name without legal form / quotes / leading generic word. */
  core: string;
  /** Folded legal form(s) removed from the end, outermost last ("sp. z o.o. sp.k."). */
  legalForm?: string;
}

/** Split an organization name into folded core + legal form. */
export function orgParts(name: string): OrgParts {
  let s = matchKey(name)
    .replace(/\s*,\s*/g, " ")
    .trim();
  const forms: string[] = [];
  for (let i = 0; i < 3; i++) {
    const m = LEGAL_TAIL_RE.exec(s);
    if (!m || (m.index === 0 && s.length === m[0].trim().length && forms.length === 0 && !s.includes(" "))) break;
    const cut = s.slice(0, m.index).trim();
    if (!cut) break;
    forms.unshift(m[0].trim());
    s = cut.replace(/[\s,]+$/, "");
  }
  s = s
    .replace(ORG_LEAD_RE, "")
    .replace(/\s*&\s*/g, " & ")
    .trim();
  return { core: s, legalForm: forms.length ? forms.join(" ") : undefined };
}

/** Legal-form-, quote- and case-insensitive key ("Alfa Logistics" ≡ "ALFA LOGISTICS SP. Z O.O."). */
export const orgKey = (name: string): string => orgParts(name).core;

/** orgKey with each word stemmed (Termex ≡ Termeksu ≡ Termeksem). Lower confidence than orgKey. */
export const orgStemKey = (name: string): string => stemPhrase(orgKey(name));

// ---------------------------------------------------------------------------------------------------------------
// Identifiers
// ---------------------------------------------------------------------------------------------------------------

/** IBAN / Polish NRB → upper-case, no spaces; a bare 26-digit NRB gets "PL". */
export function canonicalIban(s: string): string {
  const c = cleanText(s)
    .toUpperCase()
    .replace(/^IBAN[:\s]*/, "")
    .replace(/[\s\-.]/g, "");
  if (/^\d{26}$/.test(c)) return "PL" + c;
  return c;
}

/**
 * Canonical value of an identifier: digits only for numeric IDs written with separators (PESEL, NIP, REGON, KRS,
 * card numbers, "PL"+NIP VAT ids), IBAN rules for account numbers, upper-case without spaces otherwise
 * ("WPI 52718" → "WPI52718", "FV/2023/05/012" stays). Slashes stay significant ("17/2023" ≠ "1720/23").
 */
export function canonicalIdentifier(text: string, _label?: PiiLabel): string {
  const c = cleanText(text)
    .toUpperCase()
    .replace(/^(NIP|PESEL|REGON|KRS|IBAN|NR|NO\.?)[:\s]+/, "");
  const compact = c.replace(/[\s\-.]/g, "");
  if (/^[A-Z]{2}\d{2}[A-Z\d]{11,30}$/.test(compact) && /\d{10}/.test(compact)) return compact; // IBAN
  if (/^\d{26}$/.test(compact)) return "PL" + compact; // bare Polish NRB
  if (/^PL\d{10}$/.test(compact)) return compact.slice(2); // PL VAT id = NIP
  if (/^\d+$/.test(compact)) return compact; // PESEL, NIP, REGON...
  return c.replace(/\s+/g, "");
}

/** Phone → digits; +48/0048 country code dropped for Polish numbers, kept (without "+") otherwise. */
export function canonicalPhone(s: string, defaultCountry = "48"): string {
  const c = cleanText(s);
  let d = digitsOnly(c.replace(/^(tel|tel\.|phone|fax|kom\.?)[:\s]*/i, ""));
  const intl = /^\s*(\+|00)/.test(c);
  if (d.startsWith("00")) d = d.slice(2);
  if ((intl || d.length === 11) && d.startsWith(defaultCountry) && d.length === 9 + defaultCountry.length)
    d = d.slice(defaultCountry.length);
  else if (!intl && d.length === 10 && d.startsWith("0")) d = d.slice(1); // trunk prefix "0 58 ..."
  return d;
}

export const canonicalEmail = (s: string): string =>
  cleanText(s)
    .toLowerCase()
    .replace(/^mailto:/, "");

/** URL → host + path, lower-case, without scheme, "www." and trailing slash. */
export function canonicalUrl(s: string): string {
  return cleanText(s)
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[/#?]+$/, "");
}

// ---------------------------------------------------------------------------------------------------------------
// Addresses and places
// ---------------------------------------------------------------------------------------------------------------

export interface AddressParts {
  /** Stemmed street words without the street-type prefix ("lesn", "3 maj", "wit stwosz"). */
  street?: string;
  /** Street-type prefix: "ul" | "al" | "os" | "pl" | ... */
  streetType?: string;
  /** House number incl. flat: "77c/18". */
  number?: string;
  /** Postal code as written, without spaces ("80-731", "20457", "EC2V7HN"). */
  postal?: string;
  /** Stemmed city words ("gdansk", "zielon gor"). */
  city?: string;
  /** Fallback key when nothing structured was found. */
  raw: string;
}

const STREET_TYPES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(ul|ulica|ulicy|ulice|ulicę|ulica)\.?$/, "ul"],
  [/^(al|aleja|alei|aleje|aleję|aleją|alej)\.?$/, "al"],
  [/^(os|osiedle|osiedla|osiedlu)\.?$/, "os"],
  [/^(pl|plac|placu|placem)\.?$/, "pl"],
  [/^(rondo|ronda|rondzie)\.?$/, "rondo"],
  [/^(bulw|bulwar|bulwaru)\.?$/, "bulw"],
];
const FLAT_WORDS = /\s*(?:\/|\b(?:m|lok|mieszk|mieszkania|mieszkanie|lokal|lokalu|apt|flat|suite|unit)\b\.?)\s*(?=\d)/g;
const PL_POSTAL = /\b(\d{2})\s?-\s?(\d{3})\b/;
const UK_POSTAL = /\b([a-z]{1,2}\d[a-z\d]?)\s*(\d[a-z]{2})\b/;
const NUM5_POSTAL = /(?:^|,\s*)(\d{4,5})\s+(?=\p{L})/u;

/** Parse an address into comparable parts (folded, stemmed). Works for PL, DE and UK layouts. */
export function addressParts(text: string): AddressParts {
  let s = matchKey(text.replace(/\n+/g, ", "))
    .replace(/\bnr\.?\s+(?=\d)/g, "")
    .replace(FLAT_WORDS, "/");
  const raw = stemPhrase(s);
  const out: AddressParts = { raw };
  let m = PL_POSTAL.exec(s);
  if (m) {
    out.postal = `${m[1]}-${m[2]}`;
    s = s.slice(0, m.index) + " , " + s.slice(m.index + m[0].length);
  } else if ((m = UK_POSTAL.exec(s)) && /\d/.test(m[1])) {
    out.postal = (m[1] + m[2]).toUpperCase();
    s = s.slice(0, m.index) + s.slice(m.index + m[0].length);
  } else if ((m = NUM5_POSTAL.exec(s))) {
    out.postal = m[1];
    s = s.slice(0, m.index) + " , " + s.slice(m.index + m[0].length);
  }
  const segs = s
    .split(/\s*,\s*/)
    .map((x) => x.trim())
    .filter(Boolean);
  // street + number: the first segment that contains a house number
  const numRe = /(?:^|\s)(\d+[a-z]?(?:\/\d+[a-z]?)?)(?=\s|$)/g;
  let streetSegIdx = -1;
  for (let i = 0; i < segs.length; i++) {
    // the LAST number of the segment is the house number ("ul. 3 Maja 16/50")
    const all = [...segs[i].matchAll(numRe)];
    const nm = all.at(-1);
    if (!nm || nm.index === undefined) continue;
    streetSegIdx = i;
    out.number = nm[1];
    const before = segs[i].slice(0, nm.index).trim();
    const after = segs[i].slice(nm.index + nm[0].length).trim();
    let words = (before || after.replace(/^(w|we|in)\s+.*$/, "")).split(/\s+/).filter(Boolean);
    // "ul. Leśnej 72 w Gdańsku": city after "w"
    const wIdx = after.search(/(?:^|\s)(w|we)\s+\p{L}/u);
    if (before && wIdx >= 0)
      out.city = after
        .slice(wIdx)
        .replace(/^\s*(w|we)\s+/, "")
        .split(/\s+/)
        .map(plStem)
        .join(" ");
    if (words.length) {
      for (const [re, t] of STREET_TYPES)
        if (re.test(words[0])) {
          out.streetType = t;
          words = words.slice(1);
          break;
        }
      out.street = words.map(plStem).join(" ") || undefined;
    }
    break;
  }
  if (!out.city) {
    const rest = segs.filter((_, i) => i !== streetSegIdx).filter((x) => /\p{L}/u.test(x));
    const cityWords = rest.at(-1)?.replace(/^(w|we)\s+/, "");
    if (cityWords) out.city = cityWords.split(/\s+/).map(plStem).join(" ");
  }
  return out;
}

/** Place key ("Gdańsku" ≡ "Gdańsk", "Zielonej Górze" ≡ "Zielona Góra"). */
export const placeKey = (s: string): string => stemPhrase(s.replace(/^(w|we|z|ze|do|na)\s+/i, ""));

// ---------------------------------------------------------------------------------------------------------------
// Per-label canonical key (everything except PERSON_NAME, which is resolved morphologically in cluster.ts)
// ---------------------------------------------------------------------------------------------------------------

/** Resolution bucket: mentions are only compared inside a bucket. IDs of all kinds share one bucket. */
export function bucketOf(label: PiiLabel): string {
  switch (label) {
    case "PERSON_IDENTIFIER":
    case "DOCUMENT_IDENTIFIER":
    case "ORGANIZATION_IDENTIFIER":
    case "ACCOUNT_IDENTIFIER":
    case "VEHICLE_IDENTIFIER":
    case "DEVICE_IDENTIFIER":
    case "BANK_ACCOUNT_IDENTIFIER":
    case "PAYMENT_CARD":
    case "DOCUMENT_REFERENCE":
      return "id";
    case "URL":
    case "IDENTIFYING_LINK":
      return "url";
    default:
      return label;
  }
}

/** Canonical key of a non-person mention inside its bucket. */
export function canonicalKey(label: PiiLabel, text: string): string {
  switch (label) {
    case "ORGANIZATION_NAME":
    case "PROPER_NAME":
      return orgKey(text);
    case "EMAIL_ADDRESS":
      return canonicalEmail(text);
    case "PHONE_NUMBER":
      return canonicalPhone(text);
    case "URL":
    case "IDENTIFYING_LINK":
      return canonicalUrl(text);
    case "IP_ADDRESS":
      return cleanText(text).toLowerCase();
    case "LOCATION":
      return placeKey(text);
    case "POSTAL_ADDRESS": {
      const a = addressParts(text);
      return a.number && a.street ? `${a.streetType ?? ""}|${a.street}|${a.number}` : a.raw;
    }
    case "DATE_TIME":
    case "DATE_OF_BIRTH": {
      const d = parseDate(text);
      return d ? dateKey(d) : matchKey(text);
    }
    case "FINANCIAL_AMOUNT": {
      const a = parseAmount(text);
      return a ? a.value.toFixed(2) : matchKey(text);
    }
    default:
      if (bucketOf(label) === "id" || LABEL_GROUP[label] === "id" || LABEL_GROUP[label] === "financial")
        return canonicalIdentifier(text, label);
      return matchKey(text);
  }
}
