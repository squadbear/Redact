import { describe, expect, it } from "vitest";
import * as LX from "../../src/core/pseudo/lexicon.ts";
import { firstNameLexicon } from "../../src/core/resolve/lexicon-pl.ts";
import {
  adjFeminine,
  adjMasculine,
  analyzeFirstName,
  analyzeSurname,
  analyzeSurnameCompound,
  type Case,
  casesOf,
  type DeclClass,
  paradigm,
} from "../../src/core/resolve/morph-pl.ts";
import { parsePersonName } from "../../src/core/resolve/person.ts";

// Hand-written declension tables of the 28 corpus persons (independent of this code): 6 cases each.
// (dynamic import with a non-literal path: the corpus scripts are untyped .mjs)
interface PlPerson {
  key: string;
  gender: "m" | "f";
  type: string;
  first: string[];
  last: string[];
}
const NAMES_MODULE = "../../scripts/corpus/names.mjs";
const { PL_PERSONS } = (await import(/* @vite-ignore */ NAMES_MODULE)) as { PL_PERSONS: PlPerson[] };

const C6: Case[] = ["nom", "gen", "dat", "acc", "ins", "loc"];

/**
 * Gold paradigms written by hand (nom, gen, dat, acc, ins, loc, voc) for names used as SURROGATES — the forms the
 * pseudonymizer will print. Covers every alternation the generator implements.
 */
