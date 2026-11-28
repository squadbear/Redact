// Collection "scale": the same kind of long Polish commercial judgment at 1, 3, 10, 25, 50, 100, 200, 500 pages,
// each size in PDF and DOCX (identical content & pagination). Content is assembled from many templates with
// seeded randomness; it is organised in rounds ("etapy") so any prefix contains facts, evidence, reasoning,
// tables and recurring entities. A different seed per size prevents cross-document text reuse.
import { B, H, M, P, PAGEBREAK, TABLE, t } from "../model.mjs";
import { A, D, G, I, L, N, PL_MONTHS_GEN, PL_PERSONS } from "../names.mjs";
import { Org, Person } from "../world.mjs";
import { ACTS, act, CASELAW, caselaw, court, generic, KC, KPC, ST } from "./common.mjs";

export const SCALE_PAGES = [1, 3, 10, 25, 50, 100, 200, 500];

// ---- minor persons with rule-based (safe) declension ----
const FIRST_M = [
  ["Mariusz", "Mariusza", "Mariuszowi", "Mariusza", "Mariuszem", "Mariuszu"],
  ["Dariusz", "Dariusza", "Dariuszowi", "Dariusza", "Dariuszem", "Dariuszu"],
  ["Kamil", "Kamila", "Kamilowi", "Kamila", "Kamilem", "Kamilu"],
  ["Bartosz", "Bartosza", "Bartoszowi", "Bartosza", "Bartoszem", "Bartoszu"],
  ["Sebastian", "Sebastiana", "Sebastianowi", "Sebastiana", "Sebastianem", "Sebastianie"],
  ["Henryk", "Henryka", "Henrykowi", "Henryka", "Henrykiem", "Henryku"],
  ["Zbigniew", "Zbigniewa", "Zbigniewowi", "Zbigniewa", "Zbigniewem", "Zbigniewie"],
  ["Artur", "Artura", "Arturowi", "Artura", "Arturem", "Arturze"],
  ["Jakub", "Jakuba", "Jakubowi", "Jakuba", "Jakubem", "Jakubie"],
  ["Maciej", "Macieja", "Maciejowi", "Macieja", "Maciejem", "Macieju"],
  ["Patryk", "Patryka", "Patrykowi", "Patryka", "Patrykiem", "Patryku"],
  ["Waldemar", "Waldemara", "Waldemarowi", "Waldemara", "Waldemarem", "Waldemarze"],
];
const FIRST_F = [
  ["Małgorzata", "Małgorzaty", "Małgorzacie", "Małgorzatę", "Małgorzatą", "Małgorzacie"],
  ["Elżbieta", "Elżbiety", "Elżbiecie", "Elżbietę", "Elżbietą", "Elżbiecie"],
  ["Justyna", "Justyny", "Justynie", "Justynę", "Justyną", "Justynie"],
  ["Marta", "Marty", "Marcie", "Martę", "Martą", "Marcie"],
  ["Iwona", "Iwony", "Iwonie", "Iwonę", "Iwoną", "Iwonie"],
  ["Halina", "Haliny", "Halinie", "Halinę", "Haliną", "Halinie"],
  ["Karolina", "Karoliny", "Karolinie", "Karolinę", "Karoliną", "Karolinie"],
  ["Renata", "Renaty", "Renacie", "Renatę", "Renatą", "Renacie"],
  ["Weronika", "Weroniki", "Weronice", "Weronikę", "Weroniką", "Weronice"],
  ["Urszula", "Urszuli", "Urszuli", "Urszulę", "Urszulą", "Urszuli"],
];
const SUR_ADJ = [
  "Nowicki",
  "Sadowski",
  "Górecki",
  "Czarnecki",
  "Głowacki",
  "Majewski",
  "Ostrowski",
  "Kalinowski",
  "Borkowski",
  "Tomaszewski",
  "Sokołowski",
  "Jaworski",
  "Pawłowski",
  "Dąbrowski",
  "Lewandowski",
  "Grabowski",
  "Kozłowski",
  "Jasiński",
  "Wojciechowski",
  "Wróblewski",
];
const SUR_CONS = [
  ["Kołodziej", "Kołodzieju"],
  ["Michalak", "Michalaku"],
  ["Adamczyk", "Adamczyku"],
  ["Szulc", "Szulcu"],
  ["Kubiak", "Kubiaku"],
  ["Dudziak", "Dudziaku"],
  ["Walczak", "Walczaku"],
  ["Sobczak", "Sobczaku"],
  ["Jankowiak", "Jankowiaku"],
  ["Marczak", "Marczaku"],
  ["Kaczor", "Kaczorze"],
  ["Banaś", "Banasiu"],
];
function adjDecl(s, female) {
  const stem = s.slice(0, -1); // Nowick / Sadowsk
  return female
    ? [stem + "a", stem + "iej", stem + "iej", stem + "ą", stem + "ą", stem + "iej"]
    : [s, stem + "iego", stem + "iemu", stem + "iego", stem + "im", stem + "im"];
}
function consDecl(s, loc, female) {
  if (female) return [s, s, s, s, s, s];
  const ins = /[kg]$/.test(s) ? s + "iem" : s + "em";
  const stem = s === "Banaś" ? "Banasi" : s; // ś → si before vowel
  return [s, stem + "a", stem + "owi", stem + "a", s === "Banaś" ? "Banasiem" : ins, loc];
}

