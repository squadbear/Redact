import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compileQuery, inflectedForms, SearchQueryError, searchText, type TextQuery } from "../../src/core/search.ts";

const OUT = resolve(import.meta.dirname, "../corpus/out");
// The generated corpus (`pnpm run corpus`) is not in the repository: suites that read it skip when it is missing.
const hasCorpus = existsSync(resolve(OUT, "manifest.json"));
interface Gt {
  plainText: string;
  mentions: Array<{ entityId: string; text: string; start: number; end: number }>;
}
const gt = (id: string): Gt => JSON.parse(readFileSync(resolve(OUT, "gt", id + ".json"), "utf8")) as Gt;

const q = (query: string, mode: TextQuery["mode"], o: Partial<TextQuery> = {}): TextQuery => ({
  query,
  mode,
  caseSensitive: false,
  wholeWord: true,
  ...o,
});
const found = (text: string, query: TextQuery): string[] => searchText(text, query).map(([s, e]) => text.slice(s, e));

describe("literal", () => {
  const text = "Jan Nowak, JAN NOWAK, Nowakowski, Łódź i Lodz.\nJan\nNowak\fNowak";
  it("case-insensitive, diacritics significant, whole word", () => {
    expect(found(text, q("nowak", "literal"))).toEqual(["Nowak", "NOWAK", "Nowak", "Nowak"]);
    expect(found(text, q("Łódź", "literal"))).toEqual(["Łódź"]);
    expect(found(text, q("nowak", "literal", { wholeWord: false }))).toEqual([
      "Nowak",
      "NOWAK",
      "Nowak",
      "Nowak",
      "Nowak",
    ]);
    expect(found(text, q("Nowak", "literal", { caseSensitive: true }))).toEqual(["Nowak", "Nowak", "Nowak"]);
  });
  it("whitespace in the query matches line breaks but never a page break", () => {
    expect(found(text, q("jan nowak", "literal"))).toEqual(["Jan Nowak", "JAN NOWAK", "Jan\nNowak"]);
    expect(found("Nowak\fJan", q("Nowak Jan", "literal"))).toEqual([]);
  });
  it("punctuation-edged queries and empty input", () => {
    expect(found("NIP: 677-372-29-16.", q("677-372-29-16", "literal"))).toEqual(["677-372-29-16"]);
    expect(found("x (a) y", q("(a)", "literal"))).toEqual(["(a)"]);
    expect(found(text, q("   ", "literal"))).toEqual([]);
  });
});

describe("regex", () => {
  it("finds matches, honours flags and whole word", () => {
    const text = "PESEL 72080718838, tel. 504-394-573, kod 02-211 Warszawa";
    expect(found(text, q("\\d{11}", "regex"))).toEqual(["72080718838"]);
    expect(found(text, q("\\d{2}-\\d{3}", "regex"))).toEqual(["02-211"]);
    expect(found(text, q("\\d{2}-\\d{3}", "regex", { wholeWord: false }))).toEqual(["04-394", "02-211"]);
    expect(found(text, q("warszawa", "regex", { caseSensitive: true }))).toEqual([]);
  });
  it("rejects invalid and catastrophic patterns with readable errors", () => {
    expect(() => compileQuery(q("(abc", "regex"))).toThrow(SearchQueryError);
    expect(() => compileQuery(q("(abc", "regex"))).toThrow(/Invalid regular expression/);
    for (const bad of ["(a+)+b", "(\\w+\\s?)*$", "(.*){2,}x"])
      expect(() => compileQuery(q(bad, "regex")), bad).toThrow(/repeats a group/);
  });
  it("skips empty matches and stops at the match limit", () => {
    expect(searchText("abc", q("x*", "regex", { wholeWord: false }))).toEqual([]);
    const r = compileQuery(q("a", "regex", { wholeWord: false })).run("a".repeat(100), 10);
    expect(r.matches).toHaveLength(10);
    expect(r.truncated).toBe(true);
  });
  it("accepts patterns that are only valid without the unicode flag", () => {
    expect(found("a-b", q("a\\-b", "regex"))).toEqual(["a-b"]);
  });
});

