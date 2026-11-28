// Shared legal vocabulary: decoys (NOT PII) and small helpers.
import { decoy } from "../model.mjs";

export const ST = {
  kc: (a) => decoy(`art. ${a} k.c.`, "statute"),
  kpc: (a) => decoy(`art. ${a} k.p.c.`, "statute"),
  kk: (a) => decoy(`art. ${a} k.k.`, "statute"),
  ksh: (a) => decoy(`art. ${a} k.s.h.`, "statute"),
  raw: (s) => decoy(s, "statute"),
};
export const KC = [
  "471",
  "354 § 1",
  "355 § 2",
  "361 § 1",
  "455",
  "481 § 1",
  "481 § 2",
  "498 § 1",
  "499",
  "535",
  "627",
  "734 § 1",
  "750",
  "774",
  "65 § 2",
  "353¹",
  "5",
  "6",
  "56",
  "117 § 2",
  "118",
  "120 § 1",
  "405",
  "410 § 2",
  "415",
  "483 § 1",
  "484 § 1",
  "488 § 1",
];
export const KPC = [
  "98 § 1",
  "98 § 1¹",
  "98 § 3",
  "100",
  "108 § 1",
  "227",
  "232",
  "233 § 1",
  "235² § 1 pkt 2",
  "245",
  "278 § 1",
  "299",
  "321 § 1",
  "328 § 1",
  "458¹⁰",
  "505¹",
  "187 § 1 pkt 2",
];
export const DZU = [
  "(t.j. Dz.U. z 2023 r. poz. 1610 ze zm.)",
  "(t.j. Dz.U. z 2024 r. poz. 1568)",
  "(Dz.U. z 2023 r. poz. 1935)",
  "(t.j. Dz.U. z 2023 r. poz. 1790)",
  "(t.j. Dz.U. z 2022 r. poz. 1360)",
  "(Dz.U. z 2024 r. poz. 1061)",
  "(t.j. Dz.U. z 2024 r. poz. 1514)",
];
export const ACTS = [
  "ustawy z dnia 23 kwietnia 1964 r. – Kodeks cywilny (t.j. Dz.U. z 2024 r. poz. 1061)",
  "ustawy z dnia 17 listopada 1964 r. – Kodeks postępowania cywilnego (t.j. Dz.U. z 2024 r. poz. 1568)",
  "ustawy z dnia 8 marca 2013 r. o przeciwdziałaniu nadmiernym opóźnieniom w transakcjach handlowych (t.j. Dz.U. z 2023 r. poz. 1790)",
  "rozporządzenia Ministra Sprawiedliwości z dnia 22 października 2015 r. w sprawie opłat za czynności radców prawnych (t.j. Dz.U. z 2023 r. poz. 1935)",
  "ustawy z dnia 15 listopada 1984 r. – Prawo przewozowe (t.j. Dz.U. z 2020 r. poz. 8)",
  "ustawy z dnia 11 marca 2004 r. o podatku od towarów i usług (t.j. Dz.U. z 2024 r. poz. 361)",
  "ustawy z dnia 15 września 2000 r. – Kodeks spółek handlowych (t.j. Dz.U. z 2024 r. poz. 18)",
];
export const EU = [
  "rozporządzenia Parlamentu Europejskiego i Rady (UE) 2016/679 z dnia 27 kwietnia 2016 r.",
  "dyrektywy Parlamentu Europejskiego i Rady 2011/7/UE",
  "dyrektywy Rady 93/13/EWG",
  "Regulation (EU) 2016/679",
  "Directive 2011/7/EU",
  "Council Directive 2006/112/EC",
];
export const CASELAW = [
  "wyrok Sądu Najwyższego z dnia 5 października 2012 r., IV CSK 166/12",
  "uchwała Sądu Najwyższego z dnia 17 lutego 2016 r., III CZP 111/15",
  "wyrok Sądu Apelacyjnego w Warszawie z dnia 12 stycznia 2021 r., I ACa 512/20",
  "postanowienie Sądu Najwyższego z dnia 7 lipca 2017 r., V CSK 629/16",
  "wyrok Sądu Najwyższego z dnia 19 marca 2019 r., II CSK 14/18",
  "wyrok Sądu Najwyższego z dnia 26 maja 2017 r., I CSK 470/16",
  "wyrok Sądu Apelacyjnego w Poznaniu z dnia 3 lutego 2022 r., I AGa 233/20",
  "uchwała składu siedmiu sędziów Sądu Najwyższego z dnia 29 lutego 2016 r., III CZP 92/15",
  "wyrok TSUE z dnia 3 października 2019 r., C-260/18",
  "wyrok TSUE z dnia 16 lipca 2020 r., C-311/18",
  "wyrok TSUE z dnia 30 kwietnia 2014 r., C-26/13",
];
export const COURTS = {
  srMok: "Sąd Rejonowy dla Warszawy-Mokotowa w Warszawie",
  srWaw: "Sąd Rejonowy dla m.st. Warszawy w Warszawie",
  soWaw: "Sąd Okręgowy w Warszawie",
  saWaw: "Sąd Apelacyjny w Warszawie",
  sn: "Sąd Najwyższy",
  srPiaseczno: "Sąd Rejonowy w Piasecznie",
  soPoz: "Sąd Okręgowy w Poznaniu",
  srPozGosp: "Sąd Rejonowy Poznań – Nowe Miasto i Wilda w Poznaniu",
  soKrk: "Sąd Okręgowy w Krakowie",
  srGdPn: "Sąd Rejonowy Gdańsk-Północ w Gdańsku",
};
export const court = (k) => decoy(COURTS[k] ?? k, "court");
export const generic = (s) => decoy(s, "generic");
export const product = (s) => decoy(s, "product");
export const caselaw = (s) => decoy(s, "caselaw");
export const act = (s) => decoy(s, "statute");
