import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EntityResolver, type ResolverInput } from "../../src/core/resolve/cluster.ts";
import {
  addressParts,
  canonicalEmail,
  canonicalIban,
  canonicalIdentifier,
  canonicalKey,
  canonicalPhone,
  canonicalUrl,
  matchKey,
  orgKey,
  orgParts,
  orgStemKey,
  placeKey,
} from "../../src/core/resolve/normalize.ts";
import {
  dateKey,
  formatAmount,
  formatDate,
  parseAmount,
  parseDate,
  plAmountWords,
  shiftDate,
} from "../../src/core/resolve/values.ts";
import type { PiiLabel } from "../../src/core/types.ts";

describe("normalize", () => {
  it("matchKey folds case, diacritics, quotes, spaces", () => {
    expect(matchKey("„ŁÓDŹ”  Kaliska ")).toBe("lodz kaliska");
    expect(matchKey("Kowalski,")).toBe("kowalski");
  });
  it("organization legal forms, quotes and case", () => {
    const same = [
      "ALFA LOGISTICS SP. Z O.O.",
      "Alfa Logistics",
      "„Alfa Logistics” Sp. z o.o.",
      "Alfa Logistics spółka z ograniczoną odpowiedzialnością",
      "spółka Alfa Logistics",
      "Alfa Logistics sp.z o.o.",
    ];
    for (const s of same) expect(orgKey(s), s).toBe("alfa logistics");
    expect(orgParts("Mazbud Inwestycje sp. z o.o. sp.k.")).toEqual({
      core: "mazbud inwestycje",
      legalForm: "sp. z o.o. sp.k.",
    });
    for (const [s, k] of [
      ["Nordwind Handels GmbH", "nordwind handels"],
      ["Brightline Software Ltd", "brightline software"],
      ["Harbor & Finch Consulting LLP", "harbor & finch consulting"],
      ["Termex S.A.", "termex"],
      ["Acme Inc.", "acme"],
      ["Lumen S.A.S.", "lumen"],
      ["Baltic AB", "baltic"],
      ["Drukarnia Orion s.c.", "drukarnia orion"],
      ["Hydro-Instal Wójcik i Wspólnicy Sp.j.", "hydro-instal wojcik i wspolnicy"],
    ])
      expect(orgKey(s)).toBe(k);
    expect(orgStemKey("Termeksu")).toBe(orgStemKey("Termex S.A."));
  });
  it("identifiers", () => {
    expect(canonicalIdentifier("677-372-29-16")).toBe("6773722916");
    expect(canonicalIdentifier("PL 677 372 29 16")).toBe("6773722916");
    expect(canonicalIdentifier("NIP: 677-372-29-16")).toBe("6773722916");
    expect(canonicalIdentifier("72080718838")).toBe("72080718838");
    expect(canonicalIban("27 1059 4551 4242 9720 1367 5018")).toBe("PL27105945514242972013675018");
    expect(canonicalIdentifier("PL27 1059 4551 4242 9720 1367 5018")).toBe("PL27105945514242972013675018");
    expect(canonicalIdentifier("gb18 nwbk 3534 3846 8061 30")).toBe("GB18NWBK35343846806130");
    expect(canonicalIdentifier("WPI 52718")).toBe("WPI52718");
    expect(canonicalIdentifier("FV/2023/05/012")).toBe("FV/2023/05/012");
    expect(canonicalIdentifier("17/2023")).not.toBe(canonicalIdentifier("1720/23"));
  });
  it("phones, e-mails, URLs", () => {
    for (const p of ["+48 504 394 573", "504-394-573", "0048 504394573", "(+48) 504 394 573", "504 394 573"])
      expect(canonicalPhone(p), p).toBe("504394573");
    expect(canonicalPhone("(58) 466-58-93")).toBe("584665893");
    expect(canonicalPhone("+44 20 4109 0953")).toBe("442041090953");
    expect(canonicalEmail("mailto:Jan.Kowalski@Firma.PL")).toBe("jan.kowalski@firma.pl");
    expect(canonicalUrl("https://www.alfalogistics.pl/")).toBe(canonicalUrl("www.alfalogistics.pl"));
  });
  it("addresses: abbreviations, inflection, layout", () => {
    const k = (s: string) => canonicalKey("POSTAL_ADDRESS", s);
    expect(k("ul. Leśnej 72 w Gdańsku")).toBe(k("ul. Leśna 72, 80-731 Gdańsk"));
    expect(k("ulica Leśna 72, 80-731 Gdańsk")).toBe(k("ul. Leśna 72, 80-731 Gdańsk"));
    expect(k("ul. Hoża 86/42\n04-726 Warszawa")).toBe(k("ul. Hoża 86 m. 42, 04-726 Warszawa"));
    expect(k("al. Jerozolimskie 12, 00-001 Warszawa")).toBe(k("aleja Jerozolimskie 12, 00-001 Warszawa"));
    expect(addressParts("ul. 3 Maja 16/50, 03-218 Warszawa")).toMatchObject({
      street: "3 maj",
      number: "16/50",
      postal: "03-218",
      city: "warszaw",
    });
    expect(addressParts("41 Gresham Street, London EC2V 7HN")).toMatchObject({
      number: "41",
      postal: "EC2V7HN",
      city: "london",
    });
    expect(addressParts("Am Speicher 14, 20457 Hamburg")).toMatchObject({
      number: "14",
      postal: "20457",
      city: "hamburg",
    });
    expect(placeKey("Katowicach")).toBe(placeKey("Katowice"));
    expect(placeKey("Zielonej Górze")).toBe(placeKey("Zielona Góra"));
    expect(placeKey("w Gdańsku")).toBe(placeKey("Gdańsk"));
  });
});