const ROLES_M = [
  "kierownik budowy",
  "monter instalacji sanitarnych",
  "operator koparki",
  "inspektor nadzoru branży sanitarnej",
  "pracownik działu zakupów",
  "majster",
  "projektant instalacji",
  "kierowca",
  "elektryk",
  "geodeta",
];
const ROLES_F = [
  "specjalistka ds. zamówień",
  "księgowa",
  "asystentka zarządu",
  "projektantka",
  "inspektor BHP",
  "kierownik działu kadr",
  "specjalistka ds. rozliczeń",
  "lokatorka budynku",
];
const SITES = [
  ["Bukowa", "Bukowej"],
  ["Jesionowa", "Jesionowej"],
  ["Klonowa", "Klonowej"],
  ["Dębowa", "Dębowej"],
  ["Grabowa", "Grabowej"],
  ["Sosnowa", "Sosnowej"],
  ["Wierzbowa", "Wierzbowej"],
  ["Cisowa", "Cisowej"],
  ["Modrzewiowa", "Modrzewiowej"],
  ["Jaworowa", "Jaworowej"],
];
const SITE_CITIES = ["poznan", "poznan", "poznan", "lodz", "wroclaw", "katowice", "warszawa", "gdansk"];
const DEFECTS = [
  "nieszczelność połączeń zaprasowywanych na pionach c.w.u.",
  "zbyt niska wydajność pomp ciepła w okresie zimowym",
  "brak izolacji termicznej przewodów w szachtach",
  "uszkodzenie sterowników kaskady pomp",
  "nieprawidłowe nachylenie przewodów kanalizacyjnych",
  "hałas jednostek zewnętrznych przekraczający dopuszczalne normy",
  "brak dokumentacji powykonawczej",
  "korozja zaworów odcinających w węźle cieplnym",
  "zawilgocenie stropu nad garażem podziemnym",
  "nieprawidłowa regulacja hydrauliczna instalacji ogrzewania podłogowego",
];
const WORKS = [
  "montaż instalacji grzewczej z pompami ciepła",
  "wykonanie instalacji wodno-kanalizacyjnej",
  "montaż węzła cieplnego",
  "wykonanie instalacji wentylacji mechanicznej",
  "dostawa i montaż zasobników c.w.u.",
  "rozruch i regulacja instalacji",
  "wykonanie przyłączy kanalizacyjnych",
  "montaż instalacji fotowoltaicznej na dachu budynku",
];

function monthName(m) {
  return PL_MONTHS_GEN[m - 1];
}

export function scaleDocs(world, rng) {
  const W = world;
  const out = [];
  for (const pages of SCALE_PAGES) out.push(longJudgment(W, rng.fork("scale-" + pages), pages));
  return out;
}

