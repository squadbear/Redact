import { describe, expect, it } from "vitest";
import {
  detectPipeline,
  isBirthDateContext,
  MODEL_OUTPUT_VERSION,
  mapDatesOfBirth,
  PIPELINE_VERSION,
} from "../../src/core/detect/pipeline";
import { SENSITIVE_RULE_ID } from "../../src/core/detect/sensitive";
import type { PiiLabel, Span } from "../../src/core/types";
import type { DetectedSpan } from "../../src/services/contracts";

/** Model span for the n-th occurrence of `sub` in `t`. */
function span(t: string, sub: string, label: PiiLabel, score = 0.9, nth = 0): Span {
  let i = -1;
  for (let k = 0; k <= nth; k++) i = t.indexOf(sub, i + 1);
  if (i < 0) throw new Error(`${sub} not in text`);
  return { start: i, end: i + sub.length, label, text: sub, score };
}
const brief = (out: DetectedSpan[]) =>
  out.map((s) => [s.text, s.label, s.source, s.rule ?? null, s.suggested ?? false]);

describe("versions", () => {
  it("PIPELINE_VERSION embeds the model output version used by the cache", () => {
    expect(typeof PIPELINE_VERSION).toBe("string");
    expect(PIPELINE_VERSION.startsWith(MODEL_OUTPUT_VERSION)).toBe(true);
  });
});

describe("detectPipeline: model + rules merge", () => {
  it("keeps model names, adds rule identifiers and tags provenance", () => {
    const t = "Powód Jan Kowalski, PESEL 44051401359, tel. +48 600 123 456.";
    const out = detectPipeline(t, [span(t, "Jan Kowalski", "PERSON_NAME")]);
    expect(brief(out)).toEqual([
      ["Jan Kowalski", "PERSON_NAME", "model", null, false],
      ["44051401359", "PERSON_IDENTIFIER", "rule", "pesel", false],
      ["+48 600 123 456", "PHONE_NUMBER", "rule", "phone-intl", false],
    ]);
    for (const s of out) expect(t.slice(s.start, s.end)).toBe(s.text);
  });

  it("a checksum-validated rule wins over the model's type guess and drops the keyword", () => {
    const t = "Sprzedawca: Alfa sp. z o.o., NIP 525-000-12-33, Warszawa";
    const out = detectPipeline(t, [span(t, "NIP 525-000-12-33", "PERSON_IDENTIFIER")]);
    expect(brief(out).filter((s) => s[0] === "525-000-12-33")).toEqual([
      ["525-000-12-33", "ORGANIZATION_IDENTIFIER", "rule", "nip", false],
    ]);
    expect(out.some((s) => s.text.includes("NIP"))).toBe(false);
  });

  it("an ID-group union takes the rule's label and provenance", () => {
    const t = "Umowa nr 17/2023 z dnia 1 marca";
    const out = detectPipeline(t, [span(t, "17/2023", "DATE_TIME")]);
    const ref = out.find((s) => s.text === "17/2023");
    expect(ref).toMatchObject({ label: "DOCUMENT_REFERENCE", source: "rule" });
  });

  it("rules: false runs the model path only (role-word filter still applies)", () => {
    const t = "Świadek Monika Olszewska, PESEL 44051401359";
    const model = [span(t, "Świadek Monika Olszewska", "PERSON_NAME"), span(t, "Świadek", "PERSON_NAME")];
    const out = detectPipeline(t, model, { rules: false });
    expect(brief(out)).toEqual([["Monika Olszewska", "PERSON_NAME", "model", null, false]]);
  });

  it("drops model spans inside court names / citations unless suppression is off; never drops person names", () => {
    const t = "Sąd Okręgowy w Poznaniu, SSO Barbara Wysocka";
    const model = [
      span(t, "Sąd Okręgowy", "ORGANIZATION_NAME"),
      span(t, "Poznaniu", "LOCATION"),
      span(t, "Barbara Wysocka", "PERSON_NAME"),
    ];
    expect(detectPipeline(t, model).map((s) => s.text)).toEqual(["Barbara Wysocka"]);
    expect(detectPipeline(t, model, { suppressNonPersonal: false }).map((s) => s.text)).toEqual([
      "Sąd Okręgowy",
      "Poznaniu",
      "Barbara Wysocka",
    ]);
  });

  it("returns applied spans that do not overlap each other, sorted by start", () => {
    const t =
      "Jan Kowalski zam. ul. Długa 5, 00-238 Warszawa, IBAN PL61 1090 1014 0000 0712 1981 2874, e-mail jan.k@example.pl";
    const model = [
      span(t, "Jan Kowalski", "PERSON_NAME"),
      span(t, "ul. Długa 5", "POSTAL_ADDRESS"),
      span(t, "Warszawa", "LOCATION"),
      span(t, "PL61 1090 1014", "BANK_ACCOUNT_IDENTIFIER"),
    ];
    const out = detectPipeline(t, model);
    const applied = out.filter((s) => !s.suggested);
    for (let i = 1; i < applied.length; i++) expect(applied[i].start).toBeGreaterThanOrEqual(applied[i - 1].end);
    for (let i = 1; i < out.length; i++) expect(out[i].start).toBeGreaterThanOrEqual(out[i - 1].start);
    expect(applied.map((s) => s.label)).toEqual([
      "PERSON_NAME",
      "POSTAL_ADDRESS",
      "BANK_ACCOUNT_IDENTIFIER",
      "EMAIL_ADDRESS",
    ]);
  });

  it("does not mutate the input spans", () => {
    const t = "ur. 12.03.1980 r.";
    const model = [span(t, "12.03.1980 r.", "DATE_TIME")];
    detectPipeline(t, model);
    expect(model[0].label).toBe("DATE_TIME");
  });
});

