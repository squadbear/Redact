// Value parsing for dates and amounts: canonical keys for matching ("31 maja 2023 r." ≡ "31.05.2023") and
// format templates for re-rendering shifted / scaled values in exactly the original style.
//
//   parseDate("31 maja 2023 r.")  → { y: 2023, m: 5, d: 31, template: "{d} {MON} {yyyy} r.", month: {lang:"pl",form:"gen"} }
//   formatDate(shifted, parsed)   → "14 czerwca 2023 r."
//   parseAmount("16 205,25 zł")   → { value: 16205.25, currency: "PLN", template: "{n} zł", num: {...} }
//   parseAmount("szesnaście tysięcy dwieście pięć złotych 25/100") → { value: 16205.25, currency: "PLN", words: true }

// ---------------------------------------------------------------------------------------------------------------
// Months
// ---------------------------------------------------------------------------------------------------------------

type MonthLang = "pl" | "en" | "de";
type MonthForm = "nom" | "gen" | "loc" | "full" | "abbr";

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

const MONTH_TABLES: Record<string, readonly string[]> = {
  "pl:nom": PL_NOM,
  "pl:gen": PL_GEN,
  "pl:loc": PL_LOC,
  "en:full": EN_FULL,
  "en:abbr": EN_ABBR,
  "de:full": DE_FULL,
};

interface MonthHit {
  m: number;
  lang: MonthLang;
  form: MonthForm;
}
const MONTHS = new Map<string, MonthHit>();
for (const [k, arr] of Object.entries(MONTH_TABLES)) {
  const [lang, form] = k.split(":") as [MonthLang, MonthForm];
  arr.forEach((name, i) => {
    if (!MONTHS.has(name.toLowerCase())) MONTHS.set(name.toLowerCase(), { m: i + 1, lang, form });
  });
}
MONTHS.set("sept", { m: 9, lang: "en", form: "abbr" });
MONTHS.set("jänner", { m: 1, lang: "de", form: "full" });
MONTHS.set("maerz", { m: 3, lang: "de", form: "full" });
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
  ss?: number;
  /** Original text with placeholders: {d} {dd} {m} {mm} {MON} {yyyy} {yy} {HH} {H} {MI} {SS}. */
  template: string;
  month?: MonthHit & { upper: boolean; title: boolean };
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
    re: new RegExp(`^${LEAD}(\\d{4})-(\\d{1,2})-(\\d{1,2})(?:[T\\s](\\d{1,2}):(\\d{2})(?::(\\d{2}))?)?$`, "iud"),
    groups: { 1: "y", 2: "m", 3: "d", 4: "H", 5: "MI", 6: "SS" },
  },
  // 31.05.2023 / 31-05-2023 / 31/05/23 [r.] [09:14]
  {
    re: new RegExp(`^${LEAD}(\\d{1,2})([./-])(\\d{1,2})\\2(\\d{4}|\\d{2})${SUFFIX}${TIME}$`, "iud"),
    groups: { 1: "d", 3: "m", 4: "y", 6: "H", 7: "MI", 8: "SS" },
  },
  // 31 maja 2023 r. / 22. Mai 2025 / 11 March 2025 / 1st of March 2025 [09:14]
  {
    re: new RegExp(
      `^${LEAD}(\\d{1,2})(?:\\.|st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_ALT})\\.?,?\\s+(\\d{4})${SUFFIX}${TIME}$`,
      "iud",
    ),
    groups: { 1: "d", 2: "MON", 3: "y", 5: "H", 6: "MI", 7: "SS" },
  },
  // March 11, 2025
  {
    re: new RegExp(`^${LEAD}(${MONTH_ALT})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})${TIME}$`, "iud"),
    groups: { 1: "MON", 2: "d", 3: "y", 4: "H", 5: "MI", 6: "SS" },
  },
  // maj 2023 / lipcu 2023 r. / March 2025
  { re: new RegExp(`^${LEAD}(${MONTH_ALT})\\.?\\s+(\\d{4})${SUFFIX}$`, "iud"), groups: { 1: "MON", 2: "y" } },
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
    const out: Partial<ParsedDate> & { template: string } = { template: "" };
    const parts: Array<{ s: number; e: number; ph: string }> = [];
    let month: ParsedDate["month"];
    for (const [gi, name] of Object.entries(p.groups)) {
      const v = m[Number(gi)];
      const idx = (m as RegExpExecArray & { indices?: Array<[number, number]> }).indices?.[Number(gi)];
      if (v === undefined || !idx) continue;
      let ph = name;
      switch (name) {
        case "y":
          out.y = v.length === 2 ? 2000 + Number(v) - (Number(v) > 69 ? 100 : 0) : Number(v);
          ph = v.length === 2 ? "yy" : "yyyy";
          break;
        case "m":
          out.m = Number(v);
          ph = v.length === 2 ? "mm" : "m";
          break;
        case "d":
          out.d = Number(v);
          ph = v.length === 2 ? "dd" : "d";
          break;
        case "H":
          out.hh = Number(v);
          ph = v.length === 2 ? "HH" : "H";
          break;
        case "MI":
          out.mi = Number(v);
          break;
        case "SS":
          out.ss = Number(v);
          break;
        case "MON": {
          const hit = MONTHS.get(v.toLowerCase());
          if (!hit) return null;
          out.m = hit.m;
          const letters = v.replace(/[^\p{L}]/gu, "");
          month = {
            ...hit,
            upper: letters.length > 1 && letters === letters.toUpperCase(),
            title: v[0] === v[0].toUpperCase(),
          };
          break;
        }
      }
      parts.push({ s: idx[0], e: idx[1], ph: `{${ph}}` });
    }
    if (out.y === undefined || out.m === undefined || !validYmd(out.y, out.m, out.d)) return null;
    if (out.hh !== undefined && (out.hh > 23 || (out.mi ?? 0) > 59)) return null;
    parts.sort((a, b) => a.s - b.s);
    let tpl = "",
      pos = 0;
    for (const x of parts) {
      tpl += text.slice(pos, x.s) + x.ph;
      pos = x.e;
    }
    tpl += text.slice(pos);
    return { y: out.y, m: out.m, d: out.d, hh: out.hh, mi: out.mi, ss: out.ss, template: tpl, month };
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