function longJudgment(W, rng, targetPages) {
  const p = (k) => W.p(k),
    o = (k) => W.o(k);
  const termex = o("termex"),
    mazbud = o("mazbud"),
    hydro = o("hydro"),
    zielona = o("zielona");
  const kepa = p("kepa"),
    zaw = p("zawadzki"),
    mal = p("malinowski"),
    ols = p("olszewska"),
    sik = p("sikora"),
    gol = p("golab"),
    wro = p("wrobel"),
    lis = p("lis"),
    wys = p("wysocka"),
    dud = p("dudek");
  for (const [x, role] of [
    [wys, "judge"],
    [dud, "court-reporter"],
    [zaw, "attorney"],
    [lis, "attorney"],
    [gol, "expert"],
  ])
    x.ent.meta.role = role;
  // extra subcontractors (stable across sizes: created with fixed keys)
  const subs = [
    ["elektromont", "Elektro-Mont Pietrzyk", "sp. z o.o.", "Sp. z o.o.", "katowice", "elektromont.pl"],
    ["geopomiar", "GeoPomiar Biuro Geodezyjne Lipiński", "", "", "poznan", "geopomiar.com.pl"],
    ["wentex", "Wentex Systemy Wentylacji", "sp. z o.o.", "Sp. z o.o.", "wroclaw", "wentex.pl"],
    ["solaris", "Solaris Energia Odnawialna", "S.A.", "S.A.", "lodz", "solaris-oze.pl"],
  ].map(([key, name, legal, legalCap, city, domain]) => {
    const org =
      W.orgs[key] ?? (W.orgs[key] = new Org(W, W.rng, { key, name, legal, legalCap, legalLong: legal, city, domain }));
    org.address ??= W.address("org:" + key, city, W.rng.fork("addr:" + key));
    return org;
  });
  // minor persons (stable ids across sizes; which ones appear depends on the size)
  const mr = W.rng.fork("minor-persons");
  const minors = [];
  for (let i = 0; i < 36; i++) {
    const female = i % 3 === 1;
    const key = `minor${String(i).padStart(2, "0")}`;
    if (!W.persons[key]) {
      const first = female ? FIRST_F[i % FIRST_F.length] : FIRST_M[i % FIRST_M.length];
      let last;
      if (i % 2 === 0) last = adjDecl(SUR_ADJ[(i * 7) % SUR_ADJ.length], female);
      else {
        const [s, loc] = SUR_CONS[(i * 5) % SUR_CONS.length];
        last = consDecl(s, loc, female);
      }
      W.persons[key] = new Person(W, mr, {
        key,
        gender: female ? "f" : "m",
        first,
        last,
        minor: true,
        type: i % 2 === 0 ? "minor adj" : "minor consonant",
      });
      W.persons[key].home = W.address(
        "home:" + key,
        mr.pick(
          Object.keys({
            poznan: 1,
            lodz: 1,
            wroclaw: 1,
            warszawa: 1,
            gdansk: 1,
            krakow: 1,
            katowice: 1,
            lublin: 1,
            radom: 1,
          }),
        ),
        mr.fork(key),
      );
      W.persons[key].role = female ? ROLES_F[i % ROLES_F.length] : ROLES_M[i % ROLES_M.length];
    }
    minors.push(W.persons[key]);
  }
  const sygn = () => W.ref("sygn:IX GC 1187/21", "IX GC 1187/21", "case-number");
  const umowa = () => W.ref("umowa:GW/14/2019", "GW/14/2019", "contract-number");
  const amt = (v, f = "pl") => W.amount(v, f);
  const r2 = (x) => Math.round(x * 100) / 100;
  const randAmt = (lo, hi) => r2(lo + rng.float() * (hi - lo));
  const D0 = (y, m, d, f = "long") => W.date(y, m, d, f);
  const cast = [kepa, mal, ols, sik, wro, ...minors];
  // every hand-written person (all six cases + variants) can appear as a side witness
  const declPool = [...PL_PERSONS.map((d) => W.p(d.key)), ...minors];
  const combos = rng.shuffle(PL_PERSONS.flatMap((d) => [0, 1, 2, 3, 4, 5].map((cs) => [W.p(d.key), cs])));
  const pick = () => rng.pick(cast);
  const minor = () => rng.pick(minors);
  const minorM = () => rng.pick(minors.filter((x) => x.gender === "m"));
  const minorF = () => rng.pick(minors.filter((x) => x.gender === "f"));
  let invSeq = 0,
    protSeq = 0;
  const invNo = (y, m) => {
    invSeq++;
    return W.ref(
      `inv:FS/${y}/${String(m).padStart(2, "0")}/${invSeq}`,
      `FS/${y}/${String(m).padStart(2, "0")}/${String(100 + invSeq).padStart(3, "0")}`,
      "invoice",
    );
  };
  const protNo = (y) => {
    protSeq++;
    return W.ref(`prot:${y}:${protSeq}`, `PO/${protSeq}/${y}`, "acceptance-protocol");
  };
  const statute = () => (rng.chance(0.7) ? ST.kc(rng.pick(KC)) : ST.kpc(rng.pick(KPC)));

  // ---------- sentencja (page 1) ----------
  const blocks = [];
  blocks.push(P(t`Sygn. akt ${sygn()}`, { align: "left" }));
  blocks.push(H("WYROK", 0));
  blocks.push(P(t`W IMIENIU ${generic("RZECZYPOSPOLITEJ POLSKIEJ")}`, { style: "subtitle" }));
  blocks.push(P(t`Dnia ${D0(2023, 11, 8)}`, { align: "center" }));
  blocks.push(
    P(
      t`${court("soPoz")} IX Wydział Gospodarczy w składzie:\nPrzewodniczący: SSO ${wys.full(N)}\nProtokolant: starszy sekretarz sądowy ${dud.full(N)}`,
      { align: "left" },
    ),
  );
  blocks.push(
    P(
      t`po rozpoznaniu w dniu ${D0(2023, 10, 25)} w ${W.city("poznan").loc({ core: false })} na rozprawie sprawy z powództwa ${B(termex.full())} z siedzibą w ${W.city("poznan").loc({ core: false })} (KRS ${termex.krs()}) przeciwko ${B(mazbud.full())} z siedzibą w ${W.city("warszawa").loc({ core: false })} (KRS ${mazbud.krs()}) o zapłatę`,
    ),
  );
  const total = randAmt(1200000, 2900000);
  blocks.push(
    P(
      t`1. zasądza od pozwanej ${mazbud.full()} na rzecz powódki ${termex.full()} kwotę ${amt(total)} (${amt(total, "words")}) wraz z odsetkami ustawowymi za opóźnienie w transakcjach handlowych od dnia ${D0(2021, 3, 16)} do dnia zapłaty;`,
      { align: "left" },
    ),
  );
  blocks.push(
    P(
      t`2. oddala powództwo w pozostałym zakresie;\n3. kosztami postępowania obciąża strony stosunkowo, przyjmując, że powódka wygrała spór w 87%, a pozwana w 13%, pozostawiając szczegółowe wyliczenie referendarzowi sądowemu;\n4. nakazuje pobrać od pozwanej na rzecz ${generic("Skarbu Państwa – Sądu Okręgowego w Poznaniu")} kwotę ${amt(randAmt(9000, 24000))} tytułem nieuiszczonych wydatków na opinię biegłego.`,
      { align: "left" },
    ),
  );
  blocks.push(P(t`SSO ${wys.full(N)}`, { style: "sig" }));
  if (targetPages > 1) {
    blocks.push(PAGEBREAK());
    blocks.push(P(t`Sygn. akt ${sygn()}`, { align: "left" }));
  }
  blocks.push(H("UZASADNIENIE", 0));
  blocks.push(
    P(
      t`Pozwem z dnia ${D0(2021, 6, 14)} powódka ${termex.full()} z siedzibą w ${W.city("poznan").loc({ core: false })}, reprezentowana przez radcę prawnego ${zaw.full(A)}, wniosła o zasądzenie od pozwanej ${mazbud.full()} z siedzibą w ${W.city("warszawa").loc({ core: false })} kwoty ${amt(r2(total * 1.15))} wraz z odsetkami ustawowymi za opóźnienie w transakcjach handlowych tytułem wynagrodzenia za roboty instalacyjne wykonane na podstawie umowy o roboty budowlane nr ${umowa()} z dnia ${D0(2019, 3, 4)}.`,
      { indent: true },
    ),
  );
  blocks.push(
    P(
      t`Pozwana, reprezentowana przez adwokata ${lis.full(A)}, wniosła o oddalenie powództwa, zarzucając wadliwe wykonanie robót, przekroczenie terminów umownych oraz podnosząc zarzut potrącenia z tytułu kar umownych i kosztów usunięcia wad. Komplementariuszem pozwanej jest spółka zarządzana przez ${mal.full(A)}, który w toku postępowania składał wyjaśnienia w imieniu pozwanej.`,
      { indent: true },
    ),
  );

  // ---------- rounds of content ----------
  const body = [];
  const targetChars = targetPages * 3400 * 1.25 + 4000;
  let chars = 0,
    round = 0;
  const push = (b) => {
    body.push(b);
    chars += b.type === "table" ? b.rows.length * 60 : b.runs.reduce((a, r) => a + r.t.length, 0);
  };
  while (chars < targetChars) {
    round++;
    const city = W.city(rng.pick(SITE_CITIES));
    const [st] = [rng.pick(SITES)];
    const site = W.address(`site:${round}:${st[0]}`, city.key, rng.fork("site" + round), {
      street: st,
      num: String(rng.int(2, 60)),
    });
    const kw = W.kw(`site:${round}`, rng.fork("kw" + round));
    let y = rng.int(2019, 2021),
      m = rng.int(1, 12),
      d = rng.int(1, 20);
    const nextDate = (f = "long") => {
      d += rng.int(1, 12);
      while (d > 28) {
        d -= 28;
        m++;
        if (m > 12) {
          m = 1;
          y++;
        }
      }
      return D0(y, m, d, f);
    };
    const sub = rng.pick([hydro, zielona, ...subs]);
    const lead = rng.pick(minors),
      work = rng.pick(WORKS),
      defect = rng.pick(DEFECTS);
    const ctx = {
      W,
      rng,
      site,
      kw,
      city,
      sub,
      lead,
      work,
      defect,
      nextDate,
      amt,
      randAmt,
      pick,
      minor,
      minorM,
      minorF,
      invNo: () => invNo(y, m),
      protNo: () => protNo(y),
      statute,
      kepa,
      mal,
      ols,
      sik,
      wro,
      gol,
      zaw,
      lis,
      termex,
      mazbud,
      umowa,
      sygn,
      round,
    };
    push(H(t`${round}. Etap ${round} – budynek przy ${site.przy()} (${work})`, 2));
    const nFacts = rng.int(4, 8);
    for (let i = 0; i < nFacts; i++) push(P(rng.pick(FACTS)(ctx), { indent: true }));
    if (rng.chance(0.55)) push(invoiceTable(ctx, rng.int(4, 12)));
    const nEv = rng.int(2, 4);
    for (let i = 0; i < nEv; i++) push(P(rng.pick(EVIDENCE)(ctx), { indent: true }));
    if (rng.chance(0.25)) push(P(rng.pick(SENSITIVE)(ctx), { indent: true }));
    if (rng.chance(0.3)) push(P(rng.pick(CORRESPONDENCE)(ctx), { quote: true, align: "left" }));
    const nLaw = rng.int(2, 4);
    for (let i = 0; i < nLaw; i++) push(P(rng.pick(LAW)(ctx), { indent: true }));
    if (rng.chance(0.2)) push(witnessTable(ctx, rng.int(3, 7)));
    // one sentence per round walks through every (hand-written person × grammatical case) pair, then a random variant
    {
      const [w, cs] = combos.length ? combos.shift() : [rng.pick(declPool), rng.int(0, 5)];
      push(P(rng.pick(DECL_CASE[cs])(ctx, w), { indent: true }));
    }
    if (rng.chance(0.6)) push(P(rng.pick(DECL)(ctx, rng.pick(declPool)), { indent: true }));
  }
  const tail = [
    P(t`Mając na uwadze powyższe, orzeczono jak w sentencji.`, { indent: true }),
    P(t`SSO ${wys.full(N)}`, { style: "sig" }),
    P(
      t`ZARZĄDZENIE\n1. Odpis wyroku z uzasadnieniem doręczyć pełnomocnikom stron: r.pr. ${zaw.full(D)} i adw. ${lis.full(D)}.\n2. Kal. 21 dni.\n${W.city("poznan").nom({ core: false })}, dnia ${D0(2023, 11, 29)}\nSSO ${wys.init(N)}`,
      { align: "left", small: true },
    ),
  ];
  return {
    id: `scale-${String(targetPages).padStart(3, "0")}p`,
    lang: "pl",
    docType: "judgment",
    collection: "scale",
    generator: "chrome-html",
    formats: ["pdf", "docx"],
    title: `Wyrok IX GC 1187/21 (${targetPages} s.)`,
    targetPages,
    style: { font: "'Times New Roman', Times, serif", size: 12, lh: 1.3, justify: true, docxFont: "Times New Roman" },
    header: () => [t`Sygn. akt ${sygn()}`],
    footer: (pg, total) => (pg ? [t`Strona ${String(pg)} z ${String(total)}`] : null),
    blocks: [...blocks, ...body],
    tail,
    features: [
      "long-document",
      "recurring-entities",
      "inflected-names",
      "statute-decoys",
      "caselaw-decoys",
      "tables",
      "header-pii",
    ],
  };
}

