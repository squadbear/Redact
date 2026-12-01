// Normalize date and amount spellings so the resolver can match equivalent values.
const PL_NOM = [
  "styczeń",
  "luty",
  "marzec",
  "kwiecień",
  "maj",
  "czerwiec",
  "lipiec",
  "sierpień",
  "wrzesień",
  "październik",
  "listopad",
  "grudzień",
];
const PL_GEN = [
  "stycznia",
  "lutego",
  "marca",
  "kwietnia",
  "maja",
  "czerwca",
  "lipca",
  "sierpnia",
  "września",
  "października",
  "listopada",
  "grudnia",
];
const PL_LOC = [
  "styczniu",
  "lutym",
  "marcu",
  "kwietniu",
  "maju",
  "czerwcu",
  "lipcu",
  "sierpniu",
  "wrześniu",
  "październiku",
  "listopadzie",
  "grudniu",
];
const EN_FULL = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const EN_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DE_FULL = [
  "Januar",
  "Februar",
  "März",
  "April",
  "Mai",
  "Juni",
  "Juli",
  "August",
  "September",
  "Oktober",
  "November",
  "Dezember",
];

const MONTHS = new Map<string, number>();
for (const names of [PL_NOM, PL_GEN, PL_LOC, EN_FULL, EN_ABBR, DE_FULL])
  names.forEach((name, i) => MONTHS.set(name.toLowerCase(), i + 1));
MONTHS.set("sept", 9);
MONTHS.set("jänner", 1);
MONTHS.set("maerz", 3);
const MONTH_ALT = [...MONTHS.keys()].sort((a, b) => b.length - a.length).join("|");

// ---------------------------------------------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------------------------------------------

export interface ParsedDate {
  y: number;
  m: number;
  d?: number;
  hh?: number;
  mi?: number;
}

interface DatePattern {
  re: RegExp;
  groups: Record<string, string>;
}
const LEAD = "(?:(?:z\\s+)?dnia\\s+|dn\\.\\s*|am\\s+|on\\s+|w\\s+|we\\s+)?";
const TIME =
  "(?:,?\\s*(?:godz\\.?\\s*|o\\s+godz\\.?\\s*|um\\s+|at\\s+)?(\\d{1,2})[:.](\\d{2})(?::(\\d{2}))?(?:\\s*(?:Uhr|h))?)?";
const SUFFIX = "(\\s*r\\.|\\s*roku|\\s*rok)?";
const DATE_PATTERNS: DatePattern[] = [
  // 2023-05-31[T09:14[:00]]
  {
    re: new RegExp(`^${LEAD}(\\d{4})-(\\d{1,2})-(\\d{1,2})(?:[T\\s](\\d{1,2}):(\\d{2})(?::(\\d{2}))?)?$`, "iu"),
    groups: { 1: "y", 2: "m", 3: "d", 4: "H", 5: "MI" },
  },
  // 31.05.2023 / 31-05-2023 / 31/05/23 [r.] [09:14]
  {
    re: new RegExp(`^${LEAD}(\\d{1,2})([./-])(\\d{1,2})\\2(\\d{4}|\\d{2})${SUFFIX}${TIME}$`, "iu"),
    groups: { 1: "d", 3: "m", 4: "y", 6: "H", 7: "MI" },
  },
  // 31 maja 2023 r. / 22. Mai 2025 / 11 March 2025 / 1st of March 2025 [09:14]
  {
    re: new RegExp(
      `^${LEAD}(\\d{1,2})(?:\\.|st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_ALT})\\.?,?\\s+(\\d{4})${SUFFIX}${TIME}$`,
      "iu",
    ),
    groups: { 1: "d", 2: "MON", 3: "y", 5: "H", 6: "MI" },
  },
  // March 11, 2025
  {
    re: new RegExp(`^${LEAD}(${MONTH_ALT})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})${TIME}$`, "iu"),
    groups: { 1: "MON", 2: "d", 3: "y", 4: "H", 5: "MI" },
  },
  // maj 2023 / lipcu 2023 r. / March 2025
  { re: new RegExp(`^${LEAD}(${MONTH_ALT})\\.?\\s+(\\d{4})${SUFFIX}$`, "iu"), groups: { 1: "MON", 2: "y" } },
];

const validYmd = (y: number, m: number, d?: number): boolean =>
  m >= 1 && m <= 12 && (d === undefined || (d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate()));

/** Parse a date/time mention. Returns null when it is not a recognisable calendar date. */
export function parseDate(textIn: string): ParsedDate | null {
  const text = textIn
    .normalize("NFKC")
    .replace(/[\s ]+/g, " ")
    .trim()
    .replace(/[,;]$/, "");
  for (const p of DATE_PATTERNS) {
    const m = p.re.exec(text);
    if (!m) continue;
    const out: Partial<ParsedDate> = {};
    for (const [gi, name] of Object.entries(p.groups)) {
      const v = m[Number(gi)];
      if (v === undefined) continue;
      switch (name) {
        case "y":
          out.y = v.length === 2 ? 2000 + Number(v) - (Number(v) > 69 ? 100 : 0) : Number(v);
          break;
        case "m":
          out.m = Number(v);
          break;
        case "d":
          out.d = Number(v);
          break;
        case "H":
          out.hh = Number(v);
          break;
        case "MI":
          out.mi = Number(v);
          break;
        case "MON": {
          const hit = MONTHS.get(v.toLowerCase());
          if (!hit) return null;
          out.m = hit;
          break;
        }
      }
    }
    if (out.y === undefined || out.m === undefined || !validYmd(out.y, out.m, out.d)) return null;
    if (out.hh !== undefined && (out.hh > 23 || (out.mi ?? 0) > 59)) return null;
    return { y: out.y, m: out.m, d: out.d, hh: out.hh, mi: out.mi };
  }
  return null;
}

