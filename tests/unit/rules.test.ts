import { describe, expect, it } from "vitest";
import {
  checkEuVat,
  detectRules,
  findLegalCitations,
  findNonPersonalRanges,
  findPublicBodies,
  isValidDeVat,
  isValidGbVat,
  isValidIban,
  isValidKw,
  isValidNip,
  isValidNrb,
  isValidPesel,
  isValidPlIdCard,
  isValidPlPassport,
  isValidRegon,
  luhn,
  mergeSpans,
  type RuleId,
  type RuleSpan,
} from "../../src/core/detect/rules";
import type { PiiLabel, Span } from "../../src/core/types";

/** All rule detections of `text` as [matched text, label, rule]. */
const det = (text: string): Array<[string, PiiLabel, RuleId]> =>
  detectRules(text).map((s) => [s.text, s.label, s.rule]);
/** The single detection whose text equals `t` (or undefined). */
const find = (text: string, t: string): RuleSpan | undefined => detectRules(text).find((s) => s.text === t);
const span = (text: string, sub: string, label: PiiLabel, from = 0): Span => {
  const start = text.indexOf(sub, from);
  if (start < 0) throw new Error(`${sub} not in text`);
  return { start, end: start + sub.length, label, text: sub };
};

describe("validators", () => {
  it("PESEL: checksum and birth date", () => {
    expect(isValidPesel("44051401359")).toBe(true);
    expect(isValidPesel("02210112348")).toBe(true); // 2002-01-01 (month + 20)
    expect(isValidPesel("44051401358")).toBe(false); // checksum
    expect(isValidPesel("90023001236")).toBe(false); // 30 February
    expect(isValidPesel("90130101234")).toBe(false); // month 13
    expect(isValidPesel("4405140135")).toBe(false); // 10 digits
  });
  it("NIP: mod 11, separators and PL prefix", () => {
    expect(isValidNip("5250001233")).toBe(true);
    expect(isValidNip("525-000-12-33")).toBe(true);
    expect(isValidNip("PL5250001233")).toBe(true);
    expect(isValidNip("5250001234")).toBe(false);
    expect(isValidNip("123456789")).toBe(false);
  });
  it("REGON 9/14", () => {
    expect(isValidRegon("123456785")).toBe(true);
    expect(isValidRegon("123456786")).toBe(false);
    expect(isValidRegon("12345678512347")).toBe(true);
    expect(isValidRegon("12345678512348")).toBe(false);
    expect(isValidRegon("12345678612347")).toBe(false); // 14-digit with an invalid 9-digit base
  });
  it("IBAN: mod 97 + country length (EU sample)", () => {
    for (const v of [
      "DE89370400440532013000",
      "GB29NWBK60161331926819",
      "FR1420041010050500013M02606",
      "NL91ABNA0417164300",
      "PL61 1090 1014 0000 0712 1981 2874",
      "AT611904300234573201",
      "ES9121000418450200051332",
      "IT60X0542811101000000123456",
      "CZ6508000000192000145399",
      "BE68539007547034",
    ])
      expect(isValidIban(v)).toBe(true);
    expect(isValidIban("DE89370400440532013001")).toBe(false); // checksum
    expect(isValidIban("DE8937040044053201300")).toBe(false); // DE must have 22 chars
    expect(isValidNrb("61 1090 1014 0000 0712 1981 2874")).toBe(true);
    expect(isValidNrb("61 1090 1014 0000 0712 1981 2875")).toBe(false);
  });
  it("ID card / passport / Luhn / KW / VAT", () => {
    expect(isValidPlIdCard("ABA300000")).toBe(true);
    expect(isValidPlIdCard("DPM 492076")).toBe(true);
    expect(isValidPlIdCard("ABA400000")).toBe(false);
    expect(isValidPlPassport("AA1123456")).toBe(true);
    expect(isValidPlPassport("AA2123456")).toBe(false);
    expect(luhn("4111111111111111")).toBe(true);
    expect(luhn("4111111111111112")).toBe(false);
    expect(isValidKw("WA1M/00012345/1")).toBe(true);
    expect(isValidKw("WA1M/00012345/2")).toBe(false);
    expect(isValidKw("WA1Q/00012345/1")).toBe(false); // Q is not in the KW letter table
    expect(isValidDeVat("DE136695976")).toBe(true);
    expect(isValidDeVat("DE136695977")).toBe(false);
    expect(isValidGbVat("GB980780684")).toBe(true);
    expect(isValidGbVat("GB980780685")).toBe(false);
    expect(checkEuVat("PL5250001233")).toEqual({ valid: true, checksum: true });
    expect(checkEuVat("FRXX123456789")).toEqual({ valid: true, checksum: false });
    expect(checkEuVat("NL123456789B01")).toEqual({ valid: true, checksum: false });
    expect(checkEuVat("NL12345678")).toBeNull();
  });
});

