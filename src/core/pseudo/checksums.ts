// Checksum validators and generators for identifiers that surrogates must keep VALID (format-preserving).
// PESEL, NIP, REGON-9/14, IBAN (ISO 13616 mod-97, incl. the Polish NRB sort-code digit), Luhn (cards),
// Polish ID card (dowód osobisty). Generators take an Rng so output is deterministic per entity.

import type { Rng } from "./prng.ts";

const sumW = (d: string, w: readonly number[]): number => w.reduce((s, x, i) => s + x * (d.charCodeAt(i) - 48), 0);

// ---- PESEL ----------------------------------------------------------------------------------------------------------
const PESEL_W = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3];
export function peselValid(s: string): boolean {
  if (!/^\d{11}$/.test(s)) return false;
  if ((10 - (sumW(s, PESEL_W) % 10)) % 10 !== s.charCodeAt(10) - 48) return false;
  return peselBirthDate(s) !== null;
}
/** Birth date encoded in a PESEL (null if the month code is invalid). */
export function peselBirthDate(s: string): { y: number; m: number; d: number } | null {
  const yy = Number(s.slice(0, 2)),
    mm = Number(s.slice(2, 4)),
    dd = Number(s.slice(4, 6));
  const centuries: Array<[number, number]> = [
    [80, 1800],
    [0, 1900],
    [20, 2000],
    [40, 2100],
    [60, 2200],
  ];
  for (const [off, base] of centuries) {
    const m = mm - off;
    if (m >= 1 && m <= 12) {
      const y = base + yy;
      const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return dd >= 1 && dd <= dim ? { y, m, d: dd } : null;
    }
  }
  return null;
}
/** Random valid PESEL; optional fixed birth date / sex ("m" odd, "f" even 10th digit). */
export function genPesel(
  rng: Rng,
  opts: { birth?: { y: number; m: number; d: number }; sex?: "m" | "f" } = {},
): string {
  const y = opts.birth?.y ?? rng.int(1945, 2004);
  const m = opts.birth?.m ?? rng.int(1, 12);
  const d = opts.birth?.d ?? rng.int(1, new Date(Date.UTC(y, m, 0)).getUTCDate());
  const off = y >= 2200 ? 60 : y >= 2100 ? 40 : y >= 2000 ? 20 : y >= 1900 ? 0 : 80;
  const p2 = (n: number) => String(n).padStart(2, "0");
  let s = p2(y % 100) + p2(m + off) + p2(d) + rng.digits(3);
  const sexDigit = opts.sex
    ? opts.sex === "m"
      ? rng.pick([1, 3, 5, 7, 9])
      : rng.pick([0, 2, 4, 6, 8])
    : rng.int(0, 9);
  s += String(sexDigit);
  return s + String((10 - (sumW(s, PESEL_W) % 10)) % 10);
}

// ---- NIP ------------------------------------------------------------------------------------------------------------
const NIP_W = [6, 5, 7, 2, 3, 4, 5, 6, 7];
export function nipValid(s: string): boolean {
  if (!/^\d{10}$/.test(s)) return false;
  const c = sumW(s, NIP_W) % 11;
  return c !== 10 && c === s.charCodeAt(9) - 48;
}
export function genNip(rng: Rng): string {
  for (;;) {
    const s = String(rng.int(101, 999)) + rng.digits(6);
    const c = sumW(s, NIP_W) % 11;
    if (c !== 10) return s + String(c);
  }
}

// ---- REGON ----------------------------------------------------------------------------------------------------------
const REGON9_W = [8, 9, 2, 3, 4, 5, 6, 7];
const REGON14_W = [2, 4, 8, 5, 0, 9, 7, 3, 6, 1, 2, 4, 8];
export function regonValid(s: string): boolean {
  if (/^\d{9}$/.test(s)) return (sumW(s, REGON9_W) % 11) % 10 === s.charCodeAt(8) - 48;
  if (/^\d{14}$/.test(s)) return regonValid(s.slice(0, 9)) && (sumW(s, REGON14_W) % 11) % 10 === s.charCodeAt(13) - 48;
  return false;
}
export function genRegon(rng: Rng, length: 9 | 14): string {
  const b8 = String(rng.int(1, 9)) + rng.digits(7);
  const r9 = b8 + String((sumW(b8, REGON9_W) % 11) % 10);
  if (length === 9) return r9;
  const b13 = r9 + rng.digits(4);
  return b13 + String((sumW(b13, REGON14_W) % 11) % 10);
}

