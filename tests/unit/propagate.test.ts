import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  idCompact,
  nameStem,
  PROPAGATE_LABELS,
  type PropagationForm,
  propagate,
} from "../../src/core/detect/propagate.ts";
import type { PiiLabel } from "../../src/core/types.ts";

const OUT = resolve(import.meta.dirname, "../corpus/out");
// The generated corpus (`pnpm run corpus`) is not in the repository: suites that read it skip when it is missing.
const hasCorpus = existsSync(resolve(OUT, "manifest.json"));
interface GtMention {
  entityId: string;
  label: PiiLabel;
  text: string;
  start: number;
  end: number;
  part: string;
}
interface Gt {
  id: string;
  plainText: string;
  mentions: GtMention[];
}
const gt = (id: string): Gt => JSON.parse(readFileSync(resolve(OUT, "gt", id + ".json"), "utf8")) as Gt;
const texts = (text: string, spans: Array<{ start: number; end: number }>): string[] =>
  spans.map((s) => text.slice(s.start, s.end));
const form = (
  text: string,
  label: PiiLabel,
  entityId: string,
  mode: "exact" | "inflected" = "exact",
): PropagationForm => ({ text, label, entityId, mode });

describe("nameStem", () => {
  it("folds Polish case endings and alternations to one stem", () => {
    const same = [
      ["Jan", "Jana", "Janowi", "Janem", "Janie"],
      ["Kowalski", "Kowalskiego", "Kowalskiemu", "Kowalskim", "Kowalska", "Kowalskiej", "Kowalską"],
      ["Marek", "Marka", "Markowi", "Markiem", "Marku"],
      ["Paweł", "Pawła", "Pawłem", "Pawle"],
      ["Piotr", "Piotra", "Piotrze"],
      ["Monika", "Moniki", "Monice", "Monikę", "Moniką"],
      ["Olga", "Oldze"],
      ["Sikora", "Sikory", "Sikorze", "Sikorą"],
      ["Banaś", "Banasia", "Banasiem"],
      ["Kamień", "Kamienia"],
      ["Krzysztof", "Krzysztofa", "Krzysztofie", "Krzysztofem"],
      ["Kępa", "Kępy", "Kępie", "Kępą"],
    ];
    for (const group of same) {
      const stems = new Set(group.map(nameStem));
      expect(stems.size, group.join(",")).toBe(1);
    }
    expect(nameStem("Nowak")).not.toBe(nameStem("Nowicki"));
  });
});

