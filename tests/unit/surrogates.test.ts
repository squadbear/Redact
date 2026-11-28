import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as CK from "../../src/core/pseudo/checksums.ts";
import { hmacSha256, rngFor, sha256, toHex } from "../../src/core/pseudo/prng.ts";
import {
  PseudonymRegistry,
  renderIdLike,
  renderPhone,
  type SurrogateSubject,
} from "../../src/core/pseudo/surrogates.ts";
import { EntityResolver, type ResolvedEntity } from "../../src/core/resolve/cluster.ts";
import { type Case, paradigm } from "../../src/core/resolve/morph-pl.ts";
import { parsePersonName } from "../../src/core/resolve/person.ts";
import type { PiiLabel } from "../../src/core/types.ts";

// independent checksum implementations + declension tables (corpus generator; untyped .mjs → typed dynamic import)
type Validator = (s: string) => boolean;
const IDS_MODULE = "../../scripts/corpus/ids.mjs",
  NAMES_MODULE = "../../scripts/corpus/names.mjs";
const IDS = (await import(/* @vite-ignore */ IDS_MODULE)) as Record<
  "isValidPesel" | "isValidNip" | "isValidRegon" | "isValidIban" | "isValidIdCard" | "luhnOk",
  Validator
>;
const { PL_PERSONS } = (await import(/* @vite-ignore */ NAMES_MODULE)) as {
  PL_PERSONS: Array<{ gender: "m" | "f"; type: string; first: string[]; last: string[] }>;
};

const enc = new TextEncoder();
const C6: Case[] = ["nom", "gen", "dat", "acc", "ins", "loc"];

describe("prng", () => {
  it("SHA-256 and HMAC match node:crypto", () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 200, 4097]) {
      const m = "ąx".repeat(n);
      expect(toHex(sha256(enc.encode(m)))).toBe(createHash("sha256").update(m).digest("hex"));
    }
    for (const k of ["", "secret", "k".repeat(130)]) {
      expect(toHex(hmacSha256(enc.encode(k), enc.encode("msg")))).toBe(
        createHmac("sha256", k).update("msg").digest("hex"),
      );
    }
  });
  it("rngFor is deterministic and keyed", () => {
    const a = rngFor("s", "x", 1),
      b = rngFor("s", "x", 1),
      c = rngFor("t", "x", 1);
    const seq = (r: ReturnType<typeof rngFor>) => Array.from({ length: 8 }, () => r.next());
    expect(seq(a)).toEqual(seq(b));
    expect(seq(rngFor("s", "x", 1))).not.toEqual(seq(c));
    const r = rngFor("s", "range");
    for (let i = 0; i < 1000; i++) {
      const x = r.int(3, 7);
      expect(x >= 3 && x <= 7).toBe(true);
    }
  });
});