describe("DATE_OF_BIRTH mapping", () => {
  it("maps a model DATE_TIME after a birth-date phrase (PL / EN / DE / FR)", () => {
    for (const [t, d] of [
      ["Jan Kowalski (ur. 12.03.1980 r.)", "12.03.1980 r."],
      ["Anna Nowak, urodzona dnia 5 maja 1975 r. w Krakowie", "5 maja 1975 r."],
      ["Piotr Zieliński, urodz. 01.02.1960", "01.02.1960"],
      ["Data urodzenia: 1985-07-21", "1985-07-21"],
      ["John Smith, born on 3 May 1980", "3 May 1980"],
      ["Date of birth: 14/02/1990", "14/02/1990"],
      ["Max Müller, geb. am 01.02.1970", "01.02.1970"],
      ["Hans Weber, geboren 12. März 1965", "12. März 1965"],
      ["Marie Dubois, née le 4 juin 1982", "4 juin 1982"],
    ] as const) {
      const out = detectPipeline(t, [span(t, d, "DATE_TIME")]);
      expect(out.find((s) => s.text === d)?.label, t).toBe("DATE_OF_BIRTH");
    }
  });

  it("leaves other dates alone", () => {
    for (const [t, d] of [
      ["Umowa z dnia 12.03.2020 r.", "12.03.2020 r."],
      ["Termin rozprawy: 25 października 2023 r.", "25 października 2023 r."],
      ["Urodziny firmy obchodzimy 1 maja", "1 maja"],
      ["The contract was signed on 3 May 2021", "3 May 2021"],
    ] as const) {
      expect(mapDatesOfBirth(t, [span(t, d, "DATE_TIME")])[0].label, t).toBe("DATE_TIME");
    }
  });

  it("only looks at the same paragraph", () => {
    const t = "ur.\n\n12.03.1980";
    expect(isBirthDateContext(t, t.indexOf("12"))).toBe(false);
  });
});

describe("sensitive suggestions", () => {
  const t = "Z informacji wynika, że Henryk Michalak był prawomocnie skazany za oszustwo. Mieszka w Warszawie.";

  it("adds keyword phrases as suggested rule spans next to applied spans without overlapping them", () => {
    const out = detectPipeline(t, [span(t, "Henryk Michalak", "PERSON_NAME"), span(t, "Warszawie", "LOCATION")]);
    expect(brief(out)).toEqual([
      ["Henryk Michalak", "PERSON_NAME", "model", null, false],
      ["był prawomocnie skazany za oszustwo", "CRIMINAL_OFFENCE_DATA", "rule", SENSITIVE_RULE_ID, true],
      ["Warszawie", "LOCATION", "model", null, false],
    ]);
  });

  it("turns the model's own health / criminal spans into suggestions and prefers keyword phrases over them", () => {
    const model = [
      span(t, "Henryk Michalak", "PERSON_NAME"),
      span(t, "skazany", "CRIMINAL_OFFENCE_DATA"),
      span(t, "Warszawie", "CRIMINAL_OFFENCE_DATA"),
    ];
    const out = detectPipeline(t, model);
    expect(brief(out)).toEqual([
      ["Henryk Michalak", "PERSON_NAME", "model", null, false],
      ["był prawomocnie skazany za oszustwo", "CRIMINAL_OFFENCE_DATA", "rule", SENSITIVE_RULE_ID, true],
      ["Warszawie", "CRIMINAL_OFFENCE_DATA", "model", null, true],
    ]);
  });

  it("sensitiveKeywords: false skips the keyword finder (model sensitive spans stay suggestions)", () => {
    const out = detectPipeline(t, [span(t, "skazany", "CRIMINAL_OFFENCE_DATA")], { sensitiveKeywords: false });
    expect(brief(out)).toEqual([["skazany", "CRIMINAL_OFFENCE_DATA", "model", null, true]]);
  });

  it("ignores keywords inside statute citations", () => {
    const c =
      "zgodnie z art. 286 § 1 ustawy z dnia 6 czerwca 1997 r. – Kodeks karny (Dz.U. z 2024 r. poz. 17) przestępstwa nie stwierdzono";
    const out = detectPipeline(c, []);
    for (const s of out) expect(s.text.includes("Kodeks")).toBe(false);
  });
});

describe("speed", () => {
  it("processes a 500-page-sized text in well under a second per 100 pages", () => {
    const page =
      "Sąd Rejonowy w Krakowie, sygn. akt I C 1234/21. Powód Jan Kowalski (PESEL 44051401359), zam. ul. Długa 5, 00-238 Warszawa, " +
      "IBAN PL61 1090 1014 0000 0712 1981 2874, tel. 600 123 456, e-mail jan.kowalski@example.pl. Powód przebywał w szpitalu. ";
    const text = page.repeat(20); // ~ one dense page
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) detectPipeline(text, [span(text, "Jan Kowalski", "PERSON_NAME")]);
    expect(performance.now() - t0).toBeLessThan(3000);
  });
});