describe("propagate — matching", () => {
  it("exact forms: whole word, case-insensitive, normalized separators", () => {
    const text = "Umowa z ALFA LOGISTICS SP. Z O.O. oraz „Alfa Logistics” sp. z o.o.; Alfa Logisticsowa nie.";
    const r = propagate(
      text,
      [],
      [form("Alfa Logistics sp. z o.o.", "ORGANIZATION_NAME", "E1"), form("Alfa Logistics", "ORGANIZATION_NAME", "E1")],
    );
    expect(texts(text, r)).toEqual(["ALFA LOGISTICS SP. Z O.O.", "Alfa Logistics"]);
    expect(r.every((s) => s.entityIds.length === 1 && s.entityIds[0] === "E1" && s.kind === "exact")).toBe(true);
  });

  it("identifiers match with any spacing, dashes and the PL / +48 prefixes", () => {
    const text = [
      "Rachunek: PL61 1090 1014 0000 0712 1981 2874, także 61109010140000071219812874.",
      "NIP 677-372-29-16, VAT PL6773722916, NIP 6773722916.",
      "Tel. +48 504 394 573 lub 504-394-573. Inny: 5043945730.",
      "Sygn. 17/2023 vs 117/2023 vs 5/17/2023.",
    ].join("\n");
    const r = propagate(
      text,
      [],
      [
        form("61 1090 1014 0000 0712 1981 2874", "BANK_ACCOUNT_IDENTIFIER", "B"),
        form("6773722916", "ORGANIZATION_IDENTIFIER", "N"),
        form("504394573", "PHONE_NUMBER", "T"),
        form("17/2023", "DOCUMENT_REFERENCE", "R"),
      ],
    );
    expect(texts(text, r)).toEqual([
      "PL61 1090 1014 0000 0712 1981 2874",
      "61109010140000071219812874",
      "677-372-29-16",
      "PL6773722916",
      "6773722916",
      "+48 504 394 573",
      "504-394-573",
      "17/2023",
    ]);
    expect(r.every((s) => s.kind === "id")).toBe(true);
    expect(idCompact("PL61 1090-1014")).toBe("PL6110901014");
  });

  it("inflection-aware person names: pairs, reversed pairs and single stems", () => {
    const text =
      "Pozwana upoważniła Monikę Olszewską. Z inspektorem Markiem Woźniakiem. Olszewskiej nie było. W tabeli: Woźniak Marek.";
    const r = propagate(
      text,
      [],
      [
        form("Monika Olszewska", "PERSON_NAME", "M", "inflected"),
        form("Marek Woźniak", "PERSON_NAME", "W", "inflected"),
      ],
    );
    expect(r.map((s) => [text.slice(s.start, s.end), s.kind, s.entityIds.join()])).toEqual([
      ["Monikę Olszewską", "stem-full", "M"],
      ["Markiem Woźniakiem", "stem-full", "W"],
      ["Olszewskiej", "stem-single", "M"],
      ["Woźniak Marek", "stem-full", "W"],
    ]);
    // exact mode does not inflect
    expect(propagate(text, [], [form("Monika Olszewska", "PERSON_NAME", "M")])).toEqual([]);
  });

  it("a form shared by two entities is reported as ambiguous", () => {
    const text = "Pan Nowak przyszedł.";
    const r = propagate(
      text,
      [],
      [form("Nowak", "PERSON_NAME", "P1", "inflected"), form("Nowak", "PERSON_NAME", "P2", "inflected")],
    );
    expect(r).toHaveLength(1);
    expect(r[0].entityIds.sort()).toEqual(["P1", "P2"]);
    expect(r[0].tokens).toBe(1);
  });
});

describe("propagate — guards (research/accuracy.md)", () => {
  it("skips role words, short forms and low-score forms", () => {
    const text = "Świadek Jan Ek zeznał. Świadek potwierdził. Ek.";
    const r = propagate(
      text,
      [],
      [
        { ...form("Świadek", "PERSON_NAME", "X"), score: 0.99 },
        form("Ek", "PERSON_NAME", "Y"),
        { ...form("Jan Ek", "PERSON_NAME", "Z"), score: 0.3 },
      ],
    );
    expect(r).toEqual([]);
  });

  it("drops a capitalised form that occurs as an ordinary lower-case word", () => {
    const text = "Jan Wilk zeznał, że wilk wyszedł z lasu. Wilk był szary. Wilk nie wrócił.";
    expect(
      propagate(text, [{ start: 0, end: 8 }], [form("Wilk", "PERSON_NAME", "W"), form("Jan Wilk", "PERSON_NAME", "W")]),
    ).toEqual([]);
    expect(
      propagate(text, [{ start: 0, end: 8 }], [form("Wilk", "PERSON_NAME", "W")], { guardCommonWords: false }),
    ).toHaveLength(2);
  });

  it("a capitalised form only matches capitalised text and never inside e-mails / domains / hyphenated words", () => {
    const text = "jankowalski49@transport-kowalski.pl, kowalski, Nowak-Kowalski, Kowalski.";
    const r = propagate(text, [], [form("Kowalski", "PERSON_NAME", "K")], { guardCommonWords: false });
    expect(texts(text, r)).toEqual(["Kowalski"]);
    expect(r[0].start).toBe(text.lastIndexOf("Kowalski"));
  });

  it("never overlaps existing mentions or blocked ranges", () => {
    const text = "Jan Kowalski i Jan Kowalski oraz Sąd Rejonowy w Kowalskim Dworze.";
    const block: Array<[number, number]> = [[33, 64]];
    const r = propagate(text, [{ start: 0, end: 12 }], [form("Jan Kowalski", "PERSON_NAME", "K", "inflected")], {
      block,
    });
    expect(r.map((s) => [s.start, s.end])).toEqual([[15, 27]]);
  });
});

