import { describe, expect, it } from "vitest";
import { type ApplyMention, applyPolicy, applyReplacements, fixPreposition } from "../../src/core/pseudo/apply.ts";
import {
  actionFor,
  dateShiftDays,
  labelText,
  makeSettings,
  type PseudoSettings,
  redactText,
  renderReplacement,
  stripRemovedSettings,
} from "../../src/core/pseudo/policy.ts";
import { PseudonymRegistry } from "../../src/core/pseudo/surrogates.ts";
import { EntityResolver } from "../../src/core/resolve/cluster.ts";
import { parseDate } from "../../src/core/resolve/values.ts";
import type { PiiLabel } from "../../src/core/types.ts";

const M = (
  start: number,
  end: number,
  label: PiiLabel = "PERSON_NAME",
  extra: Partial<ApplyMention> = {},
): ApplyMention => ({ start, end, label, ...extra });
const upper = (_m: ApplyMention, o: string) => o.toUpperCase();

function checkOffsets(text: string, r: ReturnType<typeof applyReplacements>) {
  for (const x of r.replacements) expect(r.output.slice(x.outStart, x.outEnd)).toBe(x.replacement);
  // text between replacements is copied unchanged (except for the preposition fix, not used here)
  let prev = 0,
    prevOut = 0;
  for (const x of r.replacements) {
    expect(r.output.slice(prevOut, x.outStart)).toBe(text.slice(prev, x.start));
    prev = x.end;
    prevOut = x.outEnd;
  }
  expect(r.output.slice(prevOut)).toBe(text.slice(prev));
}

describe("applyReplacements", () => {
  const text = "Jan Kowalski mieszka w Gdańsku, tel. 504 394 573.";
  it("replaces non-overlapping spans and reports original + output offsets", () => {
    const r = applyReplacements(
      text,
      [M(0, 12), M(23, 30, "LOCATION"), M(37, 48, "PHONE_NUMBER")],
      (m) => `<${m.label}>`,
    );
    expect(r.output).toBe("<PERSON_NAME> mieszka w <LOCATION>, tel. <PHONE_NUMBER>.");
    expect(r.replacements.map((x) => [x.start, x.end])).toEqual([
      [0, 12],
      [23, 30],
      [37, 48],
    ]);
    checkOffsets(text, r);
  });
  it("overlaps: union region, dominant = longest, then source priority", () => {
    const r = applyReplacements(
      text,
      [
        M(0, 3, "PERSON_NAME", { id: "a" }),
        M(0, 12, "PERSON_NAME", { id: "b" }),
        M(4, 20, "ORGANIZATION_NAME", { id: "c" }),
      ],
      (m) => `<${m.id}>`,
    );
    expect(r.output).toBe("<c> w Gdańsku, tel. 504 394 573.");
    expect(r.replacements[0]).toMatchObject({ start: 0, end: 20, mentionIds: ["c", "b", "a"] });
    const tie = applyReplacements(
      text,
      [M(0, 12, "PERSON_NAME", { id: "m", source: "model" }), M(0, 12, "PERSON_NAME", { id: "u", source: "manual" })],
      (m) => `<${m.id}>`,
    );
    expect(tie.output.startsWith("<u>")).toBe(true);
  });
  it("adjacent spans stay separate", () => {
    const r = applyReplacements("JanKowalski", [M(0, 3), M(3, 11)], (m) => `[${m.start}]`);
    expect(r.output).toBe("[0][3]");
    expect(r.replacements).toHaveLength(2);
  });
  it("is independent of input order (deterministic)", () => {
    const ms = [
      M(0, 12, "PERSON_NAME", { id: "x" }),
      M(5, 12, "PERSON_NAME", { id: "y" }),
      M(23, 30, "LOCATION", { id: "z" }),
      M(37, 48, "PHONE_NUMBER", { id: "w" }),
    ];
    const a = applyReplacements(text, ms, upper);
    for (let k = 0; k < 10; k++) {
      const shuffled = ms.slice().sort(() => (k % 2 ? 1 : -1) * (Math.random() - 0.5));
      expect(applyReplacements(text, shuffled, upper)).toEqual(a);
    }
  });
  it("skips rejected mentions; a kept dominant hands the group to the next mention", () => {
    const r = applyReplacements(text, [M(0, 12, "PERSON_NAME", { status: "rejected" }), M(23, 30, "LOCATION")], upper);
    expect(r.output.startsWith("Jan Kowalski mieszka w GDAŃSKU")).toBe(true);
    const k = applyReplacements(
      text,
      [M(0, 20, "DATE_TIME", { id: "keep" }), M(0, 12, "PERSON_NAME", { id: "p" })],
      (m) => (m.label === "DATE_TIME" ? null : "X"),
    );
    expect(k.output.startsWith("X mieszka")).toBe(true);
  });
  it("ignores out-of-range or empty spans", () => {
    expect(applyReplacements("abc", [M(2, 2), M(1, 99)], upper).output).toBe("abc");
  });
});

