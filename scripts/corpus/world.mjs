// The "world": recurring entities (people, companies, addresses, ids) + value helpers (dates, amounts).

import * as ID from "./ids.mjs";
import { M } from "./model.mjs";
import {
  CITIES,
  DE_MONTHS,
  DE_PERSONS,
  EN_MONTHS,
  EN_PERSONS,
  FOREIGN_ORGS,
  PL_MONTHS_GEN,
  PL_ORGS,
  PL_PERSONS,
  STREETS,
} from "./names.mjs";

const pad2 = (n) => String(n).padStart(2, "0");

export class City {
  constructor(world, key) {
    this.key = key;
    this.c = CITIES[key];
    this.ent = world.reg.get("L", key, "LOCATION", this.c.nom, { kind: "city" });
  }
  get nameNom() {
    return this.c.nom;
  }
  m(form, opts) {
    return new M(this.ent, this.c[form], opts);
  }
  nom(o) {
    return this.m("nom", o);
  }
  gen(o) {
    return this.m("gen", o);
  }
  loc(o) {
    return this.m("loc", o);
  }
  ins(o) {
    return this.m("ins", o);
  }
  /** preposition + locative, preposition outside the mention: ["w ", M("Warszawie")] */
  inLoc(o) {
    return [this.c.prep + " ", this.loc(o)];
  }
  zip(rng) {
    const z = rng.pick(this.c.zip);
    return z.length === 6 ? z : `${z}-${rng.digits(3)}`;
  }
}

export class Address {
  constructor(world, rng, key, cityKey, opts = {}) {
    this.city = world.city(cityKey);
    const st = opts.street ?? rng.pick(STREETS);
    this.street = st;
    this.num =
      opts.num ??
      `${rng.int(1, 140)}${rng.chance(0.15) ? rng.pick(["A", "B", "C"]) : ""}${rng.chance(0.5) ? "/" + rng.int(1, 60) : ""}`;
    this.zip = opts.zip ?? this.city.zip(rng);
    this.prefix = opts.prefix ?? (st[0].startsWith("Al.") ? "" : "ul. ");
    this.ent = world.reg.get("A", key, "POSTAL_ADDRESS", this.fNom(), { kind: "address", city: this.city.c.nom });
  }
  fNom() {
    return `${this.prefix}${this.street[0]} ${this.num}, ${this.zip} ${this.city.c.nom}`;
  }
  /** "ul. Długa 5/3, 00-238 Warszawa" */
  nom(o) {
    return new M(this.ent, this.fNom(), o);
  }
  /** "ul. Długiej 5/3 w Warszawie" (after "przy"/"zamieszkały przy") */
  przy(o) {
    return new M(this.ent, `${this.prefix}${this.street[1]} ${this.num} ${this.city.c.prep} ${this.city.c.loc}`, o);
  }
  /** "ul. Długiej 5/3, 00-238 Warszawa" */
  przyZip(o) {
    return new M(this.ent, `${this.prefix}${this.street[1]} ${this.num}, ${this.zip} ${this.city.c.nom}`, o);
  }
  /** two-line block form "ul. Długa 5/3\n00-238 Warszawa" (single mention spanning the line break) */
  lines(o) {
    return new M(this.ent, `${this.prefix}${this.street[0]} ${this.num}\n${this.zip} ${this.city.c.nom}`, o);
  }
  upper(o) {
    return new M(this.ent, this.fNom().toUpperCase(), o);
  }
}

export class ForeignAddress {
  constructor(world, key, text, cityName) {
    this.text = text;
    this.ent = world.reg.get("A", key, "POSTAL_ADDRESS", text, { kind: "address", city: cityName });
    this.cityEnt = world.reg.get("L", "x-" + cityName, "LOCATION", cityName, { kind: "city" });
  }
  nom(o) {
    return new M(this.ent, this.text, o);
  }
  lines(o) {
    return new M(this.ent, this.text.replace(/, /, "\n"), o);
  }
  cityM(o) {
    return new M(this.cityEnt, this.cityEnt.canonical, o);
  }
}