// ---- IBAN -----------------------------------------------------------------------------------------------------------
function mod97(numeric: string): number {
  let r = 0;
  for (let i = 0; i < numeric.length; i += 7) r = Number(String(r) + numeric.slice(i, i + 7)) % 97;
  return r;
}
const ibanNumeric = (s: string): string => s.replace(/[A-Z]/g, (ch) => String(ch.charCodeAt(0) - 55));
export function ibanValid(iban: string): boolean {
  const s = iban.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z\d]{11,30}$/.test(s)) return false;
  return mod97(ibanNumeric(s.slice(4) + s.slice(0, 4))) === 1;
}
/** Check digits for country + BBAN. */
export function ibanCheck(country: string, bban: string): string {
  return String(98 - mod97(ibanNumeric(bban + country + "00"))).padStart(2, "0");
}
const NRB_SORT_W = [3, 9, 7, 1, 3, 9, 7];
/** Polish 8-digit sort code (bank 3 digits + branch 4 + check digit). */
export function genPlSortCode(rng: Rng): string {
  const s = String(rng.int(101, 299)) + rng.digits(4);
  return s + String((10 - (sumW(s, NRB_SORT_W) % 10)) % 10);
}
/**
 * IBAN with the same country and BBAN SHAPE as `like` (letters stay letters, digits stay digits); Polish ones
 * also get a valid sort-code digit. Returns compact upper-case text.
 */
export function genIbanLike(rng: Rng, like: string): string {
  const s = like.replace(/\s+/g, "").toUpperCase();
  const country = /^[A-Z]{2}/.test(s) ? s.slice(0, 2) : "PL";
  const bbanShape = /^[A-Z]{2}\d{2}/.test(s) ? s.slice(4) : s.replace(/^\d{2}/, "");
  let bban: string;
  if (country === "PL" && /^\d{24}$/.test(bbanShape)) bban = genPlSortCode(rng) + rng.digits(16);
  else
    bban = bbanShape
      .replace(/[A-Z]/g, () => String.fromCharCode(65 + rng.int(0, 25)))
      .replace(/\d/g, () => String(rng.int(0, 9)));
  return country + ibanCheck(country, bban) + bban;
}

// ---- Luhn (payment cards) -------------------------------------------------------------------------------------------
export function luhnValid(s: string): boolean {
  const d = s.replace(/\D/g, "");
  if (d.length < 12) return false;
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
/** Luhn-valid number of `length` digits starting with `prefix`. */
export function genLuhn(rng: Rng, length: number, prefix = ""): string {
  const body = prefix + rng.digits(length - 1 - prefix.length);
  for (let c = 0; c <= 9; c++) if (luhnValid(body + c)) return body + c;
  return body + "0";
}

// ---- Polish ID card (dowód osobisty): AAA + check digit + 5 digits ------------------------------------------------------
const IDC_W = [7, 3, 1, 9, 7, 3, 1, 7, 3];
const idcVal = (ch: string): number => (/[A-Z]/.test(ch) ? ch.charCodeAt(0) - 55 : ch.charCodeAt(0) - 48);
export function idCardValid(s: string): boolean {
  const c = s.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{3}\d{6}$/.test(c)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) if (i !== 3) sum += idcVal(c[i]) * IDC_W[i];
  return sum % 10 === idcVal(c[3]);
}
export function genIdCard(rng: Rng): string {
  const L = "ABCDEFGHIJKLMNOPRSTUWXYZ";
  const letters = L[rng.int(0, L.length - 1)] + L[rng.int(0, L.length - 1)] + L[rng.int(0, L.length - 1)];
  const tail = rng.digits(5);
  let sum = 0;
  const probe = letters + "0" + tail;
  for (let i = 0; i < 9; i++) if (i !== 3) sum += idcVal(probe[i]) * IDC_W[i];
  return letters + String(sum % 10) + tail;
}