describe("values", () => {
  it("dates: canonical keys across formats", () => {
    for (const [a, b] of [
      ["31 maja 2023 r.", "31.05.2023"],
      ["2 May 1958", "02.05.1958"],
      ["22. Mai 2025", "2025-05-22"],
      ["March 11, 2025", "11.03.2025 r."],
    ]) {
      expect(dateKey(parseDate(a)!)).toBe(dateKey(parseDate(b)!));
    }
    expect(dateKey(parseDate("lipcu 2023 r.")!)).toBe("2023-07");
    expect(dateKey(parseDate("10 lipca 2023 09:14")!)).toBe("2023-07-10T09:14");
    expect(parseDate("31.02.2023")).toBeNull();
    expect(parseDate("art. 471 k.c.")).toBeNull();
  });
  it("dates: shift keeps format, month case and intervals", () => {
    const d = parseDate("31 maja 2023 r.")!;
    expect(formatDate(shiftDate(d, 35))).toBe("05 lipca 2023 r.");
    expect(formatDate(shiftDate(parseDate("lipcu 2023 r.")!, 62))).toBe("wrześniu 2023 r.");
    expect(formatDate(shiftDate(parseDate("14.01.2025")!, -14))).toBe("31.12.2024");
    const a = parseDate("01.03.2024")!,
      b = parseDate("15.04.2024")!;
    const days = (x: ReturnType<typeof parseDate>) => Date.UTC(x!.y, x!.m - 1, x!.d!) / 864e5;
    expect(days(shiftDate(b, 91)) - days(shiftDate(a, 91))).toBe(days(b) - days(a));
  });
  it("amounts: numeric formats and Polish words", () => {
    expect(parseAmount("16 205,25 zł")).toMatchObject({ value: 16205.25, currency: "PLN" });
    expect(parseAmount("1,500.00 GBP")!.value).toBe(1500);
    expect(parseAmount("€ 12.400")!.value).toBe(12400);
    expect(parseAmount("1.234,56 €")!.value).toBe(1234.56);
    expect(parseAmount("szesnaście tysięcy dwieście pięć złotych 25/100")!.value).toBe(16205.25);
    expect(plAmountWords(16205.25)).toBe("szesnaście tysięcy dwieście pięć złotych 25/100");
    expect(plAmountWords(2)).toBe("dwa złote 00/100");
    const a = parseAmount("12 400,00 EUR")!;
    expect(formatAmount(1234.5, a)).toBe("1 234,50 EUR");
  });
});

// ------------------------------------------------------------------------------------------------------------------

const P = (docId: string, text: string, before = "", label: PiiLabel = "PERSON_NAME"): ResolverInput => ({
  docId,
  text,
  label,
  before,
});