const GOLD: Array<[string, DeclClass, string | undefined, string]> = [
  ["Piotr", "m-cons", undefined, "Piotr Piotra Piotrowi Piotra Piotrem Piotrze Piotrze"],
  ["Jan", "m-cons", undefined, "Jan Jana Janowi Jana Janem Janie Janie"],
  ["Marek", "m-cons", "Mark", "Marek Marka Markowi Marka Markiem Marku Marku"],
  ["Paweł", "m-cons", "Pawł", "Paweł Pawła Pawłowi Pawła Pawłem Pawle Pawle"],
  [
    "Aleksander",
    "m-cons",
    "Aleksandr",
    "Aleksander Aleksandra Aleksandrowi Aleksandra Aleksandrem Aleksandrze Aleksandrze",
  ],
  ["Kacper", "m-cons", "Kacpr", "Kacper Kacpra Kacprowi Kacpra Kacprem Kacprze Kacprze"],
  ["Jacek", "m-cons", "Jack", "Jacek Jacka Jackowi Jacka Jackiem Jacku Jacku"],
  ["Leszek", "m-cons", "Leszk", "Leszek Leszka Leszkowi Leszka Leszkiem Leszku Leszku"],
  ["Robert", "m-cons", undefined, "Robert Roberta Robertowi Roberta Robertem Robercie Robercie"],
  ["Dawid", "m-cons", undefined, "Dawid Dawida Dawidowi Dawida Dawidem Dawidzie Dawidzie"],
  ["Michał", "m-cons", undefined, "Michał Michała Michałowi Michała Michałem Michale Michale"],
  ["Tomasz", "m-cons", undefined, "Tomasz Tomasza Tomaszowi Tomasza Tomaszem Tomaszu Tomaszu"],
  ["Henryk", "m-cons", undefined, "Henryk Henryka Henrykowi Henryka Henrykiem Henryku Henryku"],
  ["Kamil", "m-cons", undefined, "Kamil Kamila Kamilowi Kamila Kamilem Kamilu Kamilu"],
  ["Andrzej", "m-cons", undefined, "Andrzej Andrzeja Andrzejowi Andrzeja Andrzejem Andrzeju Andrzeju"],
  [
    "Stanisław",
    "m-cons",
    undefined,
    "Stanisław Stanisława Stanisławowi Stanisława Stanisławem Stanisławie Stanisławie",
  ],
  ["Feliks", "m-cons", undefined, "Feliks Feliksa Feliksowi Feliksa Feliksem Feliksie Feliksie"],
  ["Wojciech", "m-cons", undefined, "Wojciech Wojciecha Wojciechowi Wojciecha Wojciechem Wojciechu Wojciechu"],
  ["Jerzy", "m-adj", undefined, "Jerzy Jerzego Jerzemu Jerzego Jerzym Jerzym Jerzy"],
  ["Antoni", "m-adj", undefined, "Antoni Antoniego Antoniemu Antoniego Antonim Antonim Antoni"],
  ["Ignacy", "m-adj", undefined, "Ignacy Ignacego Ignacemu Ignacego Ignacym Ignacym Ignacy"],
  ["Anna", "a-noun", undefined, "Anna Anny Annie Annę Anną Annie Anno"],
  ["Agnieszka", "a-noun", undefined, "Agnieszka Agnieszki Agnieszce Agnieszkę Agnieszką Agnieszce Agnieszko"],
  ["Jadwiga", "a-noun", undefined, "Jadwiga Jadwigi Jadwidze Jadwigę Jadwigą Jadwidze Jadwigo"],
  ["Olga", "a-noun", undefined, "Olga Olgi Oldze Olgę Olgą Oldze Olgo"],
  ["Dorota", "a-noun", undefined, "Dorota Doroty Dorocie Dorotę Dorotą Dorocie Doroto"],
  ["Barbara", "a-noun", undefined, "Barbara Barbary Barbarze Barbarę Barbarą Barbarze Barbaro"],
  ["Elżbieta", "a-noun", undefined, "Elżbieta Elżbiety Elżbiecie Elżbietę Elżbietą Elżbiecie Elżbieto"],
  ["Bogumiła", "a-noun", undefined, "Bogumiła Bogumiły Bogumile Bogumiłę Bogumiłą Bogumile Bogumiło"],
  ["Zofia", "a-noun", undefined, "Zofia Zofii Zofii Zofię Zofią Zofii Zofio"],
  ["Alicja", "a-noun", undefined, "Alicja Alicji Alicji Alicję Alicją Alicji Alicjo"],
  ["Urszula", "a-noun", undefined, "Urszula Urszuli Urszuli Urszulę Urszulą Urszuli Urszulo"],
  ["Ksenia", "a-noun", undefined, "Ksenia Kseni Kseni Ksenię Ksenią Kseni Ksenio"],
  ["Zieliński", "m-adj", undefined, "Zieliński Zielińskiego Zielińskiemu Zielińskiego Zielińskim Zielińskim Zieliński"],
  ["Zielińska", "f-adj", undefined, "Zielińska Zielińskiej Zielińskiej Zielińską Zielińską Zielińskiej Zielińska"],
  ["Zawadzki", "m-adj", undefined, "Zawadzki Zawadzkiego Zawadzkiemu Zawadzkiego Zawadzkim Zawadzkim Zawadzki"],
  ["Wysocka", "f-adj", undefined, "Wysocka Wysockiej Wysockiej Wysocką Wysocką Wysockiej Wysocka"],
  ["Nowak", "m-cons", undefined, "Nowak Nowaka Nowakowi Nowaka Nowakiem Nowaku Nowaku"],
  ["Mazur", "m-cons", undefined, "Mazur Mazura Mazurowi Mazura Mazurem Mazurze Mazurze"],
  ["Lis", "m-cons", undefined, "Lis Lisa Lisowi Lisa Lisem Lisie Lisie"],
  ["Baran", "m-cons", undefined, "Baran Barana Baranowi Barana Baranem Baranie Baranie"],
  ["Wróbel", "m-cons", "Wróbl", "Wróbel Wróbla Wróblowi Wróbla Wróblem Wróblu Wróblu"],
  ["Dudek", "m-cons", "Dudk", "Dudek Dudka Dudkowi Dudka Dudkiem Dudku Dudku"],
  ["Król", "m-cons", undefined, "Król Króla Królowi Króla Królem Królu Królu"],
  ["Zając", "m-cons", undefined, "Zając Zająca Zającowi Zająca Zającem Zającu Zającu"],
  ["Kołodziej", "m-cons", undefined, "Kołodziej Kołodzieja Kołodziejowi Kołodzieja Kołodziejem Kołodzieju Kołodzieju"],
  ["Szulc", "m-cons", undefined, "Szulc Szulca Szulcowi Szulca Szulcem Szulcu Szulcu"],
  ["Banaś", "m-cons", undefined, "Banaś Banasia Banasiowi Banasia Banasiem Banasiu Banasiu"],
  ["Gołąb", "m-cons", "Gołębi", "Gołąb Gołębia Gołębiowi Gołębia Gołębiem Gołębiu Gołębiu"],
  ["Sikora", "a-noun", undefined, "Sikora Sikory Sikorze Sikorę Sikorą Sikorze Sikoro"],
  ["Duda", "a-noun", undefined, "Duda Dudy Dudzie Dudę Dudą Dudzie Dudo"],
  ["Mucha", "a-noun", undefined, "Mucha Muchy Musze Muchę Muchą Musze Mucho"],
  ["Kostka", "a-noun", undefined, "Kostka Kostki Kostce Kostkę Kostką Kostce Kostko"],
  ["Bryła", "a-noun", undefined, "Bryła Bryły Bryle Bryłę Bryłą Bryle Bryło"],
];

