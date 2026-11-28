import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findNonPersonalRanges } from "../../src/core/detect/rules";
import { findSensitivePhrases, SENSITIVE_RULE_ID } from "../../src/core/detect/sensitive";

const texts = (t: string) => findSensitivePhrases(t).map((s) => s.text);
const labels = (t: string) => findSensitivePhrases(t).map((s) => [s.text, s.label]);

describe("findSensitivePhrases: health", () => {
  it("finds Polish health phrases in inflected forms and extends them to the clause", () => {
    expect(texts("Z zaświadczenia wynika, że przebywa w szpitalu z powodu zapalenia płuc. Termin odroczono.")).toEqual([
      "przebywa w szpitalu z powodu zapalenia płuc",
    ]);
    expect(texts("Powód wskazał, że w okresie wypowiedzenia leczył się z powodu depresji, co pominięto.")).toEqual([
      "w okresie wypowiedzenia leczył się z powodu depresji",
    ]);
    expect(
      texts("Oświadczam, że najemca choruje na padaczkę i przyjmuje leki przeciwpadaczkowe, w związku z czym"),
    ).toEqual(["najemca choruje na padaczkę i przyjmuje leki przeciwpadaczkowe"]);
    expect(texts("wynika, że jest w trakcie leczenia onkologicznego.")).toEqual([
      "jest w trakcie leczenia onkologicznego",
    ]);
    expect(texts("Pracownik doznał złamania kości przedramienia.")).toEqual([
      "Pracownik doznał złamania kości przedramienia",
    ]);
  });

  it("covers the listed keywords (zawał, choroba, niepełnosprawność, ciąża, uzależnienie, terapia, hospitalizacja, diagnoza)", () => {
    for (const t of [
      "przebyty zawał serca",
      "z powodu choroby",
      "orzeczenie o niepełnosprawności",
      "jest w ciąży",
      "była w ciąży",
      "uzależnienie od alkoholu",
      "uczęszcza na terapię",
      "wymagała hospitalizacji",
      "postawiono diagnozę",
      "przebywał na zwolnieniu lekarskim",
    ])
      expect(
        findSensitivePhrases(t).map((s) => s.label),
        t,
      ).toEqual(["HEALTH_DATA"]);
  });

  it("finds English and German health phrases", () => {
    expect(labels("The employee was admitted to hospital after a heart attack.")).toEqual([
      ["The employee was admitted to hospital after a heart attack", "HEALTH_DATA"],
    ]);
    expect(labels("Der Kläger war wegen einer Krankheit arbeitsunfähig.")).toEqual([
      ["Der Kläger war wegen einer Krankheit arbeitsunfähig", "HEALTH_DATA"],
    ]);
  });

  it("does not fire on legal and contract false friends", () => {
    for (const t of [
      "Wypłata wynagrodzenia jest uzależniona od spełnienia warunku.",
      "Złamanie postanowień umowy uprawnia do kary umownej.",
      "Na pozwanym ciąży obowiązek zapłaty.",
      "Diagnoza stanu technicznego budynku wykazała usterki.",
      "Die Haftung des Verkäufers ist ausgeschlossen.",
      "Pełnomocnik działał w granicach umocowania, nie dopuścił się wykroczenia poza zakres pełnomocnictwa.",
      "Dostawa do Mazowieckiego Szpitala Specjalistycznego w Radomiu nastąpi w piątek.",
    ])
      expect(findSensitivePhrases(t), t).toEqual([]);
  });
});

