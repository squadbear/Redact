// Offline quality metrics on captured spans (no browser): label-agnostic recall of hand-listed core personal data
// (GOLD_CORE) and char-level mask agreement between two variants.
import { AGREEMENT_TEXTS, GOLD_CORE, LONG_DOCS } from "./corpus.mjs";

const TEXTS = new Map([...AGREEMENT_TEXTS, ...LONG_DOCS].map((d) => [d.id, d.text]));
const ALL_GOLD = [...new Set(Object.values(GOLD_CORE).flat())];
const isAlnum = (c) => /[\p{L}\p{N}]/u.test(c);

/** All occurrences of any gold string in `text`, as [start, end) (overlaps merged). */
export function goldOccurrences(text) {
  const occ = [];
  for (const g of ALL_GOLD) {
    for (let i = text.indexOf(g); i >= 0; i = text.indexOf(g, i + 1)) occ.push([i, i + g.length]);
  }
  occ.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged = [];
  for (const o of occ) {
    const last = merged.at(-1);
    if (last && o[0] < last[1]) last[1] = Math.max(last[1], o[1]);
    else merged.push([...o]);
  }
  return merged;
}

function maskOf(text, spans) {
  const m = new Uint8Array(text.length);
  for (const s of spans) m.fill(1, s[0], s[1]);
  return m;
}

/** Label-agnostic recall of the gold personal data: char-level, fully-masked occurrences and leaks (<50% masked). */
export function coreRecall(spansByDoc) {
  let goldChars = 0,
    coveredChars = 0,
    occ = 0,
    full = 0,
    leaks = 0,
    maskedOutside = 0,
    alnumChars = 0;
  const leakList = [];
  for (const d of spansByDoc) {
    const text = TEXTS.get(d.id);
    if (!text) continue;
    const m = maskOf(text, d.spans);
    const goldMask = new Uint8Array(text.length);
    for (const [a, b] of goldOccurrences(text)) {
      goldMask.fill(1, a, b);
      let g = 0,
        c = 0;
      for (let i = a; i < b; i++)
        if (isAlnum(text[i])) {
          g++;
          if (m[i]) c++;
        }
      goldChars += g;
      coveredChars += c;
      occ++;
      if (c === g) full++;
      if (c < g / 2) {
        leaks++;
        if (leakList.length < 40) leakList.push(`${d.id}: ${text.slice(a, b)}`);
      }
    }
    for (let i = 0; i < text.length; i++)
      if (isAlnum(text[i])) {
        alnumChars++;
        if (m[i] && !goldMask[i]) maskedOutside++;
      }
  }
  return {
    occurrences: occ,
    charRecall: coveredChars / goldChars,
    fullyMasked: full / occ,
    leaks,
    leakList,
    maskedOutsideGoldShare: maskedOutside / alnumChars,
  };
}

/** Char-level (alnum) agreement of the masked area, label-agnostic (what matters for redaction). */
export function maskAgreement(refByDoc, cmpByDoc) {
  const C = new Map(cmpByDoc.map((d) => [d.id, d.spans]));
  let both = 0,
    onlyRef = 0,
    onlyCmp = 0;
  for (const d of refByDoc) {
    const text = TEXTS.get(d.id);
    const cs = C.get(d.id);
    if (!text || !cs) continue;
    const a = maskOf(text, d.spans),
      b = maskOf(text, cs);
    for (let i = 0; i < text.length; i++) {
      if (!isAlnum(text[i])) continue;
      if (a[i] && b[i]) both++;
      else if (a[i]) onlyRef++;
      else if (b[i]) onlyCmp++;
    }
  }
  return {
    charMaskF1: (2 * both) / (2 * both + onlyRef + onlyCmp),
    onlyRefChars: onlyRef,
    onlyCmpChars: onlyCmp,
    bothChars: both,
  };
}

/** Exact (start, end, label) span agreement, restricted to a label set (or all). */
export function spanAgreement(refByDoc, cmpByDoc, labels = null) {
  const C = new Map(cmpByDoc.map((d) => [d.id, d.spans]));
  const keep = (s) => !labels || labels.has(s[2]);
  let nr = 0,
    nc = 0,
    m = 0;
  for (const d of refByDoc) {
    const cs = C.get(d.id);
    if (!cs) continue;
    const key = (s) => `${s[0]}:${s[1]}:${s[2]}`;
    const R = new Set(d.spans.filter(keep).map(key)),
      K = new Set(cs.filter(keep).map(key));
    nr += R.size;
    nc += K.size;
    for (const k of K) if (R.has(k)) m++;
  }
  return { spanF1: nr + nc ? (2 * m) / (nr + nc) : 1, ref: nr, cmp: nc, matched: m };
}

export const CORE_LABELS = new Set([
  "PERSON_NAME",
  "PERSON_IDENTIFIER",
  "DATE_OF_BIRTH",
  "EMAIL_ADDRESS",
  "PHONE_NUMBER",
  "POSTAL_ADDRESS",
  "BANK_ACCOUNT_IDENTIFIER",
  "PAYMENT_CARD",
  "DOCUMENT_IDENTIFIER",
  "VEHICLE_IDENTIFIER",
  "IP_ADDRESS",
]);