export class Person {
  constructor(world, rng, d) {
    this.world = world;
    this.d = d;
    this.gender = d.gender;
    this.lang = d.lang ?? "pl";
    const firstArr = Array.isArray(d.first) ? d.first : [d.first, d.first, d.first, d.first, d.first, d.first];
    const lastArr = Array.isArray(d.last) ? d.last : [d.last, d.last, d.last, d.last, d.last, d.last];
    this.F = firstArr;
    this.L = lastArr;
    this.ent = world.reg.get("P", d.key, "PERSON_NAME", `${firstArr[0]} ${lastArr[0]}`, {
      gender: d.gender,
      kind: d.type ?? (d.minor ? "minor" : this.lang),
    });
    this.rng = rng.fork("person:" + d.key);
  }
  _m(text, o) {
    return new M(this.ent, text, o);
  }
  /** "Jana Kowalskiego" */
  full(c = 0, o) {
    return this._m(`${this.F[c]} ${this.L[c]}`, o);
  }
  /** "Kowalskiego" */
  sur(c = 0, o) {
    return this._m(this.L[c], o);
  }
  /** "Jan" */
  first(c = 0, o) {
    return this._m(this.F[c], o);
  }
  /** "J. Kowalskiego" */
  init(c = 0, o) {
    return this._m(`${this.F[0][0]}. ${this.L[c]}`, o);
  }
  /** "Jan K." / "Jana K." */
  abbr(c = 0, o) {
    return this._m(`${this.F[c]} ${this.L[0][0]}.`, o);
  }
  /** "JAN KOWALSKI" */
  upper(o) {
    return this._m(`${this.F[0]} ${this.L[0]}`.toUpperCase(), o);
  }
  /** "Kowalski Jan" (lists, registers) */
  rev(o) {
    return this._m(`${this.L[0]} ${this.F[0]}`, o);
  }
  /** "KOWALSKI Jan" */
  revUpper(o) {
    return this._m(`${this.L[0].toUpperCase()} ${this.F[0]}`, o);
  }
  /** Pan/Pani + surname in case c: returns ["Pana ", M("Kowalskiego")] (honorific outside the mention). */
  pan(c = 0, o) {
    const m = ["Pan", "Pana", "Panu", "Pana", "Panem", "Panu"],
      f = ["Pani", "Pani", "Pani", "Panią", "Panią", "Pani"];
    return [(this.gender === "m" ? m : f)[c] + " ", this.sur(c, o)];
  }
  get canonical() {
    return this.ent.canonical;
  }