describe("findSensitivePhrases: criminal records", () => {
  it("finds conviction / record phrases (PL inflection, EN, DE)", () => {
    expect(
      texts(
        "Z informacji z rejestru wynika, że Henryk Michalak był prawomocnie skazany za przestępstwo przeciwko wiarygodności dokumentów, co Sąd uwzględnił.",
      ),
    ).toEqual(["Henryk Michalak był prawomocnie skazany za przestępstwo przeciwko wiarygodności dokumentów"]);
    expect(texts("Świadek był uprzednio karany za przywłaszczenie mienia powierzonego.")).toEqual([
      "Świadek był uprzednio karany za przywłaszczenie mienia powierzonego",
    ]);
    for (const t of [
      "oskarżona była niekarana",
      "skazanej wyrokiem",
      "wyrok skazujący",
      "wpis w Krajowym Rejestrze Karnym",
      "He was convicted of theft",
      "has a criminal record",
      "Er ist vorbestraft",
      "wegen Betrugs verurteilt",
    ]) {
      expect(
        findSensitivePhrases(t).map((s) => s.label),
        t,
      ).toEqual(["CRIMINAL_OFFENCE_DATA"]);
    }
  });

  it("trims the clause so it does not overlap already detected spans", () => {
    const t = "Z informacji wynika, że Henryk Michalak był prawomocnie skazany za oszustwo.";
    const name = { start: t.indexOf("Henryk"), end: t.indexOf("Henryk") + "Henryk Michalak".length };
    expect(findSensitivePhrases(t, { avoid: [name] }).map((s) => s.text)).toEqual([
      "był prawomocnie skazany za oszustwo",
    ]);
    // a keyword inside a detected span (an organization name) is not a statement about a person
    const t2 = "Szpital Kliniczny im. Jana Pawła II przekazał dokumenty.";
    expect(findSensitivePhrases(t2, { avoid: [{ start: 0, end: 34 }] })).toEqual([]);
  });

  it("ignores keywords inside excluded ranges (statute titles, registers)", () => {
    const t = "Podstawa: art. 286 ustawy z dnia 6 czerwca 1997 r. Kodeks karny o oszustwie.";
    const ex = findNonPersonalRanges(t);
    const inside = findSensitivePhrases(t, { exclude: [[0, t.length]] });
    expect(inside).toEqual([]);
    expect(ex.length).toBeGreaterThan(0);
  });
});

describe("findSensitivePhrases: span shape", () => {
  it("returns review-only rule spans with offsets into the text, capped length, merged when overlapping", () => {
    const t =
      "W dniu 3 maja 2023 r. powód został przyjęty do szpitala z powodu ostrego zespołu wieńcowego i dalej leczony kardiologicznie przez kilka kolejnych tygodni w trybie ambulatoryjnym.";
    const out = findSensitivePhrases(t);
    expect(out).toHaveLength(1);
    const s = out[0];
    expect(s).toMatchObject({
      label: "HEALTH_DATA",
      source: "rule",
      rule: SENSITIVE_RULE_ID,
      suggested: true,
      score: 0.5,
    });
    expect(t.slice(s.start, s.end)).toBe(s.text);
    expect(s.text.startsWith("powód został przyjęty do szpitala")).toBe(true);
    expect(s.text.length).toBeLessThanOrEqual(140);
    expect(/\s$/.test(s.text)).toBe(false);
  });

  // The generated corpus (`pnpm run corpus`) is not in the repository: this test skips when it is missing.
  const dir = resolve(import.meta.dirname, "../corpus/out/gt");
  it.skipIf(!existsSync(dir))(
    "recalls every annotated health / criminal phrase of the corpus with few extra spans",
    () => {
      let n = 0,
        found = 0,
        extra = 0;
      for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
        const d = JSON.parse(readFileSync(resolve(dir, f), "utf8")) as {
          plainText: string;
          mentions: Array<{ label: string; start?: number; end?: number }>;
        };
        const text = d.plainText;
        const gt = d.mentions.filter(
          (m) => (m.label === "HEALTH_DATA" || m.label === "CRIMINAL_OFFENCE_DATA") && m.start !== undefined,
        );
        const names = d.mentions.filter(
          (m): m is { label: string; start: number; end: number } =>
            m.label === "PERSON_NAME" && m.start !== undefined && m.end !== undefined,
        );
        const out = findSensitivePhrases(text, { avoid: names, exclude: findNonPersonalRanges(text) });
        for (const g of gt) {
          n++;
          if (out.some((s) => s.start < g.end! && g.start! < s.end)) found++;
        }
        for (const s of out) if (!gt.some((g) => s.start < g.end! && g.start! < s.end)) extra++;
      }
      expect(n).toBeGreaterThan(30);
      expect(found).toBe(n);
      // the extra spans in the corpus are unannotated health statements ("choroba powoda", "stan zdrowia")
      expect(extra).toBeLessThanOrEqual(15);
    },
  );
});