describe("PESEL rule", () => {
  it("valid PESEL without context", () => {
    expect(find("Jan Kowalski (44051401359) zamieszkały", "44051401359")).toMatchObject({
      label: "PERSON_IDENTIFIER",
      validated: true,
    });
  });
  it("invalid checksum only right after 'PESEL'", () => {
    expect(find("PESEL 44051401358, zamieszkały", "44051401358")).toMatchObject({
      label: "PERSON_IDENTIFIER",
      validated: false,
    });
    expect(find("numer zamówienia 44051401358", "44051401358")).toBeUndefined();
  });
  it("random 11-digit numbers and longer digit groups are ignored", () => {
    expect(det("Numer przesyłki 12345678901 nadany")).toEqual([]);
    expect(det("kod 44051401359-01")).toEqual([]);
    expect(det("440514013591")).toEqual([]);
  });
});

describe("NIP rule", () => {
  it("dashed, PL-prefixed and keyword formats", () => {
    expect(find("NIP: 525-000-12-33", "525-000-12-33")).toMatchObject({
      label: "ORGANIZATION_IDENTIFIER",
      validated: true,
    });
    expect(find("VAT ID: PL5250001233", "PL5250001233")?.label).toBe("ORGANIZATION_IDENTIFIER");
    expect(find("NIP 5250001233, REGON", "5250001233")?.label).toBe("ORGANIZATION_IDENTIFIER");
    expect(find("NIP 525 000 12 33", "525 000 12 33")?.label).toBe("ORGANIZATION_IDENTIFIER");
  });
  it("plain 10 digits need a keyword", () => {
    expect(find("zamówienie 5250001233 z magazynu", "5250001233")).toBeUndefined();
  });
  it("invalid checksum only right after 'NIP'", () => {
    expect(find("Nabywca NIP: 525-000-12-34", "525-000-12-34")).toMatchObject({ validated: false });
    expect(find("tel. 525-000-12-34", "525-000-12-34")).toBeUndefined();
  });
  it("the NIP inside a KSeF number is not a separate NIP", () => {
    const t = "Numer KSeF: 5250001233-20250206-5332F951553-46";
    expect(det(t)).toEqual([["5250001233-20250206-5332F951553-46", "DOCUMENT_REFERENCE", "ksef"]]);
  });
});

describe("REGON / KRS rules", () => {
  it("9-digit REGON needs the keyword, 14-digit does not", () => {
    expect(find("REGON: 123456785", "123456785")?.label).toBe("ORGANIZATION_IDENTIFIER");
    expect(find("zadzwoń 123456785", "123456785")).toBeUndefined();
    expect(find("numer 12345678512347 w rejestrze", "12345678512347")?.label).toBe("ORGANIZATION_IDENTIFIER");
  });
  it("KRS: keyword or zero padding", () => {
    expect(find("pod numerem KRS 0000438802, NIP", "0000438802")?.label).toBe("ORGANIZATION_IDENTIFIER");
    expect(find("(0000438802)", "0000438802")?.label).toBe("ORGANIZATION_IDENTIFIER");
    expect(find("numer 1234567890 w bazie", "1234567890")).toBeUndefined();
  });
});