  // ----- personal data (lazily created, stable per person) -----
  get birth() {
    if (!this._birth) {
      const r = this.rng.fork("dob");
      this._birth = { y: r.int(1952, 1999), m: r.int(1, 12), d: r.int(1, 28) };
    }
    return this._birth;
  }
  dob(fmt = "num", o) {
    const b = this.birth;
    const iso = `${b.y}-${pad2(b.m)}-${pad2(b.d)}`;
    const ent = this.world.reg.get("D", "dob:" + this.d.key, "DATE_OF_BIRTH", iso, { owner: this.ent.entityId });
    const txt =
      fmt === "num"
        ? `${pad2(b.d)}.${pad2(b.m)}.${b.y} r.`
        : fmt === "num-nor"
          ? `${pad2(b.d)}.${pad2(b.m)}.${b.y}`
          : fmt === "long"
            ? `${b.d} ${PL_MONTHS_GEN[b.m - 1]} ${b.y} r.`
            : fmt === "en"
              ? `${b.d} ${EN_MONTHS[b.m - 1]} ${b.y}`
              : fmt === "de"
                ? `${b.d}. ${DE_MONTHS[b.m - 1]} ${b.y}`
                : iso;
    return new M(ent, txt, { label: "DATE_OF_BIRTH", ...o });
  }
  get peselValue() {
    if (!this._pesel) {
      const b = this.birth;
      this._pesel = ID.makePesel(this.rng.fork("pesel"), { year: b.y, month: b.m, day: b.d, gender: this.gender });
    }
    return this._pesel;
  }
  pesel(o) {
    const ent = this.world.reg.get("I", "pesel:" + this.d.key, "PERSON_IDENTIFIER", this.peselValue, {
      owner: this.ent.entityId,
      kind: "PESEL",
      valid: ID.isValidPesel(this.peselValue),
    });
    return new M(ent, this.peselValue, { valid: ID.isValidPesel(this.peselValue), ...o });
  }
  /** a typo'd PESEL (checksum-invalid) — separate entity, flagged valid:false */
  peselTypo(o) {
    const bad = ID.breakLastDigit(this.peselValue);
    const ent = this.world.reg.get("I", "pesel-typo:" + this.d.key, "PERSON_IDENTIFIER", bad, {
      owner: this.ent.entityId,
      kind: "PESEL",
      valid: false,
      note: "deliberate checksum error",
    });
    return new M(ent, bad, { valid: ID.isValidPesel(bad), ...o });
  }
  get idCardValue() {
    return (this._idc ??= ID.makeIdCard(this.rng.fork("idc")));
  }
  idCard(fmt = "plain", o) {
    const v = this.idCardValue;
    const ent = this.world.reg.get("I", "idc:" + this.d.key, "DOCUMENT_IDENTIFIER", v, {
      owner: this.ent.entityId,
      kind: "IDCARD",
      valid: ID.isValidIdCard(v),
    });
    return new M(ent, fmt === "spaced" ? `${v.slice(0, 3)} ${v.slice(3)}` : v, { valid: ID.isValidIdCard(v), ...o });
  }
  get emailValue() {
    if (!this._email) {
      const strip = (s) =>
        s
          .toLowerCase()
          .normalize("NFD")
          .replace(/[̀-ͯ]/g, "")
          .replace(/ł/g, "l")
          .replace(/ß/g, "ss")
          .replace(/[^a-z]/g, "");
      const dom =
        this.emailDomain ?? this.rng.pick(["poczta-prywatna.pl", "skrzynka.com.pl", "mailbox-pl.eu", "post-mail.pl"]);
      this._email =
        this.rng.pick([
          `${strip(this.F[0])}.${strip(this.L[0])}`,
          `${strip(this.F[0])[0]}.${strip(this.L[0])}`,
          `${strip(this.F[0])}${strip(this.L[0])}${this.rng.int(1, 99)}`,
        ]) +
        "@" +
        dom;
    }
    return this._email;
  }
  email(o) {
    const ent = this.world.reg.get("E", "email:" + this.d.key, "EMAIL_ADDRESS", this.emailValue, {
      owner: this.ent.entityId,
    });
    return new M(ent, this.emailValue, o);
  }
  get phoneValue() {
    return (this._phone ??=
      this.lang === "pl"
        ? `${this.rng.pick(["501", "502", "504", "506", "512", "530", "531", "601", "602", "604", "661", "691", "698", "722", "783", "791", "885"])}${this.rng.digits(6)}`
        : this.lang === "de"
          ? `1${this.rng.pick(["51", "57", "60", "70", "76"])}${this.rng.digits(8)}`
          : `7${this.rng.pick(["700", "911", "400", "723"])}${this.rng.digits(6)}`);
  }
  phone(fmt = "intl", o) {
    const v = this.phoneValue;
    const ent = this.world.reg.get("T", "phone:" + this.d.key, "PHONE_NUMBER", v, { owner: this.ent.entityId });
    let txt;
    if (this.lang === "pl")
      txt =
        fmt === "intl"
          ? `+48 ${v.slice(0, 3)} ${v.slice(3, 6)} ${v.slice(6)}`
          : fmt === "dash"
            ? `${v.slice(0, 3)}-${v.slice(3, 6)}-${v.slice(6)}`
            : `${v.slice(0, 3)} ${v.slice(3, 6)} ${v.slice(6)}`;
    else if (this.lang === "de")
      txt = fmt === "intl" ? `+49 ${v.slice(0, 3)} ${v.slice(3)}` : `0${v.slice(0, 3)} ${v.slice(3)}`;
    else txt = fmt === "intl" ? `+44 ${v.slice(0, 4)} ${v.slice(4)}` : `0${v.slice(0, 4)} ${v.slice(4)}`;
    return new M(ent, txt, o);
  }
}