/** ISO-like key: "2023-05-31", "2023-05" or "2023-05-31T09:14". */
export function dateKey(d: Pick<ParsedDate, "y" | "m" | "d" | "hh" | "mi">): string {
  const p2 = (n: number) => String(n).padStart(2, "0");
  let k = `${d.y}-${p2(d.m)}`;
  if (d.d !== undefined) k += `-${p2(d.d)}`;
  if (d.hh !== undefined) k += `T${p2(d.hh)}:${p2(d.mi ?? 0)}`;
  return k;
}

export interface ParsedAmount {
  value: number;
  currency?: string;
}

const CURRENCIES: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?:zł|pln|złotych|złote|złoty|złotego|złotym)/i, "PLN"],
  [/(?:eur|€|euro)/i, "EUR"],
  [/(?:usd|us\$|\$)/i, "USD"],
  [/(?:gbp|£)/i, "GBP"],
  [/chf/i, "CHF"],
  [/czk|kč/i, "CZK"],
];

function detectCurrency(s: string): string | undefined {
  for (const [re, code] of CURRENCIES) if (re.test(s)) return code;
  return undefined;
}

const PL_UNITS: Record<string, number> = {
  zero: 0,
  jeden: 1,
  jedna: 1,
  jedno: 1,
  dwa: 2,
  dwie: 2,
  trzy: 3,
  cztery: 4,
  pięć: 5,
  sześć: 6,
  siedem: 7,
  osiem: 8,
  dziewięć: 9,
  dziesięć: 10,
  jedenaście: 11,
  dwanaście: 12,
  trzynaście: 13,
  czternaście: 14,
  piętnaście: 15,
  szesnaście: 16,
  siedemnaście: 17,
  osiemnaście: 18,
  dziewiętnaście: 19,
  dwadzieścia: 20,
  trzydzieści: 30,
  czterdzieści: 40,
  pięćdziesiąt: 50,
  sześćdziesiąt: 60,
  siedemdziesiąt: 70,
  osiemdziesiąt: 80,
  dziewięćdziesiąt: 90,
  sto: 100,
  dwieście: 200,
  trzysta: 300,
  czterysta: 400,
  pięćset: 500,
  sześćset: 600,
  siedemset: 700,
  osiemset: 800,
  dziewięćset: 900,
};
const PL_SCALES: ReadonlyArray<readonly [RegExp, number]> = [
  [/^tysi(ąc|ące|ęcy)$/, 1e3],
  [/^milion(y|ów)?$/, 1e6],
  [/^miliard(y|ów)?$/, 1e9],
];

/** "szesnaście tysięcy dwieście pięć złotych 25/100" → 16205.25 (null if not Polish number words). */
export function parsePlWords(text: string): number | null {
  const words = text
    .toLowerCase()
    .replace(/[(),:]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  let total = 0,
    cur = 0,
    seen = false,
    i = 0;
  for (; i < words.length; i++) {
    const w = words[i];
    if (w in PL_UNITS) {
      cur += PL_UNITS[w];
      seen = true;
      continue;
    }
    const sc = PL_SCALES.find(([re]) => re.test(w));
    if (sc) {
      total += (cur || 1) * sc[1];
      cur = 0;
      seen = true;
      continue;
    }
    break;
  }
  if (!seen) return null;
  let value = total + cur;
  const rest = words.slice(i).join(" ");
  const frac = /(\d{1,2})\s*\/\s*100/.exec(rest) ?? /(\d{1,2})\s*gr/.exec(rest);
  if (frac) value += Number(frac[1]) / 100;
  return value;
}

/** Parse a numeric or worded amount. */
export function parseAmount(textIn: string): ParsedAmount | null {
  const text = textIn.normalize("NFKC").trim();
  const currency = detectCurrency(text);
  if (!/\d/.test(text.replace(/\d{1,2}\s*\/\s*100/, ""))) {
    const v = parsePlWords(text);
    return v === null ? null : { value: v, currency };
  }
  const m = /[-+]?\d(?:[\d\s .,']*\d)?/.exec(text);
  if (!m) return null;
  const raw = m[0];
  // Decimal separator: the last of "." / "," when both occur; a single "." / "," is decimal unless followed by
  // exactly 3 digits (then it groups thousands: "1,500", "12.400"); a repeated one always groups thousands.
  const puncts = raw.replace(/[^.,]/g, "");
  let decimal = "";
  if (puncts.includes(".") && puncts.includes(",")) decimal = puncts.at(-1)!;
  else if (puncts.length === 1) {
    const tail = raw.slice(raw.lastIndexOf(puncts) + 1);
    if (tail.length !== 3) decimal = puncts;
  }
  const thousands =
    raw
      .replace(/\d/g, "")
      .split("")
      .find((c) => c !== decimal) ?? "";
  let numStr = raw;
  if (thousands) numStr = numStr.split(thousands).join("");
  numStr = numStr.replace(/[\s\u00a0']/g, "");
  if (decimal === ",") numStr = numStr.replace(",", ".");
  else if (decimal === "") numStr = numStr.replace(/[.,]/g, "");
  const value = Number(numStr);
  if (!Number.isFinite(value)) return null;
  return { value, currency };
}