describe("checksum generators produce valid identifiers (cross-checked with the corpus implementation)", () => {
  const r = rngFor("secret", "ids");
  it("10k each: PESEL, NIP, REGON-9/14, IBAN PL/GB/DE, Luhn, ID card", () => {
    for (let i = 0; i < 10_000; i++) {
      const pesel = CK.genPesel(r);
      expect(CK.peselValid(pesel) && IDS.isValidPesel(pesel)).toBe(true);
      const nip = CK.genNip(r);
      expect(CK.nipValid(nip) && IDS.isValidNip(nip)).toBe(true);
      const r9 = CK.genRegon(r, 9),
        r14 = CK.genRegon(r, 14);
      expect(CK.regonValid(r9) && IDS.isValidRegon(r9) && CK.regonValid(r14) && IDS.isValidRegon(r14)).toBe(true);
      for (const like of ["PL27105945514242972013675018", "GB18NWBK35343846806130", "DE65100289306654327565"]) {
        const iban = CK.genIbanLike(r, like);
        expect(iban.length).toBe(like.length);
        expect(iban.slice(0, 2)).toBe(like.slice(0, 2));
        expect(CK.ibanValid(iban) && IDS.isValidIban(iban)).toBe(true);
      }
      const card = CK.genLuhn(r, 16, "4");
      expect(card[0]).toBe("4");
      expect(CK.luhnValid(card) && IDS.luhnOk(card)).toBe(true);
      const idc = CK.genIdCard(r);
      expect(CK.idCardValid(idc) && IDS.isValidIdCard(idc)).toBe(true);
    }
  });
  it("validators reject the corpus's deliberate typos", () => {
    expect(CK.peselValid("72080718831")).toBe(false);
    expect(CK.nipValid("5218837844")).toBe(false);
    expect(CK.ibanValid("PL27105945514242972013675011")).toBe(false);
  });
  it("PESEL keeps birth date / sex when asked", () => {
    const p = CK.genPesel(r, { birth: { y: 2003, m: 2, d: 28 }, sex: "f" });
    expect(CK.peselBirthDate(p)).toEqual({ y: 2003, m: 2, d: 28 });
    expect(Number(p[9]) % 2).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------------------------------

function project(mentions: Array<[string, PiiLabel, string]>): {
  r: EntityResolver;
  ents: ResolvedEntity[];
  byText: (t: string) => ResolvedEntity;
} {
  const r = new EntityResolver();
  const links = r.addMentions(mentions.map(([docId, label, text]) => ({ docId, label, text })));
  const ents = r.entities();
  return { r, ents, byText: (t) => r.getEntity(links[mentions.findIndex((m) => m[2] === t)].entityId)! };
}

describe("PseudonymRegistry — determinism, uniqueness, realness", () => {
  it("same secret + same entity key → same pseudonym in a fresh registry; another secret → different", () => {
    const { ents } = project([
      ["d", "PERSON_NAME", "Jan Kowalski"],
      ["d", "ORGANIZATION_IDENTIFIER", "677-372-29-16"],
      ["d", "EMAIL_ADDRESS", "jan.kowalski@firma.pl"],
    ]);
    const run = (secret: string) => {
      const reg = new PseudonymRegistry({ projectSecret: secret });
      reg.registerReal(ents);
      return ents.map((e) => reg.pseudonym(e));
    };
    expect(run("s1")).toEqual(run("s1"));
    expect(run("s1")).not.toEqual(run("s2"));
  });
  it("10k person entities: collision-free, never a real name, never the own first name", () => {
    const reg = new PseudonymRegistry({ projectSecret: "big" });
    const real: SurrogateSubject[] = [
      {
        id: "r1",
        label: "PERSON_NAME",
        key: "r1",
        canonical: "Jan Zieliński",
        person: { first: "Jan", last: "Zieliński", gender: "m", firstCls: "m-cons", lastCls: ["m-adj"] },
      },
    ];
    reg.registerReal(real);
    const seen = new Set<string>();
    const kinds = [
      ["Jan", "Kowalski", "m", "m-cons", "m-adj"],
      ["Anna", "Nowak", "f", "a-noun", "m-cons"],
      ["Piotr", "Sikora", "m", "m-cons", "a-noun"],
      ["Zofia", "Kowalska", "f", "a-noun", "m-adj"],
      ["Oliver", "Bennett", "m", "indecl", "m-cons"],
    ] as const;
    for (let i = 0; i < 10_000; i++) {
      const [f, l, g, fc, lc] = kinds[i % kinds.length];
      const s: SurrogateSubject = {
        id: `p${i}`,
        label: "PERSON_NAME",
        key: `per|${i}`,
        canonical: `${f} ${l}`,
        person: { first: f, last: l, gender: g, firstCls: fc, lastCls: [lc] },
      };
      const ps = reg.pseudonym(s);
      expect(seen.has(ps), ps).toBe(false);
      seen.add(ps);
      expect(ps.split(" ")[0]).not.toBe(f);
      expect(ps).not.toMatch(/Zieli[nń]sk/);
    }
    expect(seen.size).toBe(10_000);
  });
  it("small reference spaces ('PO/4/2019' has 10 variants) widen instead of failing", () => {
    const reg = new PseudonymRegistry({ projectSecret: "small" });
    const subs: SurrogateSubject[] = [];
    for (let n = 1; n <= 9; n++)
      for (const y of [2019, 2020, 2021])
        subs.push({ id: `R${n}${y}`, label: "DOCUMENT_REFERENCE", key: `id|PO/${n}/${y}`, canonical: `PO/${n}/${y}` });
    reg.registerReal(subs);
    const out = subs.map((x) => reg.pseudonym(x));
    expect(new Set(out).size).toBe(subs.length);
    for (const [i, o] of out.entries()) {
      expect(o).not.toBe(subs[i].canonical);
      expect(o).toMatch(/^[A-Z]*\/?\d+\/\d+$/);
    }
  });
  it("10k identifiers of each kind: unique, valid, different from the original", () => {
    const reg = new PseudonymRegistry({ projectSecret: "ids" });
    const r = rngFor("make", "originals");
    const out = new Map<string, Set<string>>();
    for (let i = 0; i < 10_000; i++) {
      const originals: Array<[PiiLabel, string, (v: string) => boolean]> = [
        ["PERSON_IDENTIFIER", CK.genPesel(r), CK.peselValid],
        ["ORGANIZATION_IDENTIFIER", CK.genNip(r), CK.nipValid],
        ["ORGANIZATION_IDENTIFIER", CK.genRegon(r, 14), CK.regonValid],
        ["BANK_ACCOUNT_IDENTIFIER", CK.genIbanLike(r, "PL27105945514242972013675018"), CK.ibanValid],
        ["PAYMENT_CARD", CK.genLuhn(r, 16, "5"), CK.luhnValid],
        ["DOCUMENT_IDENTIFIER", CK.genIdCard(r), CK.idCardValid],
      ];
      for (const [label, v, valid] of originals) {
        const ps = reg.pseudonym({ id: `${label}${i}${v}`, label, key: `id|${v}`, canonical: v });
        expect(valid(ps), `${label} ${ps}`).toBe(true);
        expect(ps).not.toBe(v);
        const set = out.get(label + valid.name) ?? out.set(label + valid.name, new Set()).get(label + valid.name)!;
        expect(set.has(ps)).toBe(false);
        set.add(ps);
      }
    }
  });
});

describe("PseudonymRegistry — grammatical Polish pseudonyms", () => {
  // one project with all 28 corpus persons
  const r = new EntityResolver();
  for (const p of PL_PERSONS) r.addMentions([{ docId: "d", label: "PERSON_NAME", text: `${p.first[0]} ${p.last[0]}` }]);
  const ents = r.entities();
  const reg = new PseudonymRegistry({ projectSecret: "grammar" });
  reg.registerReal(ents);

  for (const p of PL_PERSONS) {
    it(`${p.first[0]} ${p.last[0]} (${p.type}): surrogate inflected in all 6 cases`, () => {
      const e = ents.find((x) => x.canonical.startsWith(p.first[0]))!;
      const sur = reg.surrogate(e);
      if (sur.kind !== "person") throw new Error("not a person surrogate");
      // surrogate classes mirror the original
      const nom = reg.pseudonym(e);
      for (let c = 0; c < 6; c++) {
        const got = reg.render(e, `${p.first[c]} ${p.last[c]}`);
        const fn = paradigm(sur.first, sur.firstCls, sur.firstOblique)[C6[c]];
        expect(got.startsWith(fn + " "), `${p.first[c]} ${p.last[c]} → ${got} (expected first name ${fn})`).toBe(true);
        // the surrogate parses back to the same case and gender
        const back = parsePersonName(got).readings;
        expect(
          back.some((x) => x.gender === p.gender && (x.cases & (1 << c)) !== 0),
          `${got} as ${C6[c]}`,
        ).toBe(true);
        expect(got.split(" ")[1]).not.toBe(p.last[c]);
      }
      expect(nom).toBe(reg.render(e, `${p.first[0]} ${p.last[0]}`));
    });
  }
  it("keeps casing style, initials, order, honorifics", () => {
    const e = ents.find((x) => x.canonical === "Jan Kowalski")!;
    const s = reg.pseudonym(e).split(" ");
    expect(reg.render(e, "JAN KOWALSKI")).toBe(reg.pseudonym(e).toUpperCase());
    expect(reg.render(e, "J. Kowalski")).toBe(`${s[0][0]}. ${s[1]}`);
    expect(reg.render(e, "Jan K.")).toBe(`${s[0]} ${s[1][0]}.`);
    expect(reg.render(e, "Kowalski Jan")).toBe(`${s[1]} ${s[0]}`);
    expect(reg.render(e, "Pana Kowalskiego")).toMatch(/^Pana \S+ego$/);
    expect(reg.render(e, "Kowalskiemu")).toMatch(/emu$/);
  });
  it("family surnames are shared (Jan Kowalski / Anna Kowalska)", () => {
    const jan = ents.find((x) => x.canonical === "Jan Kowalski")!,
      anna = ents.find((x) => x.canonical === "Anna Kowalska")!;
    const sj = reg.pseudonym(jan).split(" ")[1],
      sa = reg.pseudonym(anna).split(" ")[1];
    expect(sj.slice(0, -1)).toBe(sa.slice(0, -1));
    expect(sj.endsWith("i") && sa.endsWith("a")).toBe(true);
  });
  it("a user-locked pseudonym still inflects", () => {
    const reg2 = new PseudonymRegistry({ projectSecret: "x" });
    const e = ents.find((x) => x.canonical === "Jan Kowalski")!;
    reg2.lock(e.id, "Adam Malinowski");
    expect(reg2.render(e, "Jana Kowalskiego")).toBe("Adama Malinowskiego");
    expect(reg2.render(e, "Janowi Kowalskiemu")).toBe("Adamowi Malinowskiemu");
  });
});

describe("PseudonymRegistry — format-preserving values", () => {
  const { ents, byText } = project([
    ["d", "ORGANIZATION_IDENTIFIER", "677-372-29-16"],
    ["d", "ORGANIZATION_IDENTIFIER", "PL6773722916"],
    ["d", "BANK_ACCOUNT_IDENTIFIER", "PL27 1059 4551 4242 9720 1367 5018"],
    ["d", "BANK_ACCOUNT_IDENTIFIER", "27 1059 4551 4242 9720 1367 5018"],
    ["d", "PHONE_NUMBER", "+48 504 394 573"],
    ["d", "PHONE_NUMBER", "504-394-573"],
    ["d", "PERSON_NAME", "Jan Kowalski"],
    ["d", "EMAIL_ADDRESS", "jan.kowalski@gmail.com"],
    ["d", "EMAIL_ADDRESS", "biuro@alfalogistics.pl"],
    ["d", "ORGANIZATION_NAME", "Alfa Logistics sp. z o.o."],
    ["d", "ORGANIZATION_NAME", "ALFA LOGISTICS SP. Z O.O."],
    ["d", "POSTAL_ADDRESS", "ul. Leśna 72, 80-731 Gdańsk"],
    ["d", "POSTAL_ADDRESS", "ul. Leśnej 72 w Gdańsku"],
    ["d", "LOCATION", "Warszawie"],
    ["d", "URL", "https://www.alfalogistics.pl"],
    ["d", "DOCUMENT_REFERENCE", "FV/2023/05/012"],
    ["d", "VEHICLE_IDENTIFIER", "WPI 52718"],
    ["d", "IP_ADDRESS", "83.24.117.92"],
  ]);
  const reg = new PseudonymRegistry({ projectSecret: "fmt" });
  reg.registerReal(ents);
  const R = (t: string) => reg.render(byText(t), t);
  it("NIP keeps layout and the PL prefix; both layouts carry the same digits", () => {
    const a = R("677-372-29-16"),
      b = R("PL6773722916");
    expect(a).toMatch(/^\d{3}-\d{3}-\d{2}-\d{2}$/);
    expect(CK.nipValid(a.replace(/-/g, ""))).toBe(true);
    expect(b).toBe("PL" + a.replace(/-/g, ""));
  });
  it("IBAN with and without country code", () => {
    const a = R("PL27 1059 4551 4242 9720 1367 5018"),
      b = R("27 1059 4551 4242 9720 1367 5018");
    expect(a).toMatch(/^PL\d{2}( \d{4}){6}$/);
    expect(b).toBe(a.slice(2));
    expect(CK.ibanValid(a)).toBe(true);
  });
  it("phone keeps country code and separators", () => {
    const a = R("+48 504 394 573"),
      b = R("504-394-573");
    expect(a).toMatch(/^\+48 \d{3} \d{3} \d{3}$/);
    expect(b).toBe(a.slice(4).replace(/ /g, "-"));
    expect(renderPhone("123456789", "(58) 466-58-93")).toBe("(12) 345-67-89");
  });
  it("e-mail built from the owner's surrogate; role mailbox kept; placeholder domains", () => {
    const person = reg
      .pseudonym(byText("Jan Kowalski"))
      .toLowerCase()
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .replace(/ł/g, "l")
      .split(" ");
    expect(R("jan.kowalski@gmail.com")).toBe(`${person[0]}.${person[1]}@example.com`);
    expect(R("biuro@alfalogistics.pl")).toMatch(/^biuro@[a-z0-9-]+\.example\.com$/);
  });
  it("organization keeps legal form and casing; URL host follows the org", () => {
    const a = R("Alfa Logistics sp. z o.o."),
      b = R("ALFA LOGISTICS SP. Z O.O.");
    expect(a).toMatch(/ Logistics sp\. z o\.o\.$/);
    expect(b).toBe(a.toUpperCase());
    const slug = a
      .replace(/ sp\. z o\.o\.$/, "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
    expect(R("https://www.alfalogistics.pl")).toBe(`https://www.${slug}.example.com`);
  });
  it("address and city keep grammatical case", () => {
    const nom = R("ul. Leśna 72, 80-731 Gdańsk"),
      loc = R("ul. Leśnej 72 w Gdańsku");
    expect(nom).toMatch(/^ul\. .+ \d+, \d{2}-\d{3} .+$/);
    const city = nom.replace(/^.*\d{2}-\d{3} /, "");
    expect(loc).toMatch(/^ul\. .+ \d+ we? \S+/);
    expect(loc.startsWith(nom.split(",")[0])).toBe(true);
    expect(loc).not.toContain(city === "Łódź" ? "Łódź" : city); // locative differs from nominative (or Łodzi)
    expect(R("Warszawie")).toMatch(/(ie|iu|u|ach|i|y)$/);
  });
  it("references keep prefix and year, plates keep the region letter, IPs are documentation addresses", () => {
    expect(R("FV/2023/05/012")).toMatch(/^FV\/2023\/\d{2}\/\d{3}$/);
    expect(R("WPI 52718")).toMatch(/^W[A-Z]{2} \d{5}$/);
    expect(R("83.24.117.92")).toMatch(/^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d+$/);
    expect(renderIdLike("XVIGC8432/66", "XVI GC 1234/23")).toBe("XVI GC 8432/66");
  });
  it("registry state round-trips", () => {
    const reg2 = new PseudonymRegistry({ projectSecret: "other-secret" });
    reg2.importState(JSON.parse(JSON.stringify(reg.exportState())));
    for (const e of ents) expect(reg2.pseudonym(e)).toBe(reg.pseudonym(e));
  });
});