function invoiceTable(c, n) {
  const rows = [["Nr faktury", "Data wystawienia", "Termin zapłaty", "Kwota brutto", "Zapłacono"]];
  for (let i = 0; i < n; i++) {
    const v = c.randAmt(8000, 240000);
    rows.push([
      c.invNo(),
      c.nextDate("num-nor"),
      c.nextDate("num-nor"),
      c.amt(v, "pl-bare"),
      c.rng.chance(0.4) ? c.amt(Math.round(v * c.rng.float() * 100) / 100, "pl-bare") : "—",
    ]);
  }
  return TABLE(rows, { header: true, widths: [0.24, 0.18, 0.18, 0.2, 0.2], numCols: [3, 4] });
}
function witnessTable(c, n) {
  const rows = [["Świadek", "Funkcja", "Adres do doręczeń", "Karta"]];
  for (let i = 0; i < n; i++) {
    const w = c.minor();
    rows.push([c.rng.chance(0.5) ? w.rev() : w.full(N), w.role, w.home.nom(), `k. ${c.rng.int(100, 2400)}`]);
  }
  return TABLE(rows, { header: true, small: true, widths: [0.25, 0.25, 0.38, 0.12] });
}

// ---- fact templates (ustalenia faktyczne) ----
const FACTS = [
  (c) =>
    t`W dniu ${c.nextDate()} przedstawiciel powódki ${c.kepa.full(N)} przekazał pozwanej harmonogram robót dla budynku przy ${c.site.przy()}, obejmujący ${c.work}. Harmonogram został zaakceptowany wiadomością e-mail przez ${c.mal.full(A)} z adresu ${c.mal.email()}, przy czym strony ustaliły, że roboty rozpoczną się nie później niż w dniu ${c.nextDate()}.`,
  (c) => {
    const w = c.minorM();
    return t`Roboty na budowie prowadził kierownik robót ${w.full(N)}, zatrudniony przez podwykonawcę ${c.sub.full()}. ${w.pan(N)} kontaktował się bezpośrednio z inspektorem nadzoru ${c.sik.full(I)} (tel. ${c.sik.phone("intl")}), z pominięciem przedstawicieli pozwanej.`;
  },
  (c) =>
    t`Protokołem odbioru częściowego nr ${c.protNo()} z dnia ${c.nextDate()} strony potwierdziły wykonanie robót o wartości ${c.amt(c.randAmt(40000, 380000))} netto. W protokole zastrzeżono usunięcie usterek w terminie 14 dni, w tym: ${c.defect}. Protokół podpisali ${c.kepa.full(N)} oraz ${c.sik.full(N)}.`,
  (c) =>
    t`W dniu ${c.nextDate()} powódka wystawiła fakturę VAT nr ${c.invNo()} na kwotę ${c.amt(c.randAmt(30000, 420000))} brutto z terminem płatności 30 dni. Faktura została doręczona pozwanej na adres ${c.mazbud.email("faktury")} oraz listem poleconym na adres siedziby pozwanej przy ${c.mazbud.address.przy()}.`,
  (c) => {
    const w = c.minorM();
    return t`Pismem z dnia ${c.nextDate()} pozwana, działając przez ${c.ols.full(A)}, wezwała powódkę do usunięcia wad polegających na tym, że stwierdzono ${c.defect}. Do pisma dołączono notatkę ${w.full(G)}, który w dniu ${c.nextDate()} dokonał oględzin instalacji w lokalu nr ${c.rng.int(1, 120)}.`;
  },
  (c) =>
    t`Nieruchomość, na której realizowano inwestycję, położona przy ${c.site.przyZip()}, objęta jest księgą wieczystą nr ${c.kw}, prowadzoną przez właściwy sąd rejonowy. Właścicielem nieruchomości jest pozwana, która nabyła ją w dniu ${c.nextDate()} za cenę ${c.amt(c.randAmt(900000, 7800000))}.`,
  (c) => {
    const w = c.minorM();
    const pl = `PO ${c.rng.int(1, 9)}${"ABCDEFGHJKLMNPRSTUWXY"[c.rng.int(0, 20)]}${c.rng.int(100, 999)}`;
    return t`Materiały na budowę dostarczano samochodem dostawczym o numerze rejestracyjnym ${c.W.plate(pl, pl)}, prowadzonym przez ${w.full(A)}. Dokumenty WZ podpisywał po stronie pozwanej magazynier ${c.minorM().full(N)}.`;
  },
  (c) =>
    t`Aneksem nr ${c.rng.int(1, 9)} z dnia ${c.nextDate()} strony zmieniły termin zakończenia robót na dzień ${c.nextDate()} oraz podwyższyły wynagrodzenie ryczałtowe o kwotę ${c.amt(c.randAmt(15000, 160000))} netto w związku z koniecznością wykonania robót dodatkowych, tj. ${c.work}.`,
  (c) => {
    const w = c.minorF();
    return t`W dniu ${c.nextDate()} na budowie doszło do zalania dwóch kondygnacji wskutek rozszczelnienia przyłącza. Zdarzenie zgłosiła mieszkanka lokalu nr ${c.rng.int(1, 80)}, ${w.full(N)}, dzwoniąc na numer alarmowy pozwanej ${c.mazbud.phone("intl")}. Szkodę w lokalu oszacowano na ${c.amt(c.randAmt(4000, 48000))}.`;
  },
  (c) =>
    t`Zapłata za wcześniejsze faktury następowała z rachunku pozwanej nr ${c.mazbud.iban()} na rachunek powódki nr ${c.termex.iban()}, przy czym od ${c.W.dt(`${monthName(c.rng.int(1, 12))} ${c.rng.int(2019, 2021)} r.`)} płatności dokonywano z opóźnieniem sięgającym od 20 do 90 dni.`,
  (c) => {
    const w = c.minorM();
    return t`Podwykonawca ${c.sub.cap()} (NIP ${c.sub.nip()}) zgłosił pozwanej w trybie ${ST.kc("647¹ § 2")} zamiar dochodzenia zapłaty bezpośrednio od inwestora. Zgłoszenie podpisał ${w.full(N)}, wskazując jako adres do korespondencji ${c.sub.address.nom()} oraz adres e-mail ${c.sub.email()}.`;
  },
  (c) =>
    t`Na spotkaniu koordynacyjnym w dniu ${c.nextDate()} w biurze pozwanej przy ${c.mazbud.address.przy()} uczestniczyli: ${c.kepa.full(N)}, ${c.mal.full(N)}, ${c.wro.full(N)} (projektant) oraz ${c.sik.full(N)}. Ustalono, że powódka wykona dodatkowe przejścia instalacyjne, a pozwana dostarczy zamienny projekt wykonawczy do dnia ${c.nextDate()}.`,
  (c) => {
    const w = c.minorM();
    return t`Notatką służbową z dnia ${c.nextDate()} ${w.full(N)} odnotował, że ekipa powódki nie stawiła się na budowie przez ${c.rng.int(3, 11)} kolejnych dni roboczych. Notatka została przesłana do wiadomości ${c.kepa.full(G)} oraz ${c.mal.full(G)}.`;
  },
  (c) =>
    t`Projektantka ${c.wro.full(N)} w piśmie z dnia ${c.nextDate()} wskazała, że przyjęte przez powódkę rozwiązanie zamienne było dopuszczalne pod warunkiem uzyskania zgody inspektora nadzoru. Zgody takiej ${c.sik.full(N)} udzielił wpisem do dziennika budowy nr ${((x) => c.W.ref("db:" + x, x, "construction-log"))(`${c.rng.int(100, 999)}/${c.rng.int(2019, 2021)}`)} z dnia ${c.nextDate()}.`,
  (c) =>
    t`Pozwana dokonała zatrzymania kwoty ${c.amt(c.randAmt(20000, 140000))} tytułem kaucji gwarancyjnej, powołując się na § ${c.rng.int(8, 14)} umowy nr ${c.umowa()}. Powódka w piśmie z dnia ${c.nextDate()} zaproponowała zastąpienie kaucji gwarancją ubezpieczeniową, czego pozwana nie zaakceptowała.`,
  (c) => {
    const w = c.minorM();
    return t`Odbiór końcowy budynku przy ${c.site.nom()} odbył się w dniu ${c.nextDate()}. W czynnościach odbiorowych po stronie pozwanej uczestniczył ${w.full(N)}, a po stronie powódki ${c.kepa.full(N)}. W protokole odbioru końcowego nr ${c.protNo()} wpisano zastrzeżenia dotyczące tego, że ${c.defect}.`;
  },
  (c) =>
    t`W okresie realizacji etapu ${c.round} pozwana zleciła ${c.sub.full()} wykonanie robót zastępczych o wartości ${c.amt(c.randAmt(12000, 90000))} netto, obciążając tym kosztem powódkę notą obciążeniową nr ${((x) => c.W.ref("nota:" + x, x, "debit-note"))(`NO/${c.rng.int(1, 99)}/${c.rng.int(2019, 2022)}`)} z dnia ${c.nextDate()}.`,
  (c) => {
    const w = c.minor();
    return t`Kontakt w sprawach technicznych po stronie powódki zapewniał ${c.kepa.full(N)} (tel. ${c.kepa.phone("plain")}, e-mail ${c.kepa.email()}), a w razie jego nieobecności ${w.full(N)} (tel. ${w.phone("intl")}).`;
  },
];
FACTS.push(
  (c) => {
    const w = c.minorF();
    return t`Pozwana, działając przez swoją pracownicę ${w.full(A)} (${w.role}), w wiadomości z dnia ${c.nextDate()} wysłanej z adresu ${w.email()} poinformowała powódkę, że roboty przy ${c.site.przy()} zostaną wstrzymane do czasu dostarczenia atestów materiałów. ${w.pan(N)} wskazała jednocześnie, że brakujące dokumenty należy przesłać do dnia ${c.nextDate()}.`;
  },
  (c) => {
    const w = c.minorF();
    return t`Zestawienie robót dodatkowych sporządziła ${w.full(N)}, zatrudniona u powódki jako ${w.role}. Zestawienie obejmowało ${c.rng.int(6, 31)} pozycji na łączną kwotę ${c.amt(c.randAmt(18000, 220000))} netto i zostało przekazane pozwanej w dniu ${c.nextDate()}.`;
  },
);
// ---- gender-neutral sentences with the full name in a given grammatical case ----
const DECL_CASE = [
  [
    (c, w) => t`Na liście obecności z dnia ${c.nextDate()} figuruje ${w.full(N)} (podpis „${w.init(N)}”).`,
    (c, w) =>
      t`Jako osobę kontaktową po stronie inwestora w piśmie z dnia ${c.nextDate()} wskazano: ${w.full(N)}, tel. ${w.phone("intl")}.`,
  ],
  [
    (c, w) =>
      t`Z wyjaśnień ${w.full(G)} wynika, że dokumentacja powykonawcza etapu ${String(c.round)} została przekazana w niepełnym zakresie.`,
    (_c, w) =>
      t`Sąd pominął wniosek o przesłuchanie ${w.full(G)}, uznając okoliczności objęte tezą dowodową za wyjaśnione.`,
  ],
  [
    (c, w) => t`Odpis pisma z dnia ${c.nextDate()} doręczono ${w.full(D)} za pokwitowaniem.`,
    (c, w) => t`Powódka przesłała ${w.full(D)} zestawienie robót dodatkowych w dniu ${c.nextDate()}.`,
  ],
  [
    (c, w) =>
      t`Pozwana upoważniła ${w.full(A)} do podpisywania protokołów odbioru częściowego etapu ${String(c.round)}.`,
    (c, w) => t`Na naradę w dniu ${c.nextDate()} zaproszono także ${w.full(A)}, jednak do spotkania nie doszło.`,
  ],
  [
    (c, w) =>
      t`Spotkanie z ${w.full(I)} w sprawie harmonogramu robót odbyło się w biurze powódki w dniu ${c.nextDate()}.`,
    (c, w) =>
      t`Korespondencja z ${w.full(I)} dotyczyła wyłącznie terminów dostaw materiałów na budynek przy ${c.site.przy()}.`,
  ],
  [
    (c, w) =>
      t`W notatce z dnia ${c.nextDate()} wspomniano o ${w.full(L)} jako o osobie odpowiedzialnej za koordynację dostaw na budynek przy ${c.site.przy()}.`,
    (_c, w) =>
      t`W protokole z narady brak jest wzmianki o ${w.full(L)}, co Sąd uwzględnił przy ocenie zeznań świadków.`,
  ],
];
// ---- gender-neutral sentences exercising name variants ----
const DECL = [
  (c, w) => t`Odpis pisma z dnia ${c.nextDate()} doręczono ${w.full(D)} za pokwitowaniem.`,
  (c, w) =>
    t`W notatce z dnia ${c.nextDate()} wspomniano o ${w.full(L)} jako o osobie odpowiedzialnej za koordynację dostaw na budynek przy ${c.site.przy()}.`,
  (c, w) =>
    t`Spotkanie z ${w.full(I)} w sprawie harmonogramu robót odbyło się w biurze powódki w dniu ${c.nextDate()}.`,
  (c, w) => t`Pozwana upoważniła ${w.full(A)} do podpisywania protokołów odbioru częściowego etapu ${String(c.round)}.`,
  (_c, w) => t`Z wyjaśnień ${w.full(G)} wynika, że dokumentacja powykonawcza została przekazana w niepełnym zakresie.`,
  (_c, w) => t`Pełnomocnik powódki zarzucił ${w.sur(D)} brak bezstronności, jednak Sąd zarzutu tego nie podzielił.`,
  (_c, w) =>
    t`Korespondencję w sprawach rozliczeń prowadzono z ${w.pan(I)}, a w razie nieobecności – z działem technicznym.`,
  (_c, w) => t`Kopię notatki przekazano ${w.pan(D)} pocztą elektroniczną na adres ${w.email()}.`,
  (_c, w) =>
    t`W sprawie przesłuchano również ${w.full(A)} w charakterze świadka; zeznania ${w.sur(G)} nie wniosły jednak nowych okoliczności.`,
  (c, w) =>
    t`Na liście obecności z dnia ${c.nextDate()} figuruje podpis „${w.init(N)}”, który Sąd przypisał ${w.full(D)}.`,
  (c, w) =>
    t`Informacja o ${w.sur(L)} pojawiła się po raz pierwszy w protokole z narady koordynacyjnej z dnia ${c.nextDate()}.`,
  (_c, w) => t`W wiadomości SMS podpisanej „${w.abbr(N)}” wskazano numer kontaktowy ${w.phone("plain")}.`,
  (_c, w) => t`Pozwana nie przedstawiła pełnomocnictwa udzielonego ${w.init(D)}, a jedynie jego niepodpisany projekt.`,
  (c, w) => t`Wezwanie na rozprawę skierowano do ${w.upper()} na adres ${w.home ? w.home.nom() : c.site.nom()}.`,
];
// ---- evidence assessment ----
const EVIDENCE = [
  (c) => {
    const w = c.minorF();
    return t`Świadek ${w.full(N)}, zatrudniona jako ${w.role}, zeznała, że korespondencja dotycząca etapu ${c.round} była prowadzona wyłącznie drogą elektroniczną. Sąd uznał jej zeznania za wiarygodne, gdyż korespondowały z wydrukami wiadomości e-mail złożonymi przez obie strony.`;
  },
  (c) => {
    const w = c.minorM();
    return t`Sąd dał wiarę zeznaniom świadka ${w.full(G)}, pełniącego funkcję: ${w.role}. Świadek w sposób rzeczowy opisał przebieg robót na budynku przy ${c.site.przy()}, a jego relacja znalazła potwierdzenie w protokołach odbioru i wpisach do dziennika budowy.`;
  },
  (c) => {
    const w = c.minorM();
    return t`Zeznania świadka ${w.full(G)} Sąd uznał za niewiarygodne w części dotyczącej terminów zgłaszania wad. Świadek nie potrafił wskazać, kiedy i w jakiej formie informował powódkę o usterkach, a przedłożone przez pozwaną wydruki wiadomości e-mail nie pochodziły od ${w.gender === "f" ? "niej" : "niego"}.`;
  },
  (c) =>
    t`Biegły sądowy z zakresu instalacji sanitarnych ${c.gol.full(N)} w opinii z dnia ${c.nextDate()} stwierdził, że ${c.defect} ma charakter wady istotnej, jednak koszt jej usunięcia nie przekracza ${c.amt(c.randAmt(8000, 65000))} brutto. Sąd podzielił wnioski opinii, uznając ją za rzetelną, spójną i logiczną; strony nie zgłosiły do niej zarzutów, które podważałyby jej fachowość.`,
  (c) =>
    t`Opinię uzupełniającą biegłego ${c.gol.full(G)} Sąd uznał za w pełni przydatną. Biegły odniósł się do zarzutów pełnomocnika pozwanej, wyjaśniając, że ustalenie wartości robót w oparciu o katalogi KNR jest metodą powszechnie stosowaną. Zarzuty pozwanej sprowadzały się w istocie do polemiki z wnioskami biegłego.`,
  (c) =>
    t`Wyjaśnienia ${c.mal.full(G)} złożone w charakterze strony Sąd ocenił krytycznie. ${c.mal.sur(N)} jako osoba zarządzająca pozwaną był zainteresowany korzystnym dla niej rozstrzygnięciem, a jego twierdzenia o braku zgody na roboty dodatkowe pozostawały w sprzeczności z wiadomościami e-mail wysłanymi z jego adresu ${c.mal.email()}.`,
  (c) =>
    t`Zeznania świadka ${c.kepa.full(G)} Sąd uznał za wiarygodne. Świadek, jako kierownik projektu po stronie powódki, posiadał bezpośrednią wiedzę o przebiegu robót. Okoliczność, że ${c.kepa.sur(N)} pozostaje pracownikiem powódki, nie podważa sama w sobie wiarygodności jego relacji (${c.statute()}).`,
  (c) =>
    t`Świadek ${c.sik.full(N)} potwierdził, że dokonywał wpisów do dziennika budowy i uczestniczył w odbiorach częściowych. ${c.sik.pan(N)} przyznał przy tym, że w okresie od ${c.nextDate()} do ${c.nextDate()} nie był obecny na budowie z przyczyn osobistych, a jego obowiązki pełnił ${c.minorM().full(N)}.`,
  (c) =>
    t`Sąd pominął wniosek dowodowy pozwanej o dopuszczenie dowodu z opinii innego biegłego na podstawie ${c.statute()}, uznając, że okoliczności sporne zostały dostatecznie wyjaśnione, a wniosek zmierzał jedynie do przedłużenia postępowania.`,
  (c) =>
    t`Świadek ${c.ols.full(N)}, główna księgowa pozwanej, zeznała, że płatności wstrzymywano na polecenie ${c.mal.full(G)}. ${c.ols.pan(N)} potwierdziła również, że faktury powódki były księgowane w terminie, a zastrzeżenia co do ich wysokości zgłaszano dopiero po upływie terminów płatności.`,
];
// ---- legal reasoning ----
const LAW = [
  (_c) =>
    t`Zgodnie z ${ST.kc("647")} przez umowę o roboty budowlane wykonawca zobowiązuje się do oddania przewidzianego w umowie obiektu, wykonanego zgodnie z projektem i z zasadami wiedzy technicznej, a inwestor zobowiązuje się do dokonania wymaganych przez właściwe przepisy czynności związanych z przygotowaniem robót, w szczególności do przekazania terenu budowy i dostarczenia projektu, oraz do odebrania obiektu i zapłaty umówionego wynagrodzenia.`,
  (c) =>
    t`Odmowa odbioru robót jest uzasadniona wyłącznie w przypadku wad istotnych, uniemożliwiających korzystanie z obiektu zgodnie z jego przeznaczeniem. Wady nieistotne nie uprawniają inwestora do odmowy zapłaty wynagrodzenia, a jedynie do żądania ich usunięcia (${caselaw(c.rng.pick(CASELAW))}).`,
  (c) =>
    t`Zarzut potrącenia podniesiony przez pozwaną nie mógł zostać uwzględniony. W myśl ${ST.kc("498 § 1")} potrącenie jest dopuszczalne, gdy obie wierzytelności są wymagalne. Pozwana nie wykazała zaś, aby jej wierzytelność z tytułu kar umownych istniała w kwocie ${c.amt(c.randAmt(50000, 300000))}, a ciężar dowodu w tym zakresie spoczywał na niej (${ST.kc("6")}).`,
  (c) =>
    t`Kara umowna może zostać zmniejszona na podstawie ${ST.kc("484 § 2")}, jeżeli zobowiązanie zostało w znacznej części wykonane albo gdy kara jest rażąco wygórowana. W ocenie Sądu przesłanki te zostały spełnione, skoro opóźnienie wynosiło ${c.rng.int(5, 40)} dni, a pozwana nie poniosła z tego tytułu żadnej szkody.`,
  (_c) =>
    t`O odsetkach orzeczono na podstawie ${ST.kc("481 § 1")} oraz przepisów ${act(ACTS[2])}. Termin zapłaty wynagrodzenia upływał 30 dni od dnia doręczenia faktury, a pozwana pozostawała w opóźnieniu od dnia następującego po tym terminie.`,
  (_c) =>
    t`Sąd miał na uwadze, że zgodnie z ${ST.kpc("232")} strony są obowiązane wskazywać dowody dla stwierdzenia faktów, z których wywodzą skutki prawne. Pozwana, mimo zobowiązania, nie przedłożyła dokumentacji fotograficznej wad, na którą powoływała się w odpowiedzi na pozew.`,
  (c) =>
    t`Odpowiedzialność inwestora za zapłatę wynagrodzenia podwykonawcy, wynikająca z ${ST.kc("647¹ § 5")}, ma charakter gwarancyjny i nie wyłącza odpowiedzialności generalnego wykonawcy. Stanowisko to znajduje oparcie w orzecznictwie (${caselaw(c.rng.pick(CASELAW))}).`,
  (c) =>
    t`Nie zasługiwał na uwzględnienie zarzut przedawnienia. Roszczenie o wynagrodzenie za roboty budowlane przedawnia się z upływem lat trzech (${ST.kc("118")}), a bieg przedawnienia został przerwany wezwaniem do próby ugodowej złożonym w dniu ${c.nextDate()} (${ST.kc("123 § 1 pkt 1")}).`,
  (c) =>
    t`Wysokość wynagrodzenia za roboty dodatkowe Sąd ustalił na podstawie opinii biegłego, stosując ${ST.kpc("322")}. Przyjęta przez biegłego metoda kosztorysowa odpowiadała postanowieniom § ${c.rng.int(4, 9)} umowy nr ${c.umowa()}.`,
  (c) =>
    t`Na marginesie należy wskazać, że przepisy ${act(c.rng.pick(ACTS))} nie mają w niniejszej sprawie zastosowania w zakresie, w jakim pozwana się na nie powołuje. Strony łączyła umowa zawarta w ramach prowadzonej działalności gospodarczej, co wyłącza stosowanie przepisów o ochronie konsumentów.`,
];
// ---- sensitive data (rare) ----
const SENSITIVE = [
  (c) => {
    const w = c.minorM();
    return t`W dniu ${c.nextDate()} na budowie doszło do wypadku przy pracy, w wyniku którego ${w.full(N)} ${c.W.health(c.rng.pick(["doznał złamania kości przedramienia", "doznał urazu kręgosłupa lędźwiowego", "doznał wstrząśnienia mózgu"]))}. Postępowanie powypadkowe prowadził inspektor BHP pozwanej.`;
  },
  (c) => {
    const w = c.minorM();
    return t`Z informacji z ${generic("Krajowego Rejestru Karnego")} wynika, że ${w.full(N)} ${c.W.crime("był prawomocnie skazany za przestępstwo przeciwko wiarygodności dokumentów")}, co Sąd uwzględnił przy ocenie wiarygodności dokumentów podpisywanych przez ${w.gender === "f" ? "nią" : "niego"}.`;
  },
  (c) => {
    const w = c.minorM();
    return t`Świadek ${w.full(N)} usprawiedliwił nieobecność na rozprawie zaświadczeniem lekarza sądowego, z którego wynika, że ${c.W.health(c.rng.pick(["przebywa w szpitalu z powodu zapalenia płuc", "jest w trakcie leczenia onkologicznego", "przechodzi rehabilitację po operacji kolana"]))}.`;
  },
];
// ---- quoted correspondence ----
const CORRESPONDENCE = [
  (c) =>
    t`„Panie ${new M(c.kepa.ent, "Krzysztofie")}, w nawiązaniu do rozmowy telefonicznej informuję, że inwestor nie odbierze robót do czasu usunięcia usterek. Proszę o kontakt z ${c.sik.init(I)} pod numerem ${c.sik.phone("dash")}. Pozdrawiam, ${c.mal.full(N)}” (wiadomość e-mail z dnia ${c.nextDate()}).`,
  (c) =>
    t`„Szanowna Pani, w załączeniu przesyłam korektę faktury ${c.invNo()}. Proszę o potwierdzenie odbioru na adres ${c.kepa.email()}. ${c.kepa.full(N)}, ${c.termex.cap()}” (wiadomość do ${c.ols.full(G)} z dnia ${c.nextDate()}).`,
  (c) =>
    t`„Na budowie przy ${c.site.nom()} brak ekipy od trzech dni, proszę o pilne wyjaśnienia – ${c.mal.abbr(N)}” (SMS z numeru ${c.mal.phone("plain")}, wysłany w dniu ${c.nextDate()}).`,
];