describe("Polish prepositions before replacements", () => {
  it.each([
    ["umowy w ", "wrześniu", "umowy we "],
    ["umowy we ", "lipcu", "umowy w "],
    ["siedzibą w ", "Wrocławiu", "siedzibą we "],
    ["siedzibą w ", "Gdańsku", "siedzibą w "],
    ["pochodzi z ", "Szczecina", "pochodzi ze "],
    ["z ", "Szymonem", "z "],
    ["W ", "Wrocławiu", "We "],
    ["nawet ", "Wrocławiu", "nawet "],
  ])("%s|%s", (before, rep, expected) => expect(fixPreposition(before, rep)).toBe(expected));
  it("applied inside applyReplacements", () => {
    const t = "Spółka z siedzibą w Gdańsku.";
    expect(applyReplacements(t, [M(20, 27, "LOCATION")], () => "Wrocławiu").output).toBe(
      "Spółka z siedzibą we Wrocławiu.",
    );
  });
});

describe("policy modes", () => {
  const s = makeSettings();
  it("redact keeps length and whitespace; fixed length optional", () => {
    expect(redactText("Jan Kowalski", s)).toBe("███ ████████");
    expect(
      redactText("Jan\nKowalski", makeSettings({ redact: { preserveLength: false, fixedLength: 4 } as never })),
    ).toBe("████");
  });
  it("label / indexed templates use the label id", () => {
    expect(labelText("PERSON_NAME", s)).toBe("[PERSON_NAME]");
    expect(labelText("PERSON_NAME", s, 3)).toBe("[PERSON_NAME_3]");
    expect(labelText("PERSON_NAME", makeSettings({ indexedTemplate: "{label} {n}" }), 3)).toBe("PERSON_NAME 3");
  });
  it("ignores Polish label names stored by older builds", () => {
    // Output settings as older builds stored them, with the removed "Polish label names" option on.
    const stored = { ...s, labelNames: { PERSON_NAME: "OSOBA", POSTAL_ADDRESS: "ADRES" } } as PseudoSettings;
    expect(labelText("PERSON_NAME", stored)).toBe("[PERSON_NAME]");
    expect(labelText("PERSON_NAME", stored, 3)).toBe("[PERSON_NAME_3]");
    expect(renderReplacement({ text: "Jan Kowalski", label: "PERSON_NAME" }, { ...stored, mode: "label" })).toBe(
      "[PERSON_NAME]",
    );
    const address = { id: "a", label: "POSTAL_ADDRESS" as const, canonical: "ul. Leśna 7", index: 2 };
    expect(renderReplacement({ text: "ul. Leśna 7", label: "POSTAL_ADDRESS", entity: address }, stored)).toBe(
      "[POSTAL_ADDRESS_2]",
    );
    // Readers drop the key without touching the stored object.
    expect(makeSettings(stored)).toEqual(s);
    expect(Object.hasOwn(makeSettings(stored), "labelNames")).toBe(false);
    expect(stripRemovedSettings(stored)).toEqual(s);
    expect(Object.hasOwn(stored, "labelNames")).toBe(true);
    expect(stripRemovedSettings(s)).toBe(s);
  });
  it("generic dates / amounts are kept by default, shifted when enabled", () => {
    expect(s.mode).toBe("indexed"); // the default output mode
    expect(actionFor("DATE_TIME", s)).toBe("keep");
    // Date shifting only applies in pseudonym mode; the indexed default keeps generic dates.
    expect(actionFor("DATE_TIME", makeSettings({ dates: { shift: true } as never }))).toBe("keep");
    expect(actionFor("DATE_TIME", makeSettings({ mode: "pseudonym", dates: { shift: true } as never }))).toBe(
      "pseudonym",
    );
    expect(actionFor("HEALTH_DATA", makeSettings({ mode: "redact" }))).toBe("redact");
    const d = dateShiftDays(
      "secret",
      makeSettings({ dates: { shift: true, minDays: 30, maxDays: 365, keepWeekday: true } }),
    );
    expect(Math.abs(d) % 7).toBe(0);
    expect(Math.abs(d)).toBeGreaterThanOrEqual(28);
  });
});