/** Shift a parsed date by whole days (month-only dates shift their 15th, keeping intervals in months coherent). */
export function shiftDate(d: ParsedDate, days: number): ParsedDate {
  const t = Date.UTC(d.y, d.m - 1, d.d ?? 15) + days * 86_400_000;
  const nd = new Date(t);
  return { ...d, y: nd.getUTCFullYear(), m: nd.getUTCMonth() + 1, d: d.d === undefined ? undefined : nd.getUTCDate() };
}

/** Render a (shifted) date with the template and month style of the original. */
export function formatDate(d: ParsedDate): string {
  const p2 = (n: number) => String(n).padStart(2, "0");
  let monName = "";
  if (d.month) {
    const table = MONTH_TABLES[`${d.month.lang}:${d.month.form}`] ?? PL_GEN;
    monName = table[d.m - 1];
    if (d.month.upper) monName = monName.toUpperCase();
    else if (!d.month.title) monName = monName.toLowerCase();
    else monName = monName[0].toUpperCase() + monName.slice(1);
  }
  return d.template.replace(/\{(dd|d|mm|m|MON|yyyy|yy|HH|H|MI|SS)\}/g, (_, k: string) => {
    switch (k) {
      case "dd":
        return p2(d.d ?? 1);
      case "d":
        return String(d.d ?? 1);
      case "mm":
        return p2(d.m);
      case "m":
        return String(d.m);
      case "MON":
        return monName;
      case "yyyy":
        return String(d.y);
      case "yy":
        return p2(d.y % 100);
      case "HH":
        return p2(d.hh ?? 0);
      case "H":
        return String(d.hh ?? 0);
      case "MI":
        return p2(d.mi ?? 0);
      case "SS":
        return p2(d.ss ?? 0);
      default:
        return "";
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------------------------------------------

export interface NumberFormat {
  thousands: string; // "", " ", ".", ",", "'", " "
  decimal: string; // ",", "." or "" (integer)
  decimals: number;
}

export interface ParsedAmount {
  value: number;
  currency?: string;
  /** Written out in words ("słownie"); re-rendered with plAmountWords. */
  words?: boolean;
  /** Text with "{n}" in place of the number (numeric amounts only). */
  template?: string;
  num?: NumberFormat;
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
    return v === null ? null : { value: v, currency, words: true };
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
  const decimals = decimal ? raw.length - raw.lastIndexOf(decimal) - 1 : 0;
  return {
    value,
    currency,
    template: text.slice(0, m.index) + "{n}" + text.slice(m.index + raw.length),
    num: { thousands, decimal, decimals },
  };
}

/** Format a number with a NumberFormat ("1 500,00"). */
export function formatNumber(value: number, f: NumberFormat): string {
  const neg = value < 0;
  const fixed = Math.abs(value).toFixed(f.decimals);
  const [int, frac] = fixed.split(".");
  const intFmt = f.thousands ? int.replace(/\B(?=(\d{3})+(?!\d))/g, f.thousands) : int;
  return (neg ? "-" : "") + intFmt + (f.decimals ? f.decimal + frac : "");
}

/** Re-render an amount in the style of the original (numeric template or Polish words). */
export function formatAmount(value: number, original: ParsedAmount): string {
  if (original.words) return plAmountWords(value);
  return (original.template ?? "{n}").replace(
    "{n}",
    formatNumber(value, original.num ?? { thousands: " ", decimal: ",", decimals: 2 }),
  );
}

// ---- Polish number words ------------------------------------------------------------------------------------------

const ONES = [
  "",
  "jeden",
  "dwa",
  "trzy",
  "cztery",
  "pięć",
  "sześć",
  "siedem",
  "osiem",
  "dziewięć",
  "dziesięć",
  "jedenaście",
  "dwanaście",
  "trzynaście",
  "czternaście",
  "piętnaście",
  "szesnaście",
  "siedemnaście",
  "osiemnaście",
  "dziewiętnaście",
];
const TENS = [
  "",
  "",
  "dwadzieścia",
  "trzydzieści",
  "czterdzieści",
  "pięćdziesiąt",
  "sześćdziesiąt",
  "siedemdziesiąt",
  "osiemdziesiąt",
  "dziewięćdziesiąt",
];
const HUNDREDS = [
  "",
  "sto",
  "dwieście",
  "trzysta",
  "czterysta",
  "pięćset",
  "sześćset",
  "siedemset",
  "osiemset",
  "dziewięćset",
];

function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  const u = n % 10,
    t = n % 100;
  return u >= 2 && u <= 4 && !(t >= 12 && t <= 14) ? few : many;
}
function triple(n: number): string[] {
  const h = Math.floor(n / 100),
    r = n % 100;
  return [HUNDREDS[h], ...(r < 20 ? [ONES[r]] : [TENS[Math.floor(r / 10)], ONES[r % 10]])].filter(Boolean);
}

/** 16205 → "szesnaście tysięcy dwieście pięć" */
export function plNumberWords(n: number): string {
  n = Math.floor(Math.abs(n));
  if (n === 0) return "zero";
  const out: string[] = [];
  const scales: Array<[number, string, string, string]> = [
    [1e9, "miliard", "miliardy", "miliardów"],
    [1e6, "milion", "miliony", "milionów"],
    [1e3, "tysiąc", "tysiące", "tysięcy"],
  ];
  for (const [v, one, few, many] of scales) {
    const k = Math.floor(n / v);
    if (k) {
      out.push(...(k === 1 ? [] : triple(k)), plural(k, one, few, many));
      n %= v;
    }
  }
  out.push(...triple(n));
  return out.join(" ");
}

/** 16205.25 → "szesnaście tysięcy dwieście pięć złotych 25/100" */
export function plAmountWords(value: number): string {
  const zl = Math.floor(value + 1e-9);
  const gr = Math.round((value - zl) * 100);
  return `${plNumberWords(zl)} ${plural(zl, "złoty", "złote", "złotych")} ${String(gr).padStart(2, "0")}/100`;
}