describe("paradigm generation (hand-written gold)", () => {
  for (const [lemma, cls, obl, forms] of GOLD) {
    it(`${lemma} (${cls})`, () => {
      const p = paradigm(lemma, cls, obl);
      expect(["nom", "gen", "dat", "acc", "ins", "loc", "voc"].map((c) => p[c as Case]).join(" ")).toBe(forms);
    });
  }
  it("adjectival gender pairs", () => {
    expect(adjFeminine("Kowalski")).toBe("Kowalska");
    expect(adjMasculine("Wysocka")).toBe("Wysocki");
    expect(adjMasculine("Wolna")).toBe("Wolny");
  });
});

describe("corpus declension tables (28 persons × 6 cases)", () => {
  for (const p of PL_PERSONS) {
    it(`${p.first[0]} ${p.last[0]}: every form analyses to the lemma in its case`, () => {
      for (let c = 0; c < 6; c++) {
        const fa = analyzeFirstName(p.first[c]).filter((a) => a.lemma === p.first[0] && a.gender === p.gender);
        expect(
          fa.some((a) => casesOf(a.cases).includes(C6[c])),
          `${p.first[c]} as ${C6[c]}`,
        ).toBe(true);
        const la = analyzeSurnameCompound(p.last[c]).filter(
          (a) => a.lemma === p.last[0] || a.key === analyzeSurnameCompound(p.last[0])[0]?.key,
        );
        expect(
          la.some((a) => casesOf(a.cases).includes(C6[c])),
          `${p.last[c]} as ${C6[c]}`,
        ).toBe(true);
      }
    });
    it(`${p.first[0]} ${p.last[0]}: full-name readings agree in case and gender`, () => {
      for (let c = 0; c < 6; c++) {
        const r = parsePersonName(`${p.first[c]} ${p.last[c]}`).readings;
        expect(r.length).toBeGreaterThan(0);
        expect(
          r.some((x) => x.first?.lemma === p.first[0] && x.gender === p.gender && casesOf(x.cases).includes(C6[c])),
        ).toBe(true);
      }
    });
  }
});