export class Org {
  constructor(world, rng, d) {
    this.world = world;
    this.d = d;
    this.rng = rng.fork("org:" + d.key);
    this.lang = d.lang ?? "pl";
    this.ent = world.reg.get("O", d.key, "ORGANIZATION_NAME", this.fullText(), {
      kind: d.legal || "sole-proprietorship",
    });
  }
  fullText() {
    return this.d.legal ? `${this.d.name} ${this.d.legal}` : this.d.name;
  }
  _m(t, o) {
    return new M(this.ent, t, o);
  }
  full(o) {
    return this._m(this.fullText(), o);
  }
  cap(o) {
    return this._m(this.d.legalCap ? `${this.d.name} ${this.d.legalCap}` : this.d.name, o);
  }
  long(o) {
    return this._m(this.d.legalLong ? `${this.d.name} ${this.d.legalLong}` : this.d.name, o);
  }
  short(o) {
    return this._m(this.d.name, o);
  }
  upper(o) {
    return this._m(this.fullText().toUpperCase(), o);
  }
  /** inflected short name if declinable (Termex → Termeksu), else short name */
  decl(c = 0, o) {
    return this._m(this.d.decl ? this.d.decl[c] : this.d.name, o);
  }
  /** „Alfa Logistics” — quotes outside the mention */
  quoted(o) {
    return ["„", this.short(o), "”"];
  }
  get nipValue() {
    return (this._nip ??= ID.makeNip(this.rng.fork("nip")));
  }
  nip(fmt = "dash", o) {
    const v = this.nipValue;
    const ent = this.world.reg.get("I", "nip:" + this.d.key, "ORGANIZATION_IDENTIFIER", v, {
      owner: this.ent.entityId,
      kind: "NIP",
      valid: ID.isValidNip(v),
    });
    const txt = fmt === "dash" ? ID.fmtNipDashed(v) : fmt === "eu" ? "PL" + v : v;
    return new M(ent, txt, { valid: ID.isValidNip(v), ...o });
  }
  nipTypo(o) {
    const bad = ID.breakLastDigit(this.nipValue);
    const ent = this.world.reg.get("I", "nip-typo:" + this.d.key, "ORGANIZATION_IDENTIFIER", bad, {
      owner: this.ent.entityId,
      kind: "NIP",
      valid: false,
      note: "deliberate checksum error",
    });
    return new M(ent, ID.fmtNipDashed(bad), { valid: ID.isValidNip(bad), ...o });
  }
  get regonValue() {
    return (this._regon ??= this.rng.chance(0.5)
      ? ID.makeRegon9(this.rng.fork("regon"))
      : ID.makeRegon14(this.rng.fork("regon")));
  }
  regon(o) {
    const v = this.regonValue;
    const ent = this.world.reg.get("I", "regon:" + this.d.key, "ORGANIZATION_IDENTIFIER", v, {
      owner: this.ent.entityId,
      kind: v.length === 9 ? "REGON9" : "REGON14",
      valid: ID.isValidRegon(v),
    });
    return new M(ent, v, { valid: ID.isValidRegon(v), ...o });
  }
  get krsValue() {
    return (this._krs ??= ID.makeKrs(this.rng.fork("krs")));
  }
  krs(o) {
    const ent = this.world.reg.get("I", "krs:" + this.d.key, "ORGANIZATION_IDENTIFIER", this.krsValue, {
      owner: this.ent.entityId,
      kind: "KRS",
    });
    return new M(ent, this.krsValue, o);
  }
  get vatValue() {
    return (this._vat ??= this.lang === "de" ? ID.makeDeVat(this.rng.fork("vat")) : ID.makeGbVat(this.rng.fork("vat")));
  }
  vat(o) {
    const v = this.vatValue;
    const valid = this.lang === "de" ? ID.isValidDeVat(v) : ID.isValidGbVat(v);
    const ent = this.world.reg.get("I", "vat:" + this.d.key, "ORGANIZATION_IDENTIFIER", v, {
      owner: this.ent.entityId,
      kind: this.lang === "de" ? "DE-USTID" : "GB-VAT",
      valid,
    });
    return new M(ent, v, { valid, ...o });
  }
  companyNo(o) {
    const v = (this._cno ??=
      this.lang === "de"
        ? `HRB ${this.rng.int(10000, 199999)} B`
        : String(this.rng.int(10000000, 13999999)).padStart(8, "0"));
    const ent = this.world.reg.get("I", "cno:" + this.d.key, "ORGANIZATION_IDENTIFIER", v, {
      owner: this.ent.entityId,
      kind: this.lang === "de" ? "HRB" : "UK-CRN",
    });
    return new M(ent, v, o);
  }
  get ibanValue() {
    return (this._iban ??=
      this.d.iban ??
      (this.lang === "de"
        ? ID.makeDeIban(this.rng.fork("iban"))
        : this.lang === "en"
          ? ID.makeGbIban(this.rng.fork("iban"))
          : ID.makePlIban(this.rng.fork("iban"))));
  }
  iban(fmt = "spaced", o) {
    const v = this.ibanValue;
    const ent = this.world.reg.get("B", "iban:" + this.d.key, "BANK_ACCOUNT_IDENTIFIER", v, {
      owner: this.ent.entityId,
      kind: "IBAN",
      valid: ID.isValidIban(v),
    });
    const txt = fmt === "spaced" ? ID.fmtIban(v) : fmt === "nrb" ? ID.fmtNrb(v) : v;
    return new M(ent, txt, { valid: ID.isValidIban(v), ...o });
  }
  ibanTypo(o) {
    const bad = ID.breakLastDigit(this.ibanValue);
    const ent = this.world.reg.get("B", "iban-typo:" + this.d.key, "BANK_ACCOUNT_IDENTIFIER", bad, {
      owner: this.ent.entityId,
      kind: "IBAN",
      valid: false,
      note: "deliberate checksum error",
    });
    return new M(ent, ID.fmtIban(bad), { valid: ID.isValidIban(bad), ...o });
  }
  email(local = "biuro", o) {
    const v = `${local}@${this.d.domain}`;
    const ent = this.world.reg.get("E", `email:${this.d.key}:${local}`, "EMAIL_ADDRESS", v, {
      owner: this.ent.entityId,
    });
    return new M(ent, v, o);
  }
  www(fmt = "www", o) {
    const v = fmt === "https" ? `https://www.${this.d.domain}` : `www.${this.d.domain}`;
    const ent = this.world.reg.get("U", "www:" + this.d.key, "URL", `https://www.${this.d.domain}`, {
      owner: this.ent.entityId,
    });
    return new M(ent, v, o);
  }
  get phoneValue() {
    return (this._phone ??=
      this.lang === "pl"
        ? `${this.rng.pick(["22", "12", "58", "61", "71", "42"])}${this.rng.digits(7)}`
        : this.lang === "de"
          ? `30${this.rng.digits(7)}`
          : `20${this.rng.digits(8)}`);
  }
  phone(fmt = "intl", o) {
    const v = this.phoneValue;
    const ent = this.world.reg.get("T", "phone:" + this.d.key, "PHONE_NUMBER", v, { owner: this.ent.entityId });
    let txt;
    if (this.lang === "pl")
      txt =
        fmt === "intl"
          ? `+48 ${v.slice(0, 2)} ${v.slice(2, 5)} ${v.slice(5, 7)} ${v.slice(7)}`
          : fmt === "paren"
            ? `(${v.slice(0, 2)}) ${v.slice(2, 5)}-${v.slice(5, 7)}-${v.slice(7)}`
            : `${v.slice(0, 2)} ${v.slice(2, 5)} ${v.slice(5, 7)} ${v.slice(7)}`;
    else if (this.lang === "de") txt = `+49 30 ${v.slice(2)}`;
    else txt = `+44 20 ${v.slice(2, 6)} ${v.slice(6)}`;
    return new M(ent, txt, o);
  }
}

