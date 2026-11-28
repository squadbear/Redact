// Checksum-correct generators + validators for identifiers used in the corpus.
// Validators are exported so tests / other agents can reuse them.

const onlyDigits = (s) => String(s).replace(/\D/g, "");

// ---------- PESEL ----------
const PESEL_W = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3];
export function peselCheck(d10) {
  const s = d10.split("").reduce((a, c, i) => a + Number(c) * PESEL_W[i], 0);
  return (10 - (s % 10)) % 10;
}
export function makePesel(rng, { year, month, day, gender }) {
  const yy = String(year % 100).padStart(2, "0");
  const mm = String(month + (year >= 2000 ? 20 : year >= 1800 && year < 1900 ? 80 : 0)).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  const serial = rng.digits(3);
  const g = rng.int(0, 4) * 2 + (gender === "m" ? 1 : 0);
  const d10 = yy + mm + dd + serial + g;
  return d10 + peselCheck(d10);
}
export function isValidPesel(s) {
  const d = onlyDigits(s);
  return d.length === 11 && peselCheck(d.slice(0, 10)) === Number(d[10]);
}

// ---------- NIP ----------
const NIP_W = [6, 5, 7, 2, 3, 4, 5, 6, 7];
export function makeNip(
  rng,
  office = rng.pick(["525", "521", "527", "534", "677", "583", "951", "779", "113", "701"]),
) {
  for (;;) {
    const d9 = office + rng.digits(6);
    const c = d9.split("").reduce((a, ch, i) => a + Number(ch) * NIP_W[i], 0) % 11;
    if (c !== 10) return d9 + c;
  }
}
export function isValidNip(s) {
  const d = onlyDigits(s);
  if (d.length !== 10) return false;
  const c =
    d
      .slice(0, 9)
      .split("")
      .reduce((a, ch, i) => a + Number(ch) * NIP_W[i], 0) % 11;
  return c !== 10 && c === Number(d[9]);
}
export const fmtNipDashed = (n) => `${n.slice(0, 3)}-${n.slice(3, 6)}-${n.slice(6, 8)}-${n.slice(8)}`;

// ---------- REGON ----------
const R9 = [8, 9, 2, 3, 4, 5, 6, 7];
const R14 = [2, 4, 8, 5, 0, 9, 7, 3, 6, 1, 2, 4, 8];
const regonCheck = (d, w) => {
  const c = d.split("").reduce((a, ch, i) => a + Number(ch) * w[i], 0) % 11;
  return c === 10 ? 0 : c;
};
export function makeRegon9(rng) {
  const d8 = String(rng.int(1, 9)) + rng.digits(7);
  return d8 + regonCheck(d8, R9);
}
export function makeRegon14(rng, base9 = makeRegon9(rng)) {
  const d13 = base9 + rng.digits(4);
  return d13 + regonCheck(d13, R14);
}
export function isValidRegon(s) {
  const d = onlyDigits(s);
  if (d.length === 9) return regonCheck(d.slice(0, 8), R9) === Number(d[8]);
  if (d.length === 14) return isValidRegon(d.slice(0, 9)) && regonCheck(d.slice(0, 13), R14) === Number(d[13]);
  return false;
}

// ---------- KRS (no checksum) ----------
export const makeKrs = (rng) => "0000" + String(rng.int(100000, 999999));

// ---------- IBAN ----------
function mod97(numStr) {
  let r = 0;
  for (const ch of numStr) r = (r * 10 + Number(ch)) % 97;
  return r;
}
const ibanNumeric = (s) =>
  s
    .toUpperCase()
    .split("")
    .map((c) => (/[A-Z]/.test(c) ? String(c.charCodeAt(0) - 55) : c))
    .join("");
export function ibanCheckDigits(cc, bban) {
  return String(98 - mod97(ibanNumeric(bban + cc + "00"))).padStart(2, "0");
}
export function isValidIban(s) {
  const t = String(s).replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(t)) return false;
  return mod97(ibanNumeric(t.slice(4) + t.slice(0, 4))) === 1;
}
const SORT_W = [3, 9, 7, 1, 3, 9, 7];
export function makePlIban(rng, bank = rng.pick(["109", "102", "114", "105", "124", "116", "160", "249", "203"])) {
  const d7 = bank + rng.digits(4);
  const sc = (10 - (d7.split("").reduce((a, c, i) => a + Number(c) * SORT_W[i], 0) % 10)) % 10;
  const bban = d7 + sc + rng.digits(16);
  return "PL" + ibanCheckDigits("PL", bban) + bban;
}
export function makeDeIban(rng) {
  const bban = "100" + rng.digits(5) + rng.digits(10);
  return "DE" + ibanCheckDigits("DE", bban) + bban;
}
export function makeGbIban(rng) {
  const bban = rng.pick(["NWBK", "BARC", "LOYD", "HBUK"]) + rng.digits(6) + rng.digits(8);
  return "GB" + ibanCheckDigits("GB", bban) + bban;
}
export const fmtIban = (iban) => iban.replace(/(.{4})/g, "$1 ").trim();
/** Polish NRB without country code: "61 1090 1014 0000 0712 1981 2874" */
export const fmtNrb = (iban) => {
  const d = iban.slice(2);
  return (
    d.slice(0, 2) +
    " " +
    d
      .slice(2)
      .replace(/(.{4})/g, "$1 ")
      .trim()
  );
};