describe("analysis ↔ generation round trip for every lexicon / surrogate-pool name", () => {
  it("first-name lexicon: each generated form analyses back to (lemma, case)", () => {
    let n = 0;
    for (const entries of firstNameLexicon().values())
      for (const e of entries) {
        const p = paradigm(e.lemma, e.cls, e.oblique);
        for (const c of ["nom", "gen", "dat", "acc", "ins", "loc", "voc"] as Case[]) {
          const hit = analyzeFirstName(p[c]).some(
            (a) => a.lemma === e.lemma && a.gender === e.gender && casesOf(a.cases).includes(c),
          );
          expect(hit, `${e.lemma} ${c}=${p[c]}`).toBe(true);
          n++;
        }
      }
    expect(n).toBeGreaterThan(2500);
  });
  it("surname pools: each generated form analyses back to the lemma", () => {
    const pools: Array<[readonly string[], DeclClass]> = [
      [LX.PL_SUR_ADJ, "m-adj"],
      [LX.PL_SUR_CONS, "m-cons"],
      [LX.PL_SUR_A, "a-noun"],
    ];
    for (const [pool, cls] of pools)
      for (const raw of pool) {
        const [lemma, obl] = raw.split(":");
        const forms = [paradigm(lemma, cls, obl)];
        if (cls === "m-adj") forms.push(paradigm(adjFeminine(lemma), "f-adj"));
        for (const p of forms)
          for (const c of C6) {
            const as = analyzeSurname(p[c]);
            expect(
              as.some((a) => (a.lemma === p.nom || a.lemma === lemma) && casesOf(a.cases).includes(c)),
              `${lemma} ${c}=${p[c]}`,
            ).toBe(true);
          }
      }
  });
});

describe("person-name readings", () => {
  const ids = (t: string, before?: string) =>
    parsePersonName(t, before).readings.map(
      (r) =>
        `${r.first?.lemma ?? r.firstInitial ?? "-"}|${r.last?.key ?? r.lastInitial ?? "-"}|${r.gender}|${casesOf(r.cases).join(",")}`,
    );
  it("separates genders: Jana Kowalskiego ≠ Jana Kowalska", () => {
    expect(ids("Jana Kowalskiego")).toEqual(["Jan|kowalski|m|gen,acc"]);
    expect(ids("Jana Kowalska")).toEqual(["Jana|kowalski|f|nom"]);
    expect(ids("Annie Kowalskiej")).toEqual(["Anna|kowalski|f|dat,loc"]);
  });
  it("case agreement disambiguates (Jerzym Lisem = ins, Jerzym Lisie = loc)", () => {
    expect(ids("Jerzym Lisem")).toEqual(["Jerzy|lis|m|ins"]);
    expect(ids("Jerzym Lisie").every((x) => x.endsWith("|loc"))).toBe(true);
  });
  it("uppercase, reversed order, initials, honorifics", () => {
    expect(ids("JANA KOWALSKIEGO")).toEqual(["Jan|kowalski|m|gen,acc"]);
    expect(ids("Kowalski Jan")).toEqual(["Jan|kowalski|m|nom"]);
    expect(ids("J. Kowalskiemu")).toEqual(["j|kowalski|m|dat"]);
    expect(ids("Jan K.")).toEqual(["Jan|k|m|nom"]);
    expect(ids("Nowak", "pozew złożyła Pani ")).toEqual(["-|nowak|f|nom,gen,dat,loc,voc"]);
    expect(ids("Nowak", "zeznał Pan ")).toEqual(["-|nowak|m|nom"]);
  });
  it("female consonant surnames are indeclinable", () => {
    expect(ids("Katarzynie Nowak")).toEqual(["Katarzyna|nowak|f|dat,loc"]);
  });
  it("double-barrelled and alternating surnames", () => {
    expect(ids("Andrzejowi Kamińskiemu-Krukowi")).toEqual(["Andrzej|kaminski-kruk|m|dat"]);
    expect(ids("Magdalenę Wiśniewską-Sobczak")[0]).toBe("Magdalena|wisniewski-sobczak|f|acc");
    expect(ids("Stanisławowi Gołębiowi").some((x) => x.startsWith("Stanisław|golab|m|dat"))).toBe(true);
  });
  it("middle names never break agreement (Jan Maria Rokita)", () => {
    expect(ids("Jan Maria Rokita")).toEqual(["Jan|rokita|m|nom"]);
  });
});