describe("IBAN / NRB rules", () => {
  it("spaced and unspaced IBANs from EU countries", () => {
    expect(find("rachunek PL61 1090 1014 0000 0712 1981 2874.", "PL61 1090 1014 0000 0712 1981 2874")).toMatchObject({
      label: "BANK_ACCOUNT_IDENTIFIER",
      validated: true,
    });
    expect(find("IBAN DE89370400440532013000", "DE89370400440532013000")?.label).toBe("BANK_ACCOUNT_IDENTIFIER");
    expect(find("IBAN: GB29 NWBK 6016 1331 9268 19, BIC NWBKGB2L", "GB29 NWBK 6016 1331 9268 19")?.label).toBe(
      "BANK_ACCOUNT_IDENTIFIER",
    );
  });
  it("NRB without the PL prefix", () => {
    expect(
      find("na rachunek 61 1090 1014 0000 0712 1981 2874 w terminie", "61 1090 1014 0000 0712 1981 2874")?.label,
    ).toBe("BANK_ACCOUNT_IDENTIFIER");
  });
  it("a following upper-case word is not absorbed", () => {
    expect(find("IBAN DE89 3704 0044 0532 0130 00 BIC", "DE89 3704 0044 0532 0130 00")).toBeDefined();
  });
  it("an IBAN wrapped onto the next line (PDF text) is one span, not a VAT id + a card", () => {
    const t = "na rachunek PL61 1090 1014\n0000 0712 1981 2874 w terminie";
    expect(det(t)).toEqual([["PL61 1090 1014\n0000 0712 1981 2874", "BANK_ACCOUNT_IDENTIFIER", "iban"]]);
    expect(det("Konto: PL56 1146 2910")).toEqual([]); // 2-4-4 grouping is not a PL VAT layout
  });
  it("invalid checksum only with an account keyword", () => {
    expect(find("na rachunek PL61 1090 1014 0000 0712 1981 2875", "PL61 1090 1014 0000 0712 1981 2875")).toMatchObject({
      validated: false,
    });
    expect(find("kod PL61 1090 1014 0000 0712 1981 2875", "PL61 1090 1014 0000 0712 1981 2875")).toBeUndefined();
  });
});

describe("ID card / passport / driving licence / IMEI", () => {
  it("ID card with checksum, without keyword", () => {
    expect(find("legitymujący się DPM 492076,", "DPM 492076")).toMatchObject({
      label: "DOCUMENT_IDENTIFIER",
      validated: true,
    });
    expect(find("ABA300000", "ABA300000")?.validated).toBe(true);
  });
  it("ID card failing checksum only after keyword; currency codes never", () => {
    expect(find("dowód osobisty ABA400000", "ABA400000")?.validated).toBe(false);
    expect(find("kod ABA400000", "ABA400000")).toBeUndefined();
    expect(det("kwota PLN 100000 i EUR 300000")).toEqual([]);
  });
  it("passport only with keyword", () => {
    expect(find("paszport nr AA1123456", "AA1123456")).toMatchObject({ label: "DOCUMENT_IDENTIFIER", validated: true });
    expect(find("produkt AA1123456", "AA1123456")).toBeUndefined();
  });
  it("driving licence and IMEI need their keywords", () => {
    expect(find("prawo jazdy kat. C+E nr 00417/19/1421,", "00417/19/1421")?.label).toBe("DOCUMENT_IDENTIFIER");
    expect(find("sprawa 00417/19/1421", "00417/19/1421")).toBeUndefined();
    expect(find("(IMEI 490154203237518)", "490154203237518")?.label).toBe("DEVICE_IDENTIFIER");
    expect(find("nr 490154203237518", "490154203237518")).toBeUndefined();
  });
});