describe.skipIf(!hasCorpus)("propagate — corpus (case-kowalski)", () => {
  const ids = [
    "ck-01-umowa-transportowa",
    "ck-02-faktura-fv-2023-05-012",
    "ck-03-faktura-fv-2023-06-019",
    "ck-04-korespondencja-email",
    "ck-05-wezwanie-do-zaplaty",
    "ck-06-pelnomocnictwo",
    "ck-07-odpowiedz-na-pozew",
    "ck-08-wyrok-z-uzasadnieniem",
  ];
  const docs = hasCorpus ? ids.map(gt) : [];

  it("recovers held-out mentions with high precision", () => {
    // keep every other propagatable mention as "detected"; the forms come from the kept ones (whole collection)
    const kept = new Map<string, GtMention[]>();
    const held = new Map<string, GtMention[]>();
    for (const d of docs) {
      const k: GtMention[] = [],
        h: GtMention[] = [];
      d.mentions.forEach((m, i) => (PROPAGATE_LABELS.has(m.label) && i % 2 === 1 ? h : k).push(m));
      kept.set(d.id, k);
      held.set(d.id, h);
    }
    const forms: PropagationForm[] = [];
    for (const d of docs)
      for (const m of kept.get(d.id)!) {
        if (PROPAGATE_LABELS.has(m.label))
          forms.push(form(m.text, m.label, m.entityId, m.label === "PERSON_NAME" ? "inflected" : "exact"));
      }
    const known = new Set(forms.map((f) => f.entityId));
    let heldN = 0,
      recovered = 0,
      spans = 0,
      tp = 0;
    for (const d of docs) {
      const r = propagate(d.plainText, kept.get(d.id)!, forms);
      spans += r.length;
      for (const s of r) if (d.mentions.some((m) => m.start < s.end && s.start < m.end)) tp++;
      for (const m of held.get(d.id)!) {
        if (!known.has(m.entityId)) continue; // nothing to propagate from
        heldN++;
        let cov = 0;
        for (const s of r) cov += Math.max(0, Math.min(s.end, m.end) - Math.max(s.start, m.start));
        if (cov >= 0.9 * (m.end - m.start)) recovered++;
      }
    }
    expect(heldN).toBeGreaterThan(100);
    expect(recovered / heldN).toBeGreaterThan(0.95);
    expect(tp / spans).toBeGreaterThan(0.97);
  });

  it("links inflected forms of the same person to the same entity", () => {
    const d = gt("ck-08-wyrok-z-uzasadnieniem");
    const jan = d.mentions.filter((m) => m.entityId === "P001");
    const r = propagate(d.plainText, [], [form("Jan Kowalski", "PERSON_NAME", "P001", "inflected")], {
      guardCommonWords: false,
    });
    const covered = jan.filter((m) =>
      r.some((s) => s.start <= m.start && s.end >= m.end && s.entityIds.includes("P001")),
    );
    // all multi-word mentions and surname-only forms; "Janie" alone (vocative first name) is not a 4+ letter stem
    expect(covered.length / jan.length).toBeGreaterThan(0.9);
  });
});

describe.skipIf(!hasCorpus)("propagate — speed", () => {
  it("1.4M characters with all forms of the 500-page document", () => {
    const d = gt("scale-500p-pdf");
    const forms: PropagationForm[] = [];
    const seen = new Set<string>();
    for (const m of d.mentions) {
      if (!PROPAGATE_LABELS.has(m.label) || seen.has(m.label + m.text)) continue;
      seen.add(m.label + m.text);
      forms.push(form(m.text, m.label, m.entityId, m.label === "PERSON_NAME" ? "inflected" : "exact"));
    }
    const existing = d.mentions.filter((_, i) => i % 3 !== 0);
    const t0 = performance.now();
    const r = propagate(d.plainText, existing, forms);
    const ms = performance.now() - t0;
    expect(d.plainText.length).toBeGreaterThan(1_300_000);
    expect(r.length).toBeGreaterThan(1000);
    expect(ms).toBeLessThan(10_000); // ~0.3 s unloaded on an M1 Max; generous for busy CI machines
  });
});