export class World {
  constructor(rng, reg) {
    this.rng = rng;
    this.reg = reg;
    this.cities = {};
    this.persons = {};
    this.orgs = {};
    this.addresses = {};
    for (const d of PL_PERSONS) this.persons[d.key] = new Person(this, rng, d);
    for (const d of [...EN_PERSONS, ...DE_PERSONS]) this.persons[d.key] = new Person(this, rng, d);
    for (const d of PL_ORGS) this.orgs[d.key] = new Org(this, rng, d);
    for (const d of FOREIGN_ORGS) this.orgs[d.key] = new Org(this, rng, d);
    this.orgs.alfa.d.iban = "PL61109010140000071219812874"; // the classic sample IBAN from the task brief
    const ar = rng.fork("addresses");
    for (const [k, o] of Object.entries(this.orgs))
      if (o.lang === "pl") o.address = this.address("org:" + k, o.d.city, ar);
    this.orgs.jkusl.address = null; // set below to the owner's home address
    this.orgs.nordwind.address = new ForeignAddress(this, "org:nordwind", "Am Speicher 14, 20457 Hamburg", "Hamburg");
    this.orgs.brightline.address = new ForeignAddress(
      this,
      "org:brightline",
      "41 Gresham Street, London EC2V 7HN",
      "London",
    );
    this.orgs.harbor.address = new ForeignAddress(
      this,
      "org:harbor",
      "Unit 5, 12 Albion Wharf, Manchester M1 5LN",
      "Manchester",
    );
    // home addresses of the main people
    const homes = {
      kowalski: "piaseczno",
      kowalska: "piaseczno",
      nowakp: "warszawa",
      wojcik: "pruszkow",
      zareba: "warszawa",
      wisniewska: "warszawa",
      szymanska: "warszawa",
      kaminski: "krakow",
      wozniak: "lodz",
      mazur: "lodz",
      pietrzak: "gdansk",
      jablonska: "gdansk",
      kepa: "poznan",
      zawadzki: "poznan",
      golab: "radom",
      lis: "lublin",
      sikora: "katowice",
      baran: "wroclaw",
      malinowski: "warszawa",
      olszewska: "gdynia",
      zielinska: "krakow",
      kaczmarek: "warszawa",
      dudek: "wroclaw",
      wrobel: "lublin",
      pawlak: "poznan",
    };
    for (const [k, c] of Object.entries(homes))
      this.persons[k].home = k === "kowalska" ? null : this.address("home:" + k, c, ar);
    this.persons.kowalska.home = this.persons.kowalski.home; // spouses share the address entity
    this.orgs.jkusl.address = this.persons.kowalski.home; // sole proprietorship registered at home
    this.persons.becker.home = new ForeignAddress(this, "home:becker", "Lindenstraße 27, 10969 Berlin", "Berlin");
    this.persons.bennett.home = new ForeignAddress(this, "home:bennett", "18 Marlowe Road, Bristol BS7 9LP", "Bristol");
    // e-mail domains of employees
    const emp = {
      nowakp: "alfa",
      wisniewska: "alfa",
      zareba: "alfa",
      szymanska: "kancelaria",
      jablonska: "bursztyn",
      kepa: "termex",
      zawadzki: "termex",
      wozniak: "orion",
      mazur: "orion",
      pietrzak: "bursztyn",
      becker: "nordwind",
      hoffmann: "nordwind",
      whitfield: "brightline",
      hughes: "brightline",
      carter: "harbor",
      bennett: "harbor",
      kowalski: "jkusl",
      malinowski: "mazbud",
      olszewska: "mazbud",
    };
    for (const [p, o] of Object.entries(emp)) {
      this.persons[p].emailDomain = this.orgs[o].d.domain;
      this.persons[p].org = this.orgs[o];
    }
  }
  city(key) {
    return (this.cities[key] ??= new City(this, key));
  }
  address(key, cityKey, rng = this.rng.fork("addr:" + key), opts) {
    return (this.addresses[key] ??= new Address(this, rng, key, cityKey, opts));
  }
  p(key) {
    return this.persons[key];
  }
  o(key) {
    return this.orgs[key];
  }