describe("contact rules", () => {
  it("international phone numbers", () => {
    expect(find("tel. +48 783 645 451, e-mail", "+48 783 645 451")?.label).toBe("PHONE_NUMBER");
    expect(find("Tel. +49 160 58827256,", "+49 160 58827256")?.label).toBe("PHONE_NUMBER");
    expect(find("+44 20 7946 0958", "+44 20 7946 0958")?.label).toBe("PHONE_NUMBER");
    expect(find("(tel. +48 602 391 931)", "+48 602 391 931")?.label).toBe("PHONE_NUMBER");
  });
  it("Polish national numbers; amounts are not phones", () => {
    expect(find("tel. 530 016 732.", "530 016 732")?.label).toBe("PHONE_NUMBER");
    expect(find("(58) 466-58-93", "(58) 466-58-93")?.label).toBe("PHONE_NUMBER");
    expect(find("tel. 530016732", "530016732")?.label).toBe("PHONE_NUMBER");
    expect(det("kwota 530 016 732,00 zł")).toEqual([]);
    expect(det("kwota 530 016 732 zł")).toEqual([]);
    expect(det("razem 1 530 016 732")).toEqual([]);
    expect(det("numer 530016732")).toEqual([]);
  });
  it("e-mail and URL", () => {
    expect(det("pisz na jan.kowalski@example.pl.")).toEqual([["jan.kowalski@example.pl", "EMAIL_ADDRESS", "email"]]);
    expect(find("zob. https://www.example.pl/rodo.", "https://www.example.pl/rodo")?.label).toBe("URL");
    expect(find("www.transport-kowalski.pl", "www.transport-kowalski.pl")?.label).toBe("URL");
    expect(det("art. 471 k.c. oraz k.p.c.")).toEqual([]);
  });
  it("IP addresses; section numbers and times are not", () => {
    expect(find("z adresu IP 83.24.117.92, szczegóły", "83.24.117.92")?.label).toBe("IP_ADDRESS");
    expect(find("IP 10.0.0.1", "10.0.0.1")?.label).toBe("IP_ADDRESS");
    expect(det("zgodnie z pkt 1.2.3.4 umowy")).toEqual([]);
    expect(find("host 2001:db8::8a2e:370:7334 odpowiada", "2001:db8::8a2e:370:7334")?.label).toBe("IP_ADDRESS");
    expect(det("o godz. 10:15:30")).toEqual([]);
  });
  it("payment card: Luhn + issuer prefix; plain digit runs need a keyword", () => {
    expect(find("z karty 4399 7906 2503 0660.", "4399 7906 2503 0660")?.label).toBe("PAYMENT_CARD");
    expect(det("4111 1111 1111 1112")).toEqual([]);
    expect(find("karta 4111111111111111", "4111111111111111")?.label).toBe("PAYMENT_CARD");
    expect(find("zamówienie 4111111111111111", "4111111111111111")).toBeUndefined();
  });
});

describe("company identifiers", () => {
  it("EU VAT numbers", () => {
    expect(find("USt-IdNr. DE481283784", "DE481283784")).toMatchObject({
      label: "ORGANIZATION_IDENTIFIER",
      validated: true,
    });
    expect(find("VAT Reg. No. GB473 5828 16\tAttn", "GB473 5828 16")?.label).toBe("ORGANIZATION_IDENTIFIER");
    expect(find("UID: ATU12345678", "ATU12345678")?.validated).toBe(false);
    expect(find("FRXX123456789", "FRXX123456789")).toBeUndefined(); // no checksum, no keyword
    expect(find("DE481283785", "DE481283785")).toBeUndefined(); // failing checksum
  });
  it("HRB and UK company numbers", () => {
    expect(find("Amtsgericht Hamburg HRB 96800 B ·", "HRB 96800 B")?.label).toBe("ORGANIZATION_IDENTIFIER");
    expect(find("Company No. 10886413\tVAT", "10886413")?.label).toBe("ORGANIZATION_IDENTIFIER");
    expect(find("order 10886413", "10886413")).toBeUndefined();
  });
});