describe("EntityResolver — persons", () => {
  it("links inflected, uppercase, reversed, initial and partial forms of one person", () => {
    const r = new EntityResolver();
    const forms = [
      "Jan Kowalski",
      "Jana Kowalskiego",
      "Janowi Kowalskiemu",
      "Janem Kowalskim",
      "J. Kowalski",
      "Jan K.",
      "JAN KOWALSKI",
      "Kowalski Jan",
      "KOWALSKI Jan",
      "Kowalskiego",
      "Janie",
      "Pana Kowalskiego",
    ];
    const links = r.addMentions(forms.map((f) => P("d1", f)));
    expect(new Set(links.map((l) => l.entityId)).size).toBe(1);
    const e = r.entities()[0];
    expect(e.canonical).toBe("Jan Kowalski");
    expect(e.person).toMatchObject({ first: "Jan", last: "Kowalski", gender: "m" });
    expect(links.every((l) => l.confidence > 0.5 && l.reason)).toBe(true);
  });
  it("never merges different gender or different first name with the same surname", () => {
    const r = new EntityResolver();
    const l = r.addMentions([
      P("d", "Jan Kowalski"),
      P("d", "Anna Kowalska"),
      P("d", "Adam Kowalski"),
      P("d", "Annie Kowalskiej"),
      P("d", "Adamowi Kowalskiemu"),
      P("d", "Jana Kowalska"),
    ]);
    expect(l[0].entityId).not.toBe(l[1].entityId);
    expect(l[0].entityId).not.toBe(l[2].entityId);
    expect(l[3].entityId).toBe(l[1].entityId);
    expect(l[4].entityId).toBe(l[2].entityId);
    expect(l[5].entityId).not.toBe(l[0].entityId); // "Jana Kowalska" is a woman named Jana
  });
  it("surname-only: unique compatible entity in the document first, then project; gender from honorifics", () => {
    const r = new EntityResolver();
    r.addMentions([P("a", "Piotr Nowak"), P("a", "Katarzyna Nowak")]);
    const [pani, pan, bare] = r.addMentions([
      P("a", "Nowak", "zeznała Pani "),
      P("a", "Nowak", "zeznał Pan "),
      P("b", "Nowaka"),
    ]);
    expect(r.getEntity(pani.entityId)!.canonical).toBe("Katarzyna Nowak");
    expect(r.getEntity(pan.entityId)!.canonical).toBe("Piotr Nowak");
    expect(r.getEntity(bare.entityId)!.canonical).toBe("Piotr Nowak"); // genitive "Nowaka" is male → unique in project
    expect(bare.reason).toBe("person-surname-project");
  });
  it("ambiguous partial mention: 'separate' policy → shared placeholder flagged needsReview", () => {
    const r = new EntityResolver({ ambiguity: "separate" });
    const l = r.addMentions([
      P("a", "Jakub Głowacki"),
      P("a", "Mariusz Głowacki"),
      P("a", "Głowacki"),
      P("a", "Głowacki"),
    ]);
    expect(l[2].reason).toBe("ambiguous");
    expect(l[2].candidates?.length).toBe(2);
    expect(l[3].entityId).toBe(l[2].entityId);
    expect(r.getEntity(l[2].entityId)!.needsReview).toBe(true);
  });
  it("ambiguous partial mention: 'nearest' policy → closest preceding antecedent, flagged", () => {
    const r = new EntityResolver({ ambiguity: "nearest" });
    const l = r.addMentions([
      { ...P("a", "Jakub Głowacki"), start: 0 },
      { ...P("a", "Mariusz Głowacki"), start: 100 },
      { ...P("a", "Głowacki"), start: 150 },
      { ...P("a", "Jakub Głowacki"), start: 200 },
      { ...P("a", "Głowackiego"), start: 260 },
    ]);
    expect(l[2].entityId).toBe(l[1].entityId);
    expect(l[4].entityId).toBe(l[0].entityId);
    expect(l[2].reason).toBe("ambiguous");
  });
  it("upgrades a surname-only entity when the full name appears later", () => {
    const r = new EntityResolver();
    const [a] = r.addMentions([P("d1", "Zarębie")]);
    const [b] = r.addMentions([P("d2", "Grzegorz Zaręba")]);
    expect(b.entityId).toBe(a.entityId);
    expect(b.reason).toBe("person-upgrade");
    expect(r.getEntity(a.entityId)!.canonical).toBe("Grzegorz Zaręba");
  });
});