  // ---------- value entities ----------
  date(y, m, d, fmt = "long", o) {
    const iso = `${y}-${pad2(m)}-${pad2(d)}`;
    const ent = this.reg.get("D", "date:" + iso, "DATE_TIME", iso, {});
    const txt = {
      long: `${d} ${PL_MONTHS_GEN[m - 1]} ${y} r.`,
      "long-nor": `${d} ${PL_MONTHS_GEN[m - 1]} ${y}`,
      num: `${pad2(d)}.${pad2(m)}.${y} r.`,
      "num-nor": `${pad2(d)}.${pad2(m)}.${y}`,
      iso,
      en: `${d} ${EN_MONTHS[m - 1]} ${y}`,
      "en-us": `${EN_MONTHS[m - 1]} ${d}, ${y}`,
      de: `${d}. ${DE_MONTHS[m - 1]} ${y}`,
      "de-num": `${pad2(d)}.${pad2(m)}.${y}`,
    }[fmt];
    return new M(ent, txt, { label: "DATE_TIME", core: false, ...o });
  }
  dateObj(dt, fmt, o) {
    return this.date(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate(), fmt, o);
  }
  amount(value, fmt = "pl", o) {
    const cur = fmt.startsWith("en") ? "GBP" : fmt.startsWith("de") || fmt === "eur" ? "EUR" : "PLN";
    const key = `${cur}:${value.toFixed(2)}`;
    const ent = this.reg.get("F", key, "FINANCIAL_AMOUNT", `${value.toFixed(2)} ${cur}`, { currency: cur });
    const [i, f] = value.toFixed(2).split(".");
    const grp = (s, sep) => s.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
    const txt = {
      pl: `${grp(i, " ")},${f} zł`,
      pln: `${grp(i, " ")},${f} PLN`,
      "pl-bare": `${grp(i, " ")},${f}`,
      "pl-int": `${grp(i, " ")} zł`,
      words: plWords(value),
      en: `£${grp(i, ",")}.${f}`,
      "en-bare": `${grp(i, ",")}.${f}`,
      de: `${grp(i, ".")},${f} €`,
      "de-bare": `${grp(i, ".")},${f}`,
      eur: `${grp(i, " ")},${f} EUR`,
    }[fmt];
    return new M(ent, txt, { label: "FINANCIAL_AMOUNT", core: false, ...o });
  }
  /** free-form date expression ("marca 2022 r.", "lipcu 2023 r.") as DATE_TIME */
  dt(text, o) {
    const ent = this.reg.get("D", "dt:" + text, "DATE_TIME", text, {});
    return new M(ent, text, { label: "DATE_TIME", core: false, ...o });
  }
  ref(key, text, kind, o) {
    const ent = this.reg.get("R", key, "DOCUMENT_REFERENCE", text, { kind });
    return new M(ent, text, o);
  }
  plate(key, text, o) {
    const ent = this.reg.get("I", "plate:" + key, "VEHICLE_IDENTIFIER", text.replace(/\s/g, ""), { kind: "PLATE" });
    return new M(ent, text, o);
  }
  kw(_key, rng, o) {
    const v = ID.makeKw(rng);
    const ent = this.reg.get("R", "kw:" + v, "DOCUMENT_REFERENCE", v, { kind: "KW", valid: ID.isValidKw(v) });
    return new M(ent, v, { valid: ID.isValidKw(v), ...o });
  }
  /** arbitrary IBAN text (validity computed, may be deliberately wrong) */
  ibanM(text, o) {
    const c = text.replace(/\s/g, "");
    const valid = ID.isValidIban(c);
    const ent = this.reg.get("B", "iban:" + c, "BANK_ACCOUNT_IDENTIFIER", c, { kind: "IBAN", valid });
    return new M(ent, text, { valid, ...o });
  }
  card(_key, rng, o) {
    const v = ID.makeCard(rng);
    const ent = this.reg.get("B", "card:" + v, "PAYMENT_CARD", v, { kind: "CARD", valid: ID.luhnOk(v) });
    return new M(ent, ID.fmtCard(v), { valid: ID.luhnOk(v), ...o });
  }
  sensitive(prefix, label, text, o) {
    const ent = this.reg.get(prefix, label + ":" + text, label, text, {});
    return new M(ent, text, o);
  }
  health(text, o) {
    return this.sensitive("H", "HEALTH_DATA", text, o);
  }
  crime(text, o) {
    return this.sensitive("C", "CRIMINAL_OFFENCE_DATA", text, o);
  }
}