// ---------- Polish ID card (dowód osobisty) ----------
const letterVal = (c) => c.charCodeAt(0) - 55; // A=10
const IDC_W = [7, 3, 1, 9, 7, 3, 1, 7, 3];
export function makeIdCard(rng) {
  const L = "ABCDEFGHJKLMNPRSTUWXYZ";
  const letters =
    rng.pick(["A", "C", "D", "E", "W", "K", "R"]) + L[rng.int(0, L.length - 1)] + L[rng.int(0, L.length - 1)];
  const rest = rng.digits(5);
  const s =
    [...letters].reduce((a, c, i) => a + letterVal(c) * IDC_W[i], 0) +
    [...rest].reduce((a, c, i) => a + Number(c) * IDC_W[i + 4], 0);
  return letters + String(s % 10) + rest;
}
export function isValidIdCard(s) {
  const t = String(s).replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{3}\d{6}$/.test(t)) return false;
  const v = [...t].map((c, i) => (i < 3 ? letterVal(c) : Number(c)));
  return v.reduce((a, x, i) => a + x * IDC_W[i], 0) % 10 === 0;
}

// ---------- Payment card (Luhn) ----------
export function luhnOk(s) {
  const d = onlyDigits(s);
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let x = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) {
      x *= 2;
      if (x > 9) x -= 9;
    }
    sum += x;
  }
  return d.length >= 12 && sum % 10 === 0;
}
export function makeCard(rng, prefix = "4") {
  const body = prefix + rng.digits(15 - prefix.length);
  for (let c = 0; c < 10; c++) if (luhnOk(body + c)) return body + c;
  throw new Error("luhn");
}
export const fmtCard = (c) => c.replace(/(.{4})/g, "$1 ").trim();

// ---------- Księga wieczysta (land register) ----------
const KW_MAP = {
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
const kwVal = (c) => (/\d/.test(c) ? Number(c) : KW_MAP[c]);
const kwCheck = (s12) => [...s12].reduce((a, c, i) => a + kwVal(c) * [1, 3, 7][i % 3], 0) % 10;
export function makeKw(rng, court = rng.pick(["WA1M", "WA2M", "KR1P", "GD1G", "PO1P", "WA1I"])) {
  const num = rng.digits(8);
  return `${court}/${num}/${kwCheck(court + num)}`;
}
export function isValidKw(s) {
  const m = /^([A-Z0-9]{4})\/(\d{8})\/(\d)$/.exec(String(s).trim());
  return !!m && kwCheck(m[1] + m[2]) === Number(m[3]);
}

// ---------- German USt-IdNr (ISO 7064 MOD 11,10) ----------
function mod1110(d8) {
  let p = 10;
  for (const ch of d8) {
    let s = (Number(ch) + p) % 10;
    if (s === 0) s = 10;
    p = (2 * s) % 11;
  }
  const c = 11 - p;
  return c === 10 ? 0 : c;
}
export function makeDeVat(rng) {
  const d8 = String(rng.int(1, 9)) + rng.digits(7);
  return "DE" + d8 + mod1110(d8);
}
export function isValidDeVat(s) {
  const m = /^DE(\d{8})(\d)$/.exec(String(s).replace(/\s/g, ""));
  return !!m && mod1110(m[1]) === Number(m[2]);
}

// ---------- UK VAT (mod 97 legacy scheme) ----------
export function makeGbVat(rng) {
  for (;;) {
    const d7 = String(rng.int(1, 9)) + rng.digits(6);
    const t = [...d7].reduce((a, c, i) => a + Number(c) * (8 - i), 0);
    const chk = (97 - (t % 97)) % 97;
    if (chk < 97) return `GB${d7.slice(0, 3)} ${d7.slice(3, 7)} ${String(chk).padStart(2, "0")}`;
  }
}
export function isValidGbVat(s) {
  const d = onlyDigits(s);
  if (d.length !== 9) return false;
  const t = [...d.slice(0, 7)].reduce((a, c, i) => a + Number(c) * (8 - i), 0);
  return (t + Number(d.slice(7))) % 97 === 0;
}

// ---------- corruption helpers for deliberately INVALID ids ----------
/** Change the last digit so the checksum no longer matches (keeps format). */
export function breakLastDigit(s) {
  const i = s.search(/\d(?=\D*$)/);
  const d = Number(s[i]);
  return s.slice(0, i) + String((d + 3) % 10) + s.slice(i + 1);
}

export const VALIDATORS = {
  PESEL: isValidPesel,
  NIP: isValidNip,
  REGON: isValidRegon,
  IBAN: isValidIban,
  IDCARD: isValidIdCard,
  CARD: luhnOk,
  KW: isValidKw,
  DEVAT: isValidDeVat,
  GBVAT: isValidGbVat,
};