describe("EntityResolver — other labels", () => {
  it("IDs across formats and ID labels, orgs, addresses, amounts", () => {
    const r = new EntityResolver();
    const l = r.addMentions([
      { docId: "a", label: "ORGANIZATION_IDENTIFIER", text: "677-372-29-16" },
      { docId: "b", label: "ORGANIZATION_IDENTIFIER", text: "PL6773722916" },
      { docId: "b", label: "DOCUMENT_IDENTIFIER", text: "6773722916" },
      { docId: "a", label: "BANK_ACCOUNT_IDENTIFIER", text: "27 1059 4551 4242 9720 1367 5018" },
      { docId: "b", label: "BANK_ACCOUNT_IDENTIFIER", text: "PL27 1059 4551 4242 9720 1367 5018" },
      { docId: "a", label: "ORGANIZATION_NAME", text: "Termex S.A." },
      { docId: "b", label: "ORGANIZATION_NAME", text: "TERMEX" },
      { docId: "b", label: "ORGANIZATION_NAME", text: "Termeksu" },
      { docId: "a", label: "POSTAL_ADDRESS", text: "ul. Leśna 72, 80-731 Gdańsk" },
      { docId: "b", label: "POSTAL_ADDRESS", text: "ul. Leśnej 72 w Gdańsku" },
      { docId: "b", label: "POSTAL_ADDRESS", text: "ul. Leśna 72, 90-001 Łódź" },
      { docId: "a", label: "FINANCIAL_AMOUNT", text: "95,00 zł" },
      { docId: "b", label: "FINANCIAL_AMOUNT", text: "95,00 zł" },
      { docId: "a", label: "PHONE_NUMBER", text: "+48 504 394 573" },
      { docId: "b", label: "PHONE_NUMBER", text: "504-394-573" },
    ]);
    const e = l.map((x) => x.entityId);
    expect(e[1]).toBe(e[0]);
    expect(e[2]).toBe(e[0]);
    expect(e[4]).toBe(e[3]);
    expect(e[6]).toBe(e[5]);
    expect(e[7]).toBe(e[5]);
    expect(l[7].reason).toBe("org-inflection");
    expect(e[9]).toBe(e[8]);
    expect(e[10]).not.toBe(e[8]);
    expect(e[12]).toBe(e[11]);
    expect(e[14]).toBe(e[13]);
  });
  it("a bare amount takes the currency of its document", () => {
    const r = new EntityResolver();
    r.addMentions([{ docId: "uk", label: "FINANCIAL_AMOUNT", text: "£0.00" }]);
    const [pl] = r
      .addMentions([
        { docId: "pl", label: "FINANCIAL_AMOUNT", text: "10,00 zł" },
        { docId: "pl", label: "FINANCIAL_AMOUNT", text: "0,00" },
      ])
      .slice(1);
    expect(r.getEntity(pl.entityId)!.variants).toEqual(["0,00"]);
  });
});