// ---------- Polish number → words (for "słownie") ----------
const ONES = [
  "",
  "jeden",
  "dwa",
  "trzy",
  "cztery",
  "pięć",
  "sześć",
  "siedem",
  "osiem",
  "dziewięć",
  "dziesięć",
  "jedenaście",
  "dwanaście",
  "trzynaście",
  "czternaście",
  "piętnaście",
  "szesnaście",
  "siedemnaście",
  "osiemnaście",
  "dziewiętnaście",
];
const TENS = [
  "",
  "",
  "dwadzieścia",
  "trzydzieści",
  "czterdzieści",
  "pięćdziesiąt",
  "sześćdziesiąt",
  "siedemdziesiąt",
  "osiemdziesiąt",
  "dziewięćdziesiąt",
];
const HUND = [
  "",
  "sto",
  "dwieście",
  "trzysta",
  "czterysta",
  "pięćset",
  "sześćset",
  "siedemset",
  "osiemset",
  "dziewięćset",
];
function tri(n) {
  const h = Math.floor(n / 100),
    r = n % 100;
  const w = [HUND[h]];
  if (r < 20) w.push(ONES[r]);
  else w.push(TENS[Math.floor(r / 10)], ONES[r % 10]);
  return w.filter(Boolean).join(" ");
}
function plural(n, one, few, many) {
  if (n === 1) return one;
  const u = n % 10,
    t = n % 100;
  return u >= 2 && u <= 4 && !(t >= 12 && t <= 14) ? few : many;
}
export function plWords(value) {
  const zl = Math.floor(value + 1e-9),
    gr = Math.round((value - zl) * 100);
  const mln = Math.floor(zl / 1e6),
    tys = Math.floor((zl % 1e6) / 1000),
    rest = zl % 1000;
  const parts = [];
  if (mln) parts.push(`${mln === 1 ? "jeden" : tri(mln)} ${plural(mln, "milion", "miliony", "milionów")}`);
  if (tys) parts.push(`${tys === 1 ? "" : tri(tys) + " "}${plural(tys, "tysiąc", "tysiące", "tysięcy")}`.trim());
  if (rest) parts.push(tri(rest));
  if (!parts.length) parts.push("zero");
  return `${parts.join(" ")} ${plural(zl, "złoty", "złote", "złotych")} ${String(gr).padStart(2, "0")}/100`;
}