describe("vehicle plates", () => {
  it("need a vehicle keyword (or follow another plate)", () => {
    const t = "ciągnik siodłowy o numerze rejestracyjnym WPI 52718 wraz z naczepą WPI 9N274.";
    expect(det(t)).toEqual([
      ["WPI 52718", "VEHICLE_IDENTIFIER", "plate"],
      ["WPI 9N274", "VEHICLE_IDENTIFIER", "plate"],
    ]);
    expect(det("Rejestracja pojazdu: WPI 52718 / WPI 9N274").map((d) => d[0])).toEqual(["WPI 52718", "WPI 9N274"]);
    expect(det("Kontakt: WPI 52718")).toEqual([]);
    expect(det("samochód za PLN 12345")).toEqual([]);
  });
});

describe("document references", () => {
  it("land register (KW)", () => {
    expect(find("księga wieczysta nr WA1M/00012345/1.", "WA1M/00012345/1")).toMatchObject({
      label: "DOCUMENT_REFERENCE",
      validated: true,
    });
    expect(find("KW nr WA1M/00012345/2", "WA1M/00012345/2")?.validated).toBe(false);
    expect(find("kod WA1M/00012345/2", "WA1M/00012345/2")).toBeUndefined();
  });
  it("own case signatures need 'sygn.'-style context; case-law citations are left alone", () => {
    expect(find("Sygn. akt XVI GC 1234/23\nWYROK", "XVI GC 1234/23")?.label).toBe("DOCUMENT_REFERENCE");
    expect(find("w sprawie o sygn. akt II AKa 12/24", "II AKa 12/24")?.label).toBe("DOCUMENT_REFERENCE");
    expect(find("sygn. I C 1234/23", "I C 1234/23")?.label).toBe("DOCUMENT_REFERENCE");
    expect(find("Az.: 12 O 345/21", "12 O 345/21")?.label).toBe("DOCUMENT_REFERENCE");
    expect(det("wyrok Sądu Najwyższego z dnia 26 maja 2017 r., I CSK 470/16")).toEqual([]);
  });
  it("invoice numbers by prefix", () => {
    expect(find("faktury FV/2025/03/001 i", "FV/2025/03/001")?.label).toBe("DOCUMENT_REFERENCE");
    expect(find("Invoice INV-2025-0042", "INV-2025-0042")?.label).toBe("DOCUMENT_REFERENCE");
    expect(find("protokół PO/1/2019", "PO/1/2019")?.label).toBe("DOCUMENT_REFERENCE");
    expect(det("FV/A/B")).toEqual([]);
  });
  it("document numbers after a document noun", () => {
    expect(find("na podstawie umowy nr 17/2023 z dnia 2 stycznia 2023 r.", "17/2023")?.label).toBe(
      "DOCUMENT_REFERENCE",
    );
    expect(find("Rechnung Nr. NW-2025-0412\n", "NW-2025-0412")?.label).toBe("DOCUMENT_REFERENCE");
    expect(find("polisa nr 907312055841.", "907312055841")?.label).toBe("DOCUMENT_REFERENCE");
    expect(find("Kundennummer: K-40217\n", "K-40217")?.label).toBe("DOCUMENT_REFERENCE");
    expect(find("PO number: TX-PO-2025-114\n", "TX-PO-2025-114")?.label).toBe("DOCUMENT_REFERENCE");
    expect(det("faktury nr 12.03.2024")).toEqual([]); // a date, not a number
    expect(det("umowy nr 5")).toEqual([]);
  });
});