describe("EntityResolver — ids, user actions, persistence", () => {
  it("ids are stable: adding documents never renumbers, per-label index is stable", () => {
    const r = new EntityResolver();
    const a = r.addMentions([
      P("d1", "Jan Kowalski"),
      { docId: "d1", label: "EMAIL_ADDRESS", text: "a@b.pl" },
      P("d1", "Anna Nowak"),
    ]);
    const before = r.entities().map((e) => [e.id, e.index, e.label]);
    r.addMentions([P("d2", "Piotr Zieliński"), P("d2", "Jana Kowalskiego")]);
    const after = new Map(r.entities().map((e) => [e.id, [e.id, e.index, e.label]]));
    for (const b of before) expect(after.get(b[0] as string)).toEqual(b);
    expect(r.getEntity(a[2].entityId)!.index).toBe(2);
  });
  it("merge, split, assign", () => {
    const r = new EntityResolver();
    const l = r.addMentions([P("d", "Jan Kowalski"), P("d", "Janusz Kowalski"), P("d", "Jana Kowalskiego")]);
    r.merge(l[0].entityId, [l[1].entityId]);
    expect(r.entityOf(l[1].mentionId)).toBe(l[0].entityId);
    expect(r.getEntity(l[1].entityId)!.id).toBe(l[0].entityId); // alias resolves
    const n = r.split(l[0].entityId, [l[1].mentionId]);
    expect(r.entityOf(l[1].mentionId)).toBe(n);
    expect(r.getEntity(n)!.canonical).toBe("Janusz Kowalski");
    r.assign(l[2].mentionId, n);
    expect(r.getEntity(n)!.mentionIds).toContain(l[2].mentionId);
    expect(r.link(l[2].mentionId)!.reason).toBe("manual");
  });
  it("exportState / fromState round trip continues identically", () => {
    const r = new EntityResolver();
    r.addMentions([
      P("d1", "Jan Kowalski"),
      { docId: "d1", label: "ORGANIZATION_NAME", text: "Alfa Logistics sp. z o.o." },
    ]);
    const copy = EntityResolver.fromState(JSON.parse(JSON.stringify(r.exportState())));
    const more = [
      P("d2", "Janowi Kowalskiemu"),
      { docId: "d2", label: "ORGANIZATION_NAME" as PiiLabel, text: "ALFA LOGISTICS" },
      P("d2", "Ewa Lis"),
    ];
    expect(copy.addMentions(more)).toEqual(r.addMentions(more));
    expect(copy.entities()).toEqual(r.entities());
  });
  it("searchVariants proposes inflected forms for 'find more'", () => {
    const r = new EntityResolver();
    const [l] = r.addMentions([P("d", "Anna Kowalska")]);
    const v = r.searchVariants(l.entityId);
    for (const x of ["Annie Kowalskiej", "Anną Kowalską", "Kowalskiej", "A. Kowalskiej"]) expect(v).toContain(x);
  });
  it("50k mentions resolve quickly (generous bound; see bench/resolve for timings)", () => {
    const firsts = ["Jan", "Anna", "Piotr", "Katarzyna", "Tomasz", "Ewa", "Marek", "Zofia"];
    const lasts = ["Kowalski", "Nowak", "Wójcik", "Zaręba", "Lis", "Mazur", "Sikora", "Dudek"];
    const inputs: ResolverInput[] = [];
    for (let i = 0; i < 50_000; i++) {
      const doc = `d${i % 50}`;
      const k = i % 10;
      if (k < 4) inputs.push(P(doc, `${firsts[i % 8]} ${lasts[(i >> 3) % 8]}`));
      else if (k < 7)
        inputs.push({ docId: doc, label: "ORGANIZATION_IDENTIFIER", text: String(1000000000 + (i % 3000)) });
      else inputs.push({ docId: doc, label: "DATE_TIME", text: `${1 + (i % 28)}.0${1 + (i % 9)}.2023` });
    }
    const t0 = performance.now();
    const r = new EntityResolver();
    r.addMentions(inputs);
    expect(performance.now() - t0).toBeLessThan(10_000);
    expect(r.mentionCount).toBe(50_000);
  });
});

// ------------------------------------------------------------------------------------------------------------------
// Corpus ground truth (skipped when the generated corpus is absent)

const OUT = resolve(import.meta.dirname, "../corpus/out");
const haveCorpus = existsSync(resolve(OUT, "manifest.json"));

describe.skipIf(!haveCorpus)("corpus: case-kowalski collection (GT mentions = perfect detection)", () => {
  it("person and organization clusters match the ground truth exactly", () => {
    const man = JSON.parse(readFileSync(resolve(OUT, "manifest.json"), "utf8"));
    const r = new EntityResolver();
    const pairs: Array<[string, string]> = [];
    for (const d of man.documents.filter((x: { collection: string }) => x.collection === "case-kowalski")) {
      const gt = JSON.parse(readFileSync(resolve(OUT, d.gt), "utf8"));
      const ms = gt.mentions as Array<{ entityId: string; label: PiiLabel; text: string; start: number }>;
      const links = r.addMentions(
        ms.map((m) => ({
          docId: d.id,
          label: m.label,
          text: m.text,
          start: m.start,
          before: gt.plainText.slice(Math.max(0, m.start - 30), m.start),
        })),
      );
      links.forEach((l, i) => {
        if (ms[i].label === "PERSON_NAME" || ms[i].label === "ORGANIZATION_NAME")
          pairs.push([ms[i].entityId, l.entityId]);
      });
    }
    const g2p = new Map<string, Set<string>>(),
      p2g = new Map<string, Set<string>>();
    for (const [g, p] of pairs) {
      (g2p.get(g) ?? g2p.set(g, new Set()).get(g)!).add(p);
      (p2g.get(p) ?? p2g.set(p, new Set()).get(p)!).add(g);
    }
    expect([...g2p.values()].every((s) => s.size === 1)).toBe(true);
    expect([...p2g.values()].every((s) => s.size === 1)).toBe(true);
  });
});