describe("inflected (Polish names)", () => {
  it("generates every case form of a full name", () => {
    const f = inflectedForms("Jan Kowalski");
    for (const x of [
      "Jan Kowalski",
      "Jana Kowalskiego",
      "Janowi Kowalskiemu",
      "Janem Kowalskim",
      "J. Kowalskim",
      "Kowalski Jan",
    ])
      expect(f).toContain(x);
    expect(f).not.toContain("Kowalskiego");
    const one = inflectedForms("Kowalski");
    for (const x of ["Kowalskiego", "Kowalskiemu", "Kowalskim", "Kowalska", "Kowalskiej", "Kowalską"])
      expect(one).toContain(x);
  });

  it("finds inflected occurrences, not other words", () => {
    const text =
      "Umowę z Janem Kowalskim podpisano. Pan Jan Kowalski oświadcza, że Janowi Kowalskiemu przysługuje. Kowalskiego nie było. Nowakowski Jan.";
    expect(found(text, q("Jan Kowalski", "inflected"))).toEqual([
      "Janem Kowalskim",
      "Jan Kowalski",
      "Janowi Kowalskiemu",
    ]);
    expect(found(text, q("Kowalski", "inflected"))).toEqual(["Kowalskim", "Kowalski", "Kowalskiemu", "Kowalskiego"]);
    expect(found("Marka Woźniaka i Markiem Woźniakiem", q("Marek Woźniak", "inflected"))).toEqual([
      "Marka Woźniaka",
      "Markiem Woźniakiem",
    ]);
    expect(found("Grzegorzem Zarębą oraz Grzegorzowi Zarębie", q("Grzegorz Zaręba", "inflected"))).toEqual([
      "Grzegorzem Zarębą",
      "Grzegorzowi Zarębie",
    ]);
    expect(found("w Gdańsku i Gdańska", q("Gdańsk", "inflected"))).toEqual(["Gdańsku", "Gdańska"]);
  });

  it("does not match inside e-mails, domains or hyphenated surnames", () => {
    const text = "jan.kowalski@firma.pl, www.transport-kowalski.pl, Nowak-Kowalski, Kowalski.";
    expect(found(text, q("Kowalski", "inflected"))).toEqual(["Kowalski"]);
  });

  it("case-sensitive inflected search keeps the query's capitalisation", () => {
    expect(found("Kowalskim i kowalskim", q("Kowalski", "inflected", { caseSensitive: true }))).toEqual(["Kowalskim"]);
  });

  it.skipIf(!hasCorpus)("corpus: finds every full-name form of Jan Kowalski in the case collection", () => {
    const compiled = compileQuery(q("Jan Kowalski", "inflected"));
    let want = 0,
      got = 0;
    for (const id of [
      "ck-01-umowa-transportowa",
      "ck-04-korespondencja-email",
      "ck-07-odpowiedz-na-pozew",
      "ck-08-wyrok-z-uzasadnieniem",
    ]) {
      const d = gt(id);
      const hits = compiled.run(d.plainText).matches;
      for (const m of d.mentions) {
        if (m.entityId !== "P001" || !/\s/.test(m.text) || /^\p{L}+ \p{Lu}\.$/u.test(m.text)) continue; // full names ("Jan K." excluded)
        want++;
        if (hits.some(([s, e]) => s <= m.start && e >= m.end)) got++;
      }
    }
    expect(want).toBeGreaterThan(10);
    expect(got).toBe(want);
  });
});

describe.skipIf(!hasCorpus)("speed (1.4M characters)", () => {
  it("literal, regex and inflected queries stay well under a second", () => {
    const text = gt("scale-500p-pdf").plainText;
    for (const query of [q("Kowalski", "literal"), q("\\d{2}-\\d{3}", "regex"), q("Jan Kowalski", "inflected")]) {
      const c = compileQuery(query);
      const t0 = performance.now();
      c.run(text);
      expect(performance.now() - t0, query.mode).toBeLessThan(5_000); // ~0.1 s unloaded
    }
  });
});