describe("postal addresses", () => {
  it("street + postal code + city, postal code + city, inflected street form", () => {
    expect(find("zam. ul. Długa 5, 00-238 Warszawa.", "ul. Długa 5, 00-238 Warszawa")?.label).toBe("POSTAL_ADDRESS");
    expect(find("ul. 3 Maja 16/50, 03-218 Warszawa", "ul. 3 Maja 16/50, 03-218 Warszawa")).toBeDefined();
    expect(find("siedziba: 05-500 Piaseczno", "05-500 Piaseczno")).toBeDefined();
    expect(find("przy ul. Długiej 5 w Warszawie.", "ul. Długiej 5 w Warszawie")).toBeDefined();
    expect(find("ul. Sosnowej 43 we Wrocławiu", "ul. Sosnowej 43 we Wrocławiu")).toBeDefined();
  });
  it("a company name in front of a street without prefix is not absorbed", () => {
    expect(find("Alfa Logistics Długa 96, 02-211 Warszawa", "02-211 Warszawa")).toBeDefined();
    expect(
      find("właściciel: Jan Kowalski ul. Długa 96, 02-211 Warszawa", "ul. Długa 96, 02-211 Warszawa"),
    ).toBeDefined();
    expect(find("Nabywca:\nDługa 96, 02-211 Warszawa", "Długa 96, 02-211 Warszawa")).toBeDefined();
  });
  it("court addresses are public", () => {
    const t =
      "Sąd Rejonowy dla m.st. Warszawy w Warszawie\nXVI Wydział Gospodarczy\nul. Czerniakowska 100A, 00-454 Warszawa\n";
    expect(det(t)).toEqual([]);
  });
});

describe("findPublicBodies", () => {
  const found = (t: string): string[] => findPublicBodies(t).map(([a, b]) => t.slice(a, b));
  it("courts, registers and offices", () => {
    expect(found("Sąd Rejonowy dla m.st. Warszawy w Warszawie, XVI Wydział Gospodarczy")[0]).toBe(
      "Sąd Rejonowy dla m.st. Warszawy w Warszawie, XVI Wydział Gospodarczy",
    );
    expect(found("przed Sądem Okręgowym w Poznaniu")).toEqual(["Sądem Okręgowym w Poznaniu"]);
    expect(found("Amtsgericht Hamburg HRB 96800 B")).toEqual(["Amtsgericht Hamburg"]);
    expect(found("wpisana do Krajowego Rejestru Sądowego")).toEqual(["Krajowego Rejestru Sądowego"]);
    expect(found("Jan Kowalski, Alfa Logistics sp. z o.o.")).toEqual([]);
  });
  it("mergeSpans drops model organisation/location spans inside a court name but never person names", () => {
    const t = "Sąd Okręgowy w Poznaniu, SSO Barbara Wysocka";
    const model = [
      span(t, "Sąd Okręgowy", "ORGANIZATION_NAME"),
      span(t, "Poznaniu", "LOCATION"),
      span(t, "SSO", "CRIMINAL_OFFENCE_DATA"),
      span(t, "Barbara Wysocka", "PERSON_NAME"),
    ];
    const out = mergeSpans(model, [], { suppress: findNonPersonalRanges(t) });
    expect(out.map((s) => [s.text, s.label])).toEqual([["Barbara Wysocka", "PERSON_NAME"]]);
  });
});

describe("findLegalCitations", () => {
  const cited = (t: string): string[] => findLegalCitations(t).map(([a, b]) => t.slice(a, b));
  it("statutes, Dz.U., EU law, German norms", () => {
    expect(cited("zgodnie z art. 471 k.c. oraz art. 98 § 1¹ k.p.c.")).toEqual(["art. 471 k.c.", "art. 98 § 1¹ k.p.c."]);
    expect(cited("(t.j. Dz.U. z 2020 r. poz. 8)")).toEqual(["Dz.U. z 2020 r. poz. 8"]);
    expect(cited("ustawy z dnia 23 kwietnia 1964 r. – Kodeks cywilny")[0]).toBe("ustawy z dnia 23 kwietnia 1964 r.");
    expect(
      cited("rozporządzenia Parlamentu Europejskiego i Rady (UE) 2016/679 z dnia 27 kwietnia 2016 r.").join("|"),
    ).toContain("2016/679");
    expect(cited("§ 288 Abs. 2 BGB")).toEqual(["§ 288 Abs. 2 BGB"]);
  });
  it("case law including the signature", () => {
    const t = "por. wyrok Sądu Najwyższego z dnia 26 maja 2017 r., I CSK 470/16.";
    expect(cited(t)).toEqual(["wyrok Sądu Najwyższego z dnia 26 maja 2017 r., I CSK 470/16"]);
  });
  it("leaves ordinary dates and names alone", () => {
    expect(cited("Jan Kowalski w dniu 14 marca 2024 r. zapłacił")).toEqual([]);
  });
});