describe("applyPolicy end to end (pseudonym mode)", () => {
  const text =
    "Powód Jan Kowalski wniósł pozew przeciwko Annie Nowak. Pan Kowalski (PESEL 72080718838) mieszka przy ul. Leśnej 72 w Gdańsku. Pismo z dnia 31 maja 2023 r. podpisał Jan K.";
  const spans: Array<[string, PiiLabel]> = [
    ["Jan Kowalski", "PERSON_NAME"],
    ["Annie Nowak", "PERSON_NAME"],
    ["Kowalski", "PERSON_NAME"],
    ["72080718838", "PERSON_IDENTIFIER"],
    ["ul. Leśnej 72 w Gdańsku", "POSTAL_ADDRESS"],
    ["31 maja 2023 r.", "DATE_TIME"],
    ["Jan K.", "PERSON_NAME"],
  ];
  let from = 0;
  const mentions = spans.map(([t, label], i) => {
    const start = text.indexOf(t, from);
    from = start + t.length;
    return { id: `m${i}`, start, end: start + t.length, label, text: t };
  });
  const r = new EntityResolver();
  const links = r.addMentions(
    mentions.map((m) => ({
      id: m.id,
      docId: "d",
      label: m.label,
      text: m.text,
      start: m.start,
      before: text.slice(Math.max(0, m.start - 30), m.start),
    })),
  );
  const ents = new Map(r.entities().map((e) => [e.id, e]));
  const reg = new PseudonymRegistry({ projectSecret: "e2e" });
  reg.registerReal(ents.values());
  const am = mentions.map((m, i) => ({ ...m, entityId: links[i].entityId }));

  it("one surrogate per person, inflected, no original PII left", () => {
    const out = applyPolicy(text, am, ents, makeSettings({ mode: "pseudonym", dates: { shift: true } as never }), reg);
    for (const [t] of spans) expect(out.output).not.toContain(t);
    expect(out.output).not.toContain("Kowalsk");
    const jan = reg.pseudonym(ents.get(links[0].entityId)!).split(" ");
    expect(out.output).toContain(`Powód ${jan[0]} ${jan[1]} wniósł`);
    expect(out.output).toContain(`Pan ${jan[1]} (PESEL`);
    expect(out.output).toContain(`podpisał ${jan[0]} ${jan[1][0]}.`);
    expect(out.output).toMatch(/przeciwko \S+ie \S+\./); // dative of a female name (…ie / …ii) — Annie Nowak
    const shifted = /dnia (.+? r\.) podpisał/.exec(out.output)![1];
    expect(parseDate(shifted)).not.toBeNull();
    expect(shifted).not.toBe("31 maja 2023 r.");
  });
  it("label / indexed / redact modes", () => {
    const idx = applyPolicy(text, am, ents, makeSettings({ mode: "indexed" }));
    expect(idx.output).toContain("Powód [PERSON_NAME_1] wniósł pozew przeciwko [PERSON_NAME_2]. Pan [PERSON_NAME_1]");
    expect(idx.output).toContain("31 maja 2023 r."); // generic date kept by default
    const red = applyPolicy(text, am, ents, makeSettings({ mode: "redact" }));
    expect(red.output.length).toBe(text.length);
    expect(red.output).toContain("Powód ███ ████████ wniósł");
  });
  it("ignored entities keep the original text", () => {
    const ign = new Map([...ents].map(([k, e]) => [k, { ...e, ignored: e.label === "POSTAL_ADDRESS" }]));
    expect(applyPolicy(text, am, ign, makeSettings({ mode: "label" })).output).toContain("ul. Leśnej 72 w Gdańsku");
  });
});