describe("mergeSpans", () => {
  it("union when nothing overlaps", () => {
    const t = "Jan Kowalski, PESEL 44051401359";
    const out = mergeSpans([span(t, "Jan Kowalski", "PERSON_NAME")], detectRules(t));
    expect(out.map((s) => [s.text, s.label])).toEqual([
      ["Jan Kowalski", "PERSON_NAME"],
      ["44051401359", "PERSON_IDENTIFIER"],
    ]);
  });
  it("a checksum-validated rule overrides the model's label and extent", () => {
    const t = "NIP 525-000-12-33, REGON 123456785";
    const model = [span(t, "NIP 525-000-12-33", "PERSON_IDENTIFIER")];
    const out = mergeSpans(model, detectRules(t));
    expect(out.map((s) => [s.text, s.label])).toEqual([
      ["525-000-12-33", "ORGANIZATION_IDENTIFIER"],
      ["123456785", "ORGANIZATION_IDENTIFIER"],
    ]);
  });
  it("model names win over unvalidated rule spans", () => {
    const t = "Kontakt: Warszawa Główna 12";
    const model = [span(t, "Warszawa Główna", "ORGANIZATION_NAME")];
    const rules: RuleSpan[] = [
      { ...span(t, "Warszawa Główna 12", "POSTAL_ADDRESS"), score: 1, rule: "postal-address", validated: false },
    ];
    const out = mergeSpans(model, rules);
    expect(out[0]).toMatchObject({ text: "Warszawa Główna", label: "ORGANIZATION_NAME" });
  });
  it("same label group: partial overlaps become the union", () => {
    const t = "zam. ul. Długa 5, 00-238 Warszawa.";
    const out = mergeSpans([span(t, "ul. Długa 5", "POSTAL_ADDRESS")], detectRules(t));
    expect(out.map((s) => [s.text, s.label])).toEqual([["ul. Długa 5, 00-238 Warszawa", "POSTAL_ADDRESS"]]);
    const t2 = "IBAN PL61 1090 1014 0000 0712 1981 2874";
    const out2 = mergeSpans([span(t2, "PL61 1090 1014", "BANK_ACCOUNT_IDENTIFIER")], detectRules(t2));
    expect(out2.map((s) => s.text)).toEqual(["PL61 1090 1014 0000 0712 1981 2874"]);
  });
  it("an unvalidated rule beats a generic model label", () => {
    const t = "na podstawie umowy nr 17/2023 z dnia";
    const out = mergeSpans([span(t, "17/2023", "DATE_TIME")], detectRules(t));
    expect(out.map((s) => [s.text, s.label])).toEqual([["17/2023", "DOCUMENT_REFERENCE"]]);
  });
  it("a model ID span covering rule IDs of the same group keeps its extent and takes the rule's label", () => {
    const t = "pojazdu WPI 52718/WPI 9N274 w magazynie";
    const out = mergeSpans([span(t, "WPI 52718/WPI 9N274", "PERSON_IDENTIFIER")], detectRules(t));
    expect(out.map((s) => [s.text, s.label])).toEqual([["WPI 52718/WPI 9N274", "VEHICLE_IDENTIFIER"]]);
  });
  it("a validated rule splits a model span that glued two identifiers", () => {
    const t = "PESEL 44051401359 44051401359";
    const out = mergeSpans([span(t, "44051401359 44051401359", "PERSON_IDENTIFIER")], detectRules(t));
    expect(out.map((s) => s.text)).toEqual(["44051401359", "44051401359"]);
  });
  it("model remainders outside a validated rule span survive when they hold >= 3 letters/digits", () => {
    const t = "Jan Kowalski 44051401359";
    const out = mergeSpans([span(t, "Jan Kowalski 44051401359", "PERSON_NAME")], detectRules(t));
    // validated rule spans (authority 4) beat even names (3); the name keeps its remainder outside the PESEL
    expect(out.map((s) => [s.text, s.label])).toEqual([
      ["Jan Kowalski", "PERSON_NAME"],
      ["44051401359", "PERSON_IDENTIFIER"],
    ]);
  });
  it("suppression drops model spans inside legal citations but keeps names", () => {
    const t = "Jan Kowalski powołał art. 471 k.c. i ustawy z dnia 23 kwietnia 1964 r. – Kodeks cywilny";
    const model = [
      span(t, "Jan Kowalski", "PERSON_NAME"),
      span(t, "23 kwietnia 1964 r.", "DATE_TIME"),
      span(t, "471", "DOCUMENT_REFERENCE"),
    ];
    const out = mergeSpans(model, detectRules(t), { suppress: findLegalCitations(t) });
    expect(out.map((s) => s.text)).toEqual(["Jan Kowalski"]);
  });
  it("role words are trimmed from names and role-only spans are dropped", () => {
    const t = "Świadek Monika Olszewska zeznała. Świadek potwierdził.";
    const model = [span(t, "Świadek Monika Olszewska", "PERSON_NAME"), span(t, "Świadek", "PERSON_NAME", 30)];
    expect(mergeSpans(model, []).map((s) => s.text)).toEqual(["Monika Olszewska"]);
  });
  it("a rule address absorbs the model's address + location pieces", () => {
    const t = "przy ul. Ogrodowej 126A/32 w Warszawie.";
    const model = [span(t, "ul. Ogrodowej 126A/32", "POSTAL_ADDRESS"), span(t, "Warszawie", "LOCATION")];
    expect(mergeSpans(model, detectRules(t)).map((s) => [s.text, s.label])).toEqual([
      ["ul. Ogrodowej 126A/32 w Warszawie", "POSTAL_ADDRESS"],
    ]);
  });
  it("output is sorted and non-overlapping", () => {
    const t = "Sygn. akt XVI GC 1234/23, NIP 525-000-12-33, tel. +48 783 645 451, jan@example.pl";
    const model = [
      span(t, "XVI GC 1234/23, NIP", "DOCUMENT_REFERENCE"),
      span(t, "+48 783", "PHONE_NUMBER"),
      span(t, "jan@example.pl", "EMAIL_ADDRESS"),
    ];
    const out = mergeSpans(model, detectRules(t));
    for (let i = 1; i < out.length; i++) expect(out[i].start).toBeGreaterThanOrEqual(out[i - 1].end);
    for (const s of out) expect(t.slice(s.start, s.end)).toBe(s.text);
  });
});

describe("performance", () => {
  it("scans 1 MB of legal text in well under a second per 100k chars", () => {
    const block =
      "Sąd Okręgowy w Warszawie, sygn. akt XVI GC 1234/23. Jan Kowalski (PESEL 44051401359), ul. Długa 5, 00-238 Warszawa, tel. +48 783 645 451, " +
      "NIP 525-000-12-33, rachunek PL61 1090 1014 0000 0712 1981 2874, kwota 12 345,67 zł, art. 471 k.c., faktura FV/2025/03/001.\n";
    const text = block.repeat(Math.ceil(1_000_000 / block.length));
    const t0 = performance.now();
    const spans = detectRules(text);
    findLegalCitations(text);
    const ms = performance.now() - t0;
    expect(spans.length).toBeGreaterThan(1000);
    expect(ms).toBeLessThan(10_000);
  }, 30_000);
});
