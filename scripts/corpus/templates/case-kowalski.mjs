// Collection "case-kowalski": one commercial dispute documented across 8 PDF/DOCX files sharing
// people, companies, addresses, IBANs, case numbers — the main consistency (pseudonymization) test.
import { B, H, It, M, P, PAGEBREAK, TABLE, t } from "../model.mjs";
import { A, D, G, I, L, N } from "../names.mjs";
import { ACTS, act, caselaw, court, EU, generic, product, ST } from "./common.mjs";
import { invoicePL } from "./invoice.mjs";

export function caseKowalski(world, rng) {
  const W = world,
    p = (k) => W.p(k),
    o = (k) => W.o(k);
  const C = "case-kowalski";
  const jk = p("kowalski"),
    ak = p("kowalska"),
    pn = p("nowakp"),
    mw = p("wisniewska"),
    gz = p("zareba"),
    tw = p("wojcik"),
    es = p("szymanska"),
    ab = p("baran"),
    akk = p("kaminski"),
    kn = p("nowakk"),
    jkr = p("krawczyk");
  const alfa = o("alfa"),
    jkf = o("jkusl"),
    kanc = o("kancelaria");
  for (const [x, role] of [
    [kn, "judge"],
    [jkr, "court-reporter"],
    [es, "attorney"],
    [akk, "attorney"],
  ])
    x.ent.meta.role = role;
  jkf.ent.meta.containsPerson = jk.ent.entityId;
  kanc.ent.meta.containsPerson = es.ent.entityId;
  const date = (y, m, d, f = "long") => W.date(y, m, d, f);
  const amt = (v, f = "pl") => W.amount(v, f);
  const sygn = () => W.ref("sygn:XVI GC 1234/23", "XVI GC 1234/23", "case-number");
  const umowaNr = () => W.ref("umowa:17/2023", "17/2023", "contract-number");
  const fv = (n) => W.ref("inv:" + n, n, "invoice");
  const tractor = () => W.plate("wpi52718", "WPI 52718"),
    trailer = () => W.plate("wpi9n274", "WPI 9N274");
  const barNo = () => {
    const e = W.reg.get("I", "bar:szymanska", "DOCUMENT_IDENTIFIER", "WA-4821", {
      owner: es.ent.entityId,
      kind: "BAR-NO",
    });
    return new M(e, "WA-4821");
  };
  const advNo = () => {
    const e = W.reg.get("I", "bar:kaminski", "DOCUMENT_IDENTIFIER", "KRA/Adw/2117", {
      owner: akk.ent.entityId,
      kind: "BAR-NO",
    });
    return new M(e, "KRA/Adw/2117");
  };
  const kancAddr = kanc.address,
    akkAddr = W.address("office:kaminski", "krakow", rng.fork("akk"), {
      street: ["Wita Stwosza", "Wita Stwosza"],
      num: "14/3",
      zip: "31-511",
    });
  const heart = () => W.health("przebytym zawałem mięśnia sercowego");
  const sick = () => W.health("zawał mięśnia sercowego");
  const crime = () => W.crime("był uprzednio karany za przywłaszczenie mienia powierzonego");
  const docs = [];
  const legalStyle = {
    font: "'Times New Roman', Times, serif",
    size: 12,
    lh: 1.3,
    justify: true,
    docxFont: "Times New Roman",
  };

  // ---------- 1. Contract (DOCX) ----------
  {
    const b = [];
    b.push(H(t`UMOWA O ŚWIADCZENIE USŁUG TRANSPORTOWYCH NR ${umowaNr()}`, 0));
    b.push(
      P(t`zawarta w dniu ${date(2023, 1, 2)} w ${W.city("warszawa").loc({ core: false })} pomiędzy:`, {
        align: "center",
      }),
    );
    b.push(
      P(
        t`${B(alfa.upper())} z siedzibą w ${W.city("warszawa").loc({ core: false })}, ${alfa.address.nom()}, wpisaną do rejestru przedsiębiorców ${generic("Krajowego Rejestru Sądowego")} prowadzonego przez ${court("srWaw")}, XIII Wydział Gospodarczy Krajowego Rejestru Sądowego, pod numerem KRS ${alfa.krs()}, NIP ${alfa.nip()}, REGON ${alfa.regon()}, kapitał zakładowy ${amt(250000)}, reprezentowaną przez ${pn.full(A)} – Prezesa Zarządu, zwaną dalej „Zleceniodawcą”,`,
      ),
    );
    b.push(P(t`a`, { align: "center" }));
    b.push(
      P(
        t`${B(jk.full(I))}, prowadzącym działalność gospodarczą pod firmą ${jkf.full()}, ${jkf.address.nom()}, NIP ${jkf.nip("plain")}, REGON ${jkf.regon()}, PESEL ${jk.pesel()}, zwanym dalej „Przewoźnikiem”,`,
      ),
    );
    b.push(P(t`łącznie zwanymi dalej „Stronami”.`));
    b.push(H("§ 1. Przedmiot umowy", 2));
    b.push(
      P(
        t`1. Zleceniodawca zleca, a Przewoźnik zobowiązuje się do wykonywania na rzecz Zleceniodawcy krajowych przewozów drogowych rzeczy, na podstawie jednostkowych zleceń transportowych przesyłanych pocztą elektroniczną.`,
      ),
    );
    b.push(
      P(
        t`2. Przewozy będą wykonywane ciągnikiem siodłowym marki ${product("Volvo FH")} o numerze rejestracyjnym ${tractor()} wraz z naczepą typu firanka o numerze rejestracyjnym ${trailer()}, stanowiącymi własność Przewoźnika.`,
      ),
    );
    b.push(
      P(
        t`3. Do umowy stosuje się przepisy ${act(ACTS[4])} oraz – w sprawach nieuregulowanych – przepisy ${act(ACTS[0])}, w szczególności ${ST.kc("774")} i nast.`,
      ),
    );
    b.push(H("§ 2. Wynagrodzenie i płatności", 2));
    b.push(
      P(
        t`1. Z tytułu wykonywania przewozów Przewoźnikowi przysługuje wynagrodzenie w wysokości ${amt(4.2)} netto za każdy kilometr trasy ładownej, powiększone o podatek VAT według obowiązującej stawki.`,
      ),
    );
    b.push(
      P(
        t`2. Za postój pojazdu przekraczający 4 godziny w miejscu załadunku lub rozładunku Przewoźnikowi przysługuje wynagrodzenie dodatkowe w wysokości ${amt(95)} netto za każdą rozpoczętą godzinę.`,
      ),
    );
    b.push(
      P(
        t`3. Wynagrodzenie płatne będzie na podstawie faktur VAT wystawianych na koniec każdego miesiąca kalendarzowego, w terminie 14 dni od dnia doręczenia faktury, przelewem na rachunek bankowy Przewoźnika nr ${jkf.iban()}.`,
      ),
    );
    b.push(
      P(
        t`4. Zleceniodawca oświadcza, że jest czynnym podatnikiem VAT, a jego rachunek ${alfa.iban("nrb")} widnieje w wykazie podatników VAT.`,
      ),
    );
    b.push(H("§ 3. Obowiązki Stron", 2));
    b.push(
      P(
        t`1. Przewoźnik zobowiązuje się wykonywać przewozy z należytą starannością, posiadać ważne ubezpieczenie OC przewoźnika drogowego z sumą gwarancyjną nie niższą niż ${amt(500000)} oraz niezwłocznie informować Zleceniodawcę o wszelkich przeszkodach w realizacji przewozu.`,
      ),
    );
    b.push(
      P(
        t`2. Zleceniodawca zobowiązuje się do terminowego przygotowania ładunku, zapewnienia załadunku w czasie nie dłuższym niż 4 godziny oraz do terminowej zapłaty wynagrodzenia.`,
      ),
    );
    b.push(
      P(
        t`3. Reklamacje dotyczące uszkodzenia przesyłki Zleceniodawca zgłasza na piśmie lub pocztą elektroniczną w terminie 7 dni od dnia dostawy, pod rygorem utraty uprawnień.`,
      ),
    );
    b.push(H("§ 4. Osoby do kontaktu", 2));
    b.push(
      P(
        t`1. Po stronie Zleceniodawcy: ${mw.full(N)}, tel. ${mw.phone("intl")}, e-mail: ${mw.email()}; w sprawach operacyjnych magazynu: ${gz.full(N)}, tel. ${gz.phone("plain")}.`,
      ),
    );
    b.push(P(t`2. Po stronie Przewoźnika: ${jk.full(N)}, tel. ${jk.phone("intl")}, e-mail: ${jk.email()}.`));
    b.push(H("§ 5. Ochrona danych osobowych", 2));
    b.push(
      P(
        t`Strony zobowiązują się przetwarzać dane osobowe kierowców i pracowników drugiej Strony wyłącznie w celu wykonania umowy, zgodnie z ${act(EU[0])} (RODO). Klauzula informacyjna Zleceniodawcy dostępna jest pod adresem ${alfa.www("https")}/rodo.`,
      ),
    );
    b.push(H("§ 6. Kary umowne", 2));
    b.push(
      P(
        t`1. W razie nieuzasadnionej odmowy wykonania przyjętego zlecenia Przewoźnik zapłaci Zleceniodawcy karę umowną w wysokości ${amt(1500)}.`,
      ),
    );
    b.push(
      P(
        t`2. W razie opóźnienia w zapłacie wynagrodzenia Przewoźnikowi przysługują odsetki ustawowe za opóźnienie w transakcjach handlowych oraz rekompensata, o której mowa w ${act(ACTS[2])}.`,
      ),
    );
    b.push(H("§ 7. Postanowienia końcowe", 2));
    b.push(
      P(
        t`1. Umowa zostaje zawarta na czas nieokreślony z możliwością jej rozwiązania przez każdą ze Stron z zachowaniem jednomiesięcznego okresu wypowiedzenia.`,
      ),
    );
    b.push(
      P(
        t`2. Wszelkie zmiany umowy wymagają formy pisemnej pod rygorem nieważności. Spory wynikłe z umowy rozstrzygać będzie sąd właściwy miejscowo dla siedziby Zleceniodawcy.`,
      ),
    );
    b.push(P(t`3. Umowę sporządzono w dwóch jednobrzmiących egzemplarzach, po jednym dla każdej ze Stron.`));
    b.push(
      TABLE(
        [
          ["ZLECENIODAWCA", "PRZEWOŹNIK"],
          [t`${pn.full(N)}\nPrezes Zarządu`, t`${jk.full(N)}\n${jkf.full()}`],
        ],
        { header: true, plain: true, widths: [0.5, 0.5] },
      ),
    );
    docs.push({
      id: "ck-01-umowa-transportowa",
      lang: "pl",
      docType: "contract",
      collection: C,
      generator: "docx-lib",
      title: "Umowa 17/2023",
      style: { ...legalStyle, size: 11 },
      header: () => [t`Umowa nr ${umowaNr()} – ${alfa.cap()} / ${jkf.full()}`],
      footer: () => [t`${alfa.full()} · ${alfa.address.nom()} · ${alfa.phone("paren")} · ${alfa.email()}`],
      docxMeta: { creator: mw.full(N), lastModifiedBy: pn.full(N) },
      blocks: b,
      features: ["header-pii", "footer-pii", "metadata-pii", "vehicle-plates", "signature-table"],
    });
  }

  // ---------- 2/3. Invoices (PDF + DOCX) ----------
  const inv1 = {
    id: "ck-02-faktura-fv-2023-05-012",
    generator: "chrome-html",
    number: "FV/2023/05/012",
    issue: { y: 2023, m: 5, d: 31 },
    items: [
      {
        name: t`Usługa transportowa krajowa (FTL) – ${W.dt("maj 2023")}, zgodnie z zestawieniem zleceń`,
        unit: "usł.",
        qty: 1,
        price: 12400,
        vat: 23,
      },
      { name: "Postój pojazdu ponad limit (godz.)", unit: "godz.", qty: 6, price: 95, vat: 23 },
      { name: "Opłaty drogowe – refaktura", unit: "usł.", qty: 1, price: 205, vat: 23 },
    ],
  };
  const inv2 = {
    id: "ck-03-faktura-fv-2023-06-019",
    generator: "docx-lib",
    number: "FV/2023/06/019",
    issue: { y: 2023, m: 6, d: 30 },
    items: [
      {
        name: t`Usługa transportowa krajowa (FTL) – ${W.dt("czerwiec 2023")}, zgodnie z zestawieniem zleceń`,
        unit: "usł.",
        qty: 1,
        price: 14100,
        vat: 23,
      },
      { name: "Postój pojazdu ponad limit (godz.)", unit: "godz.", qty: 4, price: 95, vat: 23 },
    ],
  };
  for (const iv of [inv1, inv2]) {
    const d = invoicePL(W, rng.fork(iv.id), {
      ...iv,
      collection: C,
      seller: { org: jkf, persons: [jk] },
      buyer: { org: alfa, persons: [] },
      issuer: jk,
      receiver: gz,
      place: "piaseczno",
      contractRef: umowaNr(),
      dueDays: 14,
    });
    d.features.push("collection-shared-entities");
    docs.push(d);
  }

  // ---------- 4. E-mail correspondence (DOCX) ----------
  {
    const b = [];
    const mail = (from, fromAddr, to, toAddr, cc, when, subject) =>
      P(
        t`${B("Od:")} ${from} <${fromAddr}>\n${B("Wysłano:")} ${when}\n${B("Do:")} ${to} <${toAddr}>${cc ? t`\n${B("DW:")} ${cc[0]} <${cc[1]}>` : ""}\n${B("Temat:")} ${subject}`,
        { align: "left", small: true },
      );
    b.push(H("Wydruk korespondencji e-mail – załącznik nr 7 do pozwu", 1));
    b.push(
      mail(
        mw.full(N),
        mw.email(),
        jk.full(N),
        jk.email(),
        [gz.full(N), gz.email()],
        t`poniedziałek, ${W.dt("10 lipca 2023 09:14")}`,
        t`RE: Faktura ${fv("FV/2023/05/012")} – brak płatności`,
      ),
    );
    b.push(P(t`Panie ${jk.first(5)},`, { align: "left" }));
    b.push(
      P(
        t`potwierdzam otrzymanie faktury ${fv("FV/2023/05/012")} na kwotę ${amt(16205.25)}. Płatność została wstrzymana decyzją Zarządu do czasu wyjaśnienia reklamacji zgłoszonej przez magazyn. Pan ${gz.sur(N)} prześle Panu protokół szkody jeszcze dziś. Proszę o cierpliwość – sprawa jest na biurku ${pn.pan(G)}.`,
      ),
    );
    b.push(
      P(
        t`Z poważaniem\n${mw.full(N)}\nSpecjalista ds. rozliczeń przewoźników\n${alfa.cap()}\ntel. ${mw.phone("intl")} | ${alfa.www()}`,
        { align: "left" },
      ),
    );
    b.push(
      mail(
        gz.full(N),
        gz.email(),
        jk.full(N),
        jk.email(),
        null,
        t`środa, ${W.dt("12 lipca 2023 16:47")}`,
        t`Reklamacja – transport z dnia ${date(2023, 7, 7, "num")}`,
      ),
    );
    b.push(P(t`Dzień dobry,`, { align: "left" }));
    b.push(
      P(
        t`w załączeniu protokół szkody nr ${W.ref("ps:07/2023/31", "PS/07/2023/31", "damage-report")}. Przy rozładunku w dniu ${date(2023, 7, 7, "num")} stwierdzono uszkodzenie 4 palet z lodówkami (pęknięte obudowy). Kierowca – p. ${tw.sur(N)} – podpisał protokół bez zastrzeżeń. Wartość szkody szacujemy na ${amt(6830)} netto. Rejestracja pojazdu wg CMR: ${tractor()} / ${trailer()}. Logowanie do platformy awizacji nastąpiło z adresu IP ${W.sensitive("X", "IP_ADDRESS", "83.24.117.92")}, szczegóły pod linkiem ${W.sensitive("U", "URL", "https://awizacje.alfalogistics.pl/zlecenie/2023-07-0417")}.`,
      ),
    );
    b.push(
      P(
        t`${gz.full(N)}\nKierownik Magazynu Centralnego\n${alfa.cap()}, ${W.address("site:alfa-magazyn", "pruszkow").nom()}`,
        { align: "left" },
      ),
    );
    b.push(
      mail(
        jk.full(N),
        jk.email(),
        mw.full(N),
        mw.email(),
        [pn.full(N), pn.email()],
        t`czwartek, ${W.dt("13 lipca 2023 07:58")}`,
        t`RE: Reklamacja – transport z dnia ${date(2023, 7, 7, "num")}`,
      ),
    );
    b.push(P(t`Pani ${new M(mw.ent, "Magdaleno")},`, { align: "left" }));
    b.push(
      P(
        t`nie zgadzam się z reklamacją. Ładunek był zabezpieczony pasami, a uszkodzenia powstały przy rozładunku wózkiem widłowym obsługiwanym przez pracownika magazynu, co mój kierowca zgłosił ustnie. Protokół został podpisany pod presją czasu. Przypominam, że zgodnie z § 2 umowy nr ${umowaNr()} wynagrodzenie jest płatne w terminie 14 dni. Proszę o pilną zapłatę faktur ${fv("FV/2023/05/012")} i ${fv("FV/2023/06/019")} na rachunek ${jkf.iban("nrb")}.`,
      ),
    );
    b.push(P(t`Pozdrawiam\n${jk.first(N)}\n${jkf.full()}\nkom. ${jk.phone("dash")}`, { align: "left" }));
    b.push(
      mail(
        ak.full(N),
        ak.email(),
        mw.full(N),
        mw.email(),
        null,
        t`poniedziałek, ${W.dt("21 sierpnia 2023 11:20")}`,
        t`Faktury ${jk.sur(G)} – prośba o kontakt`,
      ),
    );
    b.push(P(t`Szanowna Pani,`, { align: "left" }));
    b.push(
      P(
        t`piszę w imieniu męża, ${jk.full(G)}, który od ${date(2023, 7, 19, "num")} przebywa na zwolnieniu lekarskim po przebytym zawale (${sick()}), leczonym w ${W.sensitive("O", "ORGANIZATION_NAME", "Mazowieckim Szpitalu Specjalistycznym w Radomiu")}. Mąż prosi o informację, kiedy zostaną zapłacone zaległe faktury. Proszę o kontakt telefoniczny pod numerem ${ak.phone("plain")}. Dla porządku podaję dane męża do korekty w Państwa systemie: PESEL ${jk.peselTypo()} (proszę sprawdzić, w poprzedniej wiadomości mogła być literówka – prawidłowy numer to ${jk.pesel()}).`,
      ),
    );
    b.push(P(t`Z wyrazami szacunku\n${ak.full(N)}`, { align: "left" }));
    b.push(
      mail(
        pn.full(N),
        pn.email(),
        ak.full(N),
        ak.email(),
        [mw.full(N), mw.email()],
        t`wtorek, ${W.dt("22 sierpnia 2023 13:05")}`,
        t`RE: Faktury ${jk.sur(G)} – prośba o kontakt`,
      ),
    );
    b.push(P(t`Szanowna Pani,`, { align: "left" }));
    b.push(
      P(
        t`życzę mężowi szybkiego powrotu do zdrowia. Stanowisko spółki pozostaje jednak niezmienne: dokonamy potrącenia wierzytelności z tytułu szkody w kwocie ${amt(6830)} z wynagrodzeniem ${jk.sur(G)}, a pozostałą kwotę zapłacimy po zakończeniu postępowania reklamacyjnego. Faktura ${fv("FV/2023/07/008")} zostanie zweryfikowana przez dział kontrolingu. Wewnętrznie sprawę prowadzi Pani ${mw.sur(N)}; proszę kontaktować się z nią lub bezpośrednio z ${jk.abbr(I)} po jego powrocie.`,
      ),
    );
    b.push(P(t`${pn.full(N)}\nPrezes Zarządu\n${alfa.full()}\n${alfa.address.nom()}`, { align: "left" }));
    b.push(
      P(
        t`[Notatka wewnętrzna kancelarii: klient ${jk.init(N)} potwierdził telefonicznie, że kierowca ${tw.full(N)} (zam. ${tw.home.nom()}) może być świadkiem; tel. kierowcy ${tw.phone("intl")}. Opłata za autostradę z dnia ${date(2023, 7, 7, "num")} została pobrana z karty firmowej ${W.card("jk-card", rng.fork("card"))}.]`,
        { small: true, align: "left" },
      ),
    );
    docs.push({
      id: "ck-04-korespondencja-email",
      lang: "pl",
      docType: "mixed",
      collection: C,
      generator: "docx-lib",
      title: "Korespondencja e-mail",
      style: { font: "Calibri, Carlito, Arial, sans-serif", size: 11, lh: 1.25, justify: false, docxFont: "Calibri" },
      header: () => [t`Sygn. akt ${sygn()} – załącznik nr 7`],
      footer: null,
      docxMeta: { creator: ab.full(N), lastModifiedBy: es.full(N) },
      blocks: b,
      features: [
        "email-thread",
        "vocative-forms",
        "health-data",
        "invalid-checksum",
        "ip-address",
        "payment-card",
        "first-name-only",
      ],
    });
  }

  // ---------- 5. Demand for payment (PDF, pdfkit producer) ----------
  {
    const b = [];
    b.push(
      P(t`${B(kanc.full())}\n${kancAddr.nom()}\ntel. ${kanc.phone("intl")}, e-mail: ${es.email()}\n${kanc.www()}`, {
        align: "left",
        small: true,
      }),
    );
    b.push(P(t`${W.city("warszawa").nom({ core: false })}, dnia ${date(2023, 9, 4)}`, { align: "right" }));
    b.push(
      P(t`${B(alfa.full())}\n${alfa.address.lines()}\nZarząd Spółki – Prezes Zarządu ${pn.full(N)}`, { align: "left" }),
    );
    b.push(
      P(t`${B("Przesyłka polecona za potwierdzeniem odbioru oraz e-mail:")} ${alfa.email()}`, {
        align: "left",
        small: true,
      }),
    );
    b.push(H("OSTATECZNE PRZEDSĄDOWE WEZWANIE DO ZAPŁATY", 1, { align: "center" }));
    b.push(
      P(
        t`Działając w imieniu i na rzecz Pana ${jk.full(G)}, prowadzącego działalność gospodarczą pod firmą ${jkf.full()} (NIP ${jkf.nip()}), na podstawie pełnomocnictwa z dnia ${date(2023, 8, 28)}, którego kopię załączam, wzywam ${alfa.full()} do zapłaty na rzecz mojego Mocodawcy kwoty ${amt(48345.15)} (słownie: ${amt(48345.15, "words")}) tytułem wynagrodzenia za usługi transportowe wykonane na podstawie umowy nr ${umowaNr()} z dnia ${date(2023, 1, 2)}, wynikającego z następujących faktur VAT:`,
      ),
    );
    b.push(
      TABLE(
        [
          ["Nr faktury", "Data wystawienia", "Termin płatności", "Kwota brutto"],
          [fv("FV/2023/05/012"), date(2023, 5, 31, "num-nor"), date(2023, 6, 14, "num-nor"), amt(16205.25)],
          [fv("FV/2023/06/019"), date(2023, 6, 30, "num-nor"), date(2023, 7, 14, "num-nor"), amt(17810.4)],
          [fv("FV/2023/07/008"), date(2023, 7, 31, "num-nor"), date(2023, 8, 14, "num-nor"), amt(14329.5)],
        ],
        { header: true, widths: [0.28, 0.24, 0.24, 0.24], numCols: [3] },
      ),
    );
    b.push(
      P(
        t`wraz z odsetkami ustawowymi za opóźnienie w transakcjach handlowych liczonymi od dnia następującego po terminie płatności każdej z faktur do dnia zapłaty, a także kwoty stanowiącej równowartość ${W.amount(120, "eur")} tytułem rekompensaty za koszty odzyskiwania należności (${ST.raw("art. 10 ust. 1 pkt 1")} ${act(ACTS[2])}).`,
      ),
    );
    b.push(
      P(
        t`Zapłaty należy dokonać w terminie 7 dni od dnia doręczenia niniejszego wezwania na rachunek bankowy Mocodawcy nr ${jkf.iban()}. Uprzejmie informuję, że numer rachunku ${jkf.ibanTypo()} podany omyłkowo w piśmie Mocodawcy z dnia ${date(2023, 8, 1)} jest nieprawidłowy i nie należy na niego dokonywać wpłat.`,
      ),
    );
    b.push(
      P(
        t`Jednocześnie wskazuję, że podniesiony przez Państwa zarzut potrącenia jest bezzasadny. Reklamacja z dnia ${date(2023, 7, 12)} została zgłoszona przez ${gz.full(A)} po upływie terminu określonego w § 3 ust. 3 umowy, a ponadto Spółka nie wykazała, aby szkoda powstała w czasie przewozu (${ST.kc("6")}). Wierzytelność wzajemna nie jest wymagalna w rozumieniu ${ST.kc("498 § 1")}`,
      ),
    );
    b.push(
      P(
        t`W przypadku bezskutecznego upływu wyznaczonego terminu sprawa zostanie skierowana na drogę postępowania sądowego bez dalszego wezwania, co narazi Spółkę na dodatkowe koszty, w tym koszty zastępstwa procesowego. Niniejsze wezwanie stanowi jednocześnie zaproszenie do mediacji w rozumieniu ${ST.kpc("187 § 1 pkt 3")}`,
      ),
    );
    b.push(P(t`Z poważaniem\n${es.full(N)}\nradca prawny (${barNo()})`, { style: "sig" }));
    b.push(
      P(
        t`Do wiadomości: ${jk.full(N)}, ${jk.home.nom()}\nZałączniki: kopia pełnomocnictwa, kopie faktur, potwierdzenie nadania.`,
        { small: true, align: "left" },
      ),
    );
    docs.push({
      id: "ck-05-wezwanie-do-zaplaty",
      lang: "pl",
      docType: "letter",
      collection: C,
      generator: "pdfkit",
      title: "Wezwanie do zapłaty",
      style: { size: 10.5, lh: 1.3, justify: false, pdfkitFamily: "times", ml: 25, mr: 20 },
      header: null,
      footer: (pg, total) => [
        t`${kanc.full()} · ${kancAddr.nom()} · NIP ${kanc.nip()}${pg ? ` · strona ${pg}/${total}` : ""}`,
      ],
      pdf: { author: es.full(N), creatorApp: "Kancelaria Pro 7" },
      blocks: b,
      features: ["pdfkit-producer", "footer-pii", "invalid-checksum", "multiline-address", "metadata-pii"],
    });
  }

  // ---------- 6. Power of attorney (DOCX) ----------
  {
    const b = [];
    b.push(P(t`${W.city("piaseczno").nom({ core: false })}, dnia ${date(2023, 8, 28)}`, { align: "right" }));
    b.push(H("PEŁNOMOCNICTWO", 0));
    b.push(
      P(
        t`Ja, niżej podpisany ${B(jk.full(N))}, urodzony ${jk.dob("long")} w ${W.city("radom").loc()}, PESEL ${jk.pesel()}, legitymujący się dowodem osobistym seria i numer ${jk.idCard("spaced")}, zamieszkały przy ${jk.home.przyZip()}, prowadzący działalność gospodarczą pod firmą ${jkf.full()} (NIP ${jkf.nip("plain")}, REGON ${jkf.regon()}),`,
      ),
    );
    b.push(P(t`udzielam pełnomocnictwa`, { align: "center", style: "subtitle" }));
    b.push(
      P(
        t`radcy prawnemu ${B(es.full(D))}, wpisanej na listę radców prawnych prowadzoną przez ${generic("Radę Okręgowej Izby Radców Prawnych w Warszawie")} pod numerem ${barNo()}, prowadzącej ${kanc.full()} z siedzibą w ${W.city("warszawa").loc({ core: false })}, ${kancAddr.nom()},`,
      ),
    );
    b.push(
      P(
        t`do reprezentowania mnie we wszystkich czynnościach pozasądowych oraz przed sądami powszechnymi wszystkich instancji, w tym przed ${court("srWaw")} i ${court("soWaw")}, w sprawie przeciwko ${alfa.full()} z siedzibą w ${W.city("warszawa").loc({ core: false })} (KRS ${alfa.krs()}) o zapłatę wynagrodzenia z tytułu umowy nr ${umowaNr()}, a także w postępowaniu zabezpieczającym i egzekucyjnym.`,
      ),
    );
    b.push(
      P(
        t`Pełnomocnictwo obejmuje umocowanie do wszystkich czynności procesowych określonych w ${ST.kpc("91")}, w tym do zawarcia ugody, zrzeczenia się roszczenia lub uznania powództwa, odbioru zasądzonych kwot na rachunek ${jkf.iban()}, a także do udzielania dalszych pełnomocnictw (substytucji).`,
      ),
    );
    b.push(
      P(
        t`Oświadczam, że zostałem poinformowany o przetwarzaniu moich danych osobowych zgodnie z ${act(EU[0])}. Kontakt ze mną: tel. ${jk.phone("plain")}, e-mail ${jk.email()}.`,
      ),
    );
    b.push(P(t`........................................\n(${jk.full(N)})`, { style: "sig" }));
    b.push(
      P(
        t`Opłatę skarbową od pełnomocnictwa w kwocie ${amt(17)} uiszczono w dniu ${date(2023, 8, 28)} na rachunek ${generic("Urzędu Miasta Stołecznego Warszawy")}.`,
        { small: true },
      ),
    );
    b.push(H("PEŁNOMOCNICTWO SUBSTYTUCYJNE", 1, { align: "center" }));
    b.push(
      P(
        t`Działając na podstawie powyższego pełnomocnictwa, udzielam dalszego pełnomocnictwa aplikantowi radcowskiemu ${B(ab.full(D))} (PESEL ${ab.pesel()}) do zastępowania mnie na rozprawach w sprawie o sygn. akt ${sygn()} prowadzonej przez ${court("srWaw")}, XVI Wydział Gospodarczy, w zakresie dopuszczalnym przez ${act("art. 35 ust. 2 ustawy z dnia 6 lipca 1982 r. o radcach prawnych")}.`,
      ),
    );
    b.push(P(t`${es.full(N)}\nradca prawny`, { style: "sig" }));
    b.push(P(t`Przyjmuję pełnomocnictwo – ${ab.full(N)}, tel. ${ab.phone("intl")}`, { align: "left", small: true }));
    docs.push({
      id: "ck-06-pelnomocnictwo",
      lang: "pl",
      docType: "poa",
      collection: C,
      generator: "docx-lib",
      title: "Pełnomocnictwo",
      style: legalStyle,
      header: null,
      footer: null,
      docxMeta: { creator: es.full(N), lastModifiedBy: ab.full(N) },
      blocks: b,
      features: ["id-card", "date-of-birth", "metadata-pii", "substitution"],
    });
  }

  // ---------- 7. Statement of defence (PDF, Chrome) ----------
  {
    const b = [];
    b.push(P(t`${W.city("krakow").nom({ core: false })}, dnia ${date(2023, 11, 20)}`, { align: "right" }));
    b.push(
      P(t`${B(court("srWaw"))}\nXVI Wydział Gospodarczy\n${generic("ul. Czerniakowska 100A, 00-454 Warszawa")}`, {
        align: "left",
      }),
    );
    b.push(P(t`Sygn. akt ${B(sygn())}`, { align: "left" }));
    b.push(
      TABLE(
        [
          [
            B("Powód:"),
            t`${jk.full(N)} prowadzący działalność gospodarczą pod firmą ${jkf.full()}, ${jkf.address.nom()}, NIP ${jkf.nip()}\nreprezentowany przez r.pr. ${es.full(A)}, ${kancAddr.nom()}`,
          ],
          [
            B("Pozwana:"),
            t`${alfa.full()} z siedzibą w ${W.city("warszawa").loc({ core: false })}, ${alfa.address.nom()}, KRS ${alfa.krs()}\nreprezentowana przez adw. ${akk.full(A)}, ${akkAddr.nom()}`,
          ],
          [B("Wartość przedmiotu sporu:"), amt(48345, "pl-int")],
        ],
        { header: false, plain: true, widths: [0.27, 0.73] },
      ),
    );
    b.push(H("ODPOWIEDŹ NA POZEW", 0));
    b.push(P(t`Działając w imieniu pozwanej, na podstawie pełnomocnictwa załączonego do akt, wnoszę o:`));
    b.push(
      P(
        t`1) oddalenie powództwa w całości;\n2) zasądzenie od powoda na rzecz pozwanej kosztów procesu, w tym kosztów zastępstwa procesowego według norm przepisanych, wraz z odsetkami, o których mowa w ${ST.kpc("98 § 1¹")};\n3) dopuszczenie i przeprowadzenie dowodu z zeznań świadków: ${gz.full(G)} (adres do doręczeń: ${alfa.address.nom()}) oraz ${mw.full(G)} (adres jw.) – na okoliczność przebiegu rozładunku w dniu ${date(2023, 7, 7)}, rozmiaru szkody i zgłoszenia reklamacji.`,
        { align: "left" },
      ),
    );
    b.push(H("UZASADNIENIE", 1, { align: "center" }));
    b.push(
      P(
        t`Pozwana nie kwestionuje, że łączyła ją z powodem umowa nr ${umowaNr()}, ani że powód wystawił faktury ${fv("FV/2023/05/012")}, ${fv("FV/2023/06/019")} i ${fv("FV/2023/07/008")}. Pozwana kwestionuje natomiast wysokość dochodzonego roszczenia.`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`W dniu ${date(2023, 7, 7)} przy rozładunku zestawu ${tractor()}/${trailer()} w magazynie pozwanej w ${W.city("pruszkow").loc({ core: false })} stwierdzono uszkodzenie czterech palet z towarem. Kierowca powoda, ${tw.full(N)}, podpisał protokół szkody bez zastrzeżeń. Szkoda została wyceniona na ${amt(6830)} netto. Pismem z dnia ${date(2023, 8, 22)} pozwana złożyła oświadczenie o potrąceniu tej wierzytelności z wierzytelnością powoda, co skutkowało umorzeniem obu wierzytelności do wysokości wierzytelności niższej (${ST.kc("498 § 2")}).`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`Odpowiedzialność przewoźnika za szkodę w przesyłce jest odpowiedzialnością na zasadzie ryzyka (${act("art. 65 ust. 1 ustawy – Prawo przewozowe")}). Wbrew twierdzeniom powoda reklamacja została zgłoszona w terminie – wiadomość ${gz.sur(G)} z dnia ${date(2023, 7, 12)} została wysłana pięć dni po dostawie. Pozwana zwraca również uwagę, że ${jk.init(N)} w korespondencji z dnia ${date(2023, 7, 13)} nie zakwestionował samego faktu uszkodzenia towaru.`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`Niezależnie od powyższego roszczenie o zapłatę faktury ${fv("FV/2023/07/008")} jest przedwczesne, gdyż usługi z ${W.dt("lipca 2023 r.")} zostały wykonane jedynie częściowo – od dnia ${date(2023, 7, 19)} powód nie realizował zleceń, a pozwana musiała zlecić przewozy podmiotowi trzeciemu, tj. ${o("hydro").full()}, ponosząc dodatkowy koszt w wysokości ${amt(3920)}. Pozwana nie kwestionuje, że przyczyną przerwy była choroba powoda, jednak okoliczność ta nie zwalnia go z odpowiedzialności kontraktowej (${ST.kc("471")}). Na marginesie wskazać należy na ${caselaw("wyrok Sądu Najwyższego z dnia 26 maja 2017 r., I CSK 470/16")}.`,
        { indent: true },
      ),
    );
    b.push(P(t`Z uwagi na powyższe wnoszę jak na wstępie.`, { indent: true }));
    b.push(P(t`adw. ${akk.full(N)}\n(${advNo()})`, { style: "sig" }));
    b.push(
      P(
        t`Załączniki: 1) pełnomocnictwo wraz z dowodem uiszczenia opłaty skarbowej; 2) odpis KRS pozwanej; 3) protokół szkody ${W.ref("ps:07/2023/31", "PS/07/2023/31", "damage-report")}; 4) oświadczenie o potrąceniu z dnia ${date(2023, 8, 22, "num")}; 5) odpis odpowiedzi na pozew dla powoda.`,
        { small: true, align: "left" },
      ),
    );
    docs.push({
      id: "ck-07-odpowiedz-na-pozew",
      lang: "pl",
      docType: "letter",
      collection: C,
      generator: "chrome-html",
      title: "Odpowiedź na pozew",
      style: legalStyle,
      header: (pg) =>
        [t`Sygn. akt ${sygn()}`, pg ? t`Odpowiedź na pozew – ${jk.sur(N)} przeciwko ${alfa.cap()}` : null].filter(
          Boolean,
        ),
      footer: (pg, total) => [
        t`Kancelaria Adwokacka adw. ${akk.full(N)} · ${akkAddr.nom()} · tel. ${akk.phone("intl")}${pg ? ` · ${pg}/${total}` : ""}`,
      ],
      blocks: b,
      features: ["header-pii", "footer-pii", "party-table", "surname-only", "initial-surname"],
    });
  }

  // ---------- 8. Judgment with justification (PDF, Chrome) ----------
  {
    const b = [];
    b.push(P(t`Sygn. akt ${sygn()}`, { align: "left" }));
    b.push(H("WYROK", 0));
    b.push(P(t`W IMIENIU ${generic("RZECZYPOSPOLITEJ POLSKIEJ")}`, { style: "subtitle" }));
    b.push(P(t`Dnia ${date(2024, 3, 14)}`, { align: "center" }));
    b.push(
      P(
        t`${court("srWaw")} XVI Wydział Gospodarczy w składzie:\nPrzewodniczący: SSR ${kn.full(N)}\nProtokolant: sekretarz sądowy ${jkr.full(N)}`,
        { align: "left" },
      ),
    );
    b.push(
      P(
        t`po rozpoznaniu w dniu ${date(2024, 2, 29)} na rozprawie sprawy z powództwa ${B(jk.full(G))} prowadzącego działalność gospodarczą pod firmą ${jkf.full()} przeciwko ${B(alfa.full())} z siedzibą w ${W.city("warszawa").loc({ core: false })} o zapłatę`,
      ),
    );
    b.push(
      P(
        t`1. zasądza od pozwanej ${alfa.full()} z siedzibą w ${W.city("warszawa").loc({ core: false })} na rzecz powoda ${jk.full(G)} kwotę ${amt(48345.15)} (${amt(48345.15, "words")}) wraz z odsetkami ustawowymi za opóźnienie w transakcjach handlowych od kwot:\na) ${amt(16205.25)} od dnia ${date(2023, 6, 15)} do dnia zapłaty,\nb) ${amt(17810.4)} od dnia ${date(2023, 7, 15)} do dnia zapłaty,\nc) ${amt(14329.5)} od dnia ${date(2023, 8, 15)} do dnia zapłaty;`,
        { align: "left" },
      ),
    );
    b.push(P(t`2. oddala powództwo w pozostałym zakresie;`, { align: "left" }));
    b.push(
      P(
        t`3. zasądza od pozwanej na rzecz powoda kwotę ${amt(7835)} tytułem zwrotu kosztów procesu, w tym kwotę ${amt(5417)} tytułem kosztów zastępstwa procesowego, wraz z odsetkami ustawowymi za opóźnienie od dnia uprawomocnienia się wyroku do dnia zapłaty.`,
        { align: "left" },
      ),
    );
    b.push(P(t`SSR ${kn.full(N)}`, { style: "sig" }));
    b.push(PAGEBREAK());
    b.push(P(t`Sygn. akt ${sygn()}`, { align: "left" }));
    b.push(H("UZASADNIENIE", 0));
    b.push(
      P(
        t`Pozwem wniesionym w dniu ${date(2023, 10, 3)} powód ${jk.full(N)}, reprezentowany przez radcę prawnego ${es.full(A)}, wniósł o zasądzenie od pozwanej ${alfa.full()} kwoty ${amt(48345.15)} wraz z odsetkami ustawowymi za opóźnienie w transakcjach handlowych oraz rekompensaty za koszty odzyskiwania należności, a także kosztów procesu. W uzasadnieniu wskazał, że na podstawie umowy nr ${umowaNr()} wykonywał na rzecz pozwanej przewozy, za które pozwana nie zapłaciła wynagrodzenia wynikającego z faktur ${fv("FV/2023/05/012")}, ${fv("FV/2023/06/019")} oraz ${fv("FV/2023/07/008")}.`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`Pozwana, reprezentowana przez adwokata ${akk.full(A)}, wniosła o oddalenie powództwa, podnosząc zarzut potrącenia wierzytelności z tytułu szkody w przesyłce w kwocie ${amt(6830)} oraz zarzut częściowego niewykonania umowy w ${W.dt("lipcu 2023 r.")}`,
        { indent: true },
      ),
    );
    b.push(H("Sąd ustalił następujący stan faktyczny:", 2));
    b.push(
      P(
        t`${jk.full(N)} (PESEL ${jk.pesel()}), zamieszkały przy ${jk.home.przy()}, prowadzi jednoosobową działalność gospodarczą w zakresie transportu drogowego rzeczy pod firmą ${jkf.full()}, wpisaną do ${generic("Centralnej Ewidencji i Informacji o Działalności Gospodarczej")}. Powód dysponuje zestawem złożonym z ciągnika siodłowego ${product("Volvo FH")} o numerze rejestracyjnym ${tractor()} i naczepy o numerze rejestracyjnym ${trailer()}. Od ${W.dt("marca 2022 r.")} zatrudnia na podstawie umowy o pracę kierowcę ${tw.full(A)}.`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`W dniu ${date(2023, 1, 2)} powód zawarł z pozwaną ${alfa.full()} z siedzibą w ${W.city("warszawa").loc({ core: false })}, reprezentowaną przez Prezesa Zarządu ${pn.full(A)}, umowę o świadczenie usług transportowych nr ${umowaNr()}. Strony uzgodniły wynagrodzenie w wysokości ${amt(4.2)} netto za kilometr trasy ładownej oraz ${amt(95)} netto za każdą godzinę postoju ponad 4 godziny, płatne w terminie 14 dni od doręczenia faktury (${It("dowód: umowa – k. 12–15")}).`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`W okresie od ${date(2023, 5, 2)} do ${date(2023, 7, 18)} powód wykonał na zlecenie pozwanej łącznie 41 przewozów, za które wystawił faktury: nr ${fv("FV/2023/05/012")} z dnia ${date(2023, 5, 31)} na kwotę ${amt(16205.25)}, nr ${fv("FV/2023/06/019")} z dnia ${date(2023, 6, 30)} na kwotę ${amt(17810.4)} oraz nr ${fv("FV/2023/07/008")} z dnia ${date(2023, 7, 31)} na kwotę ${amt(14329.5)}. Faktury zostały doręczone pozwanej pocztą elektroniczną w dniu ich wystawienia na adres ${alfa.email("faktury")} (${It("dowód: faktury – k. 16–21, wydruki wiadomości e-mail – k. 22–25")}).`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`W dniu ${date(2023, 7, 7)} kierowca powoda ${tw.full(N)} dostarczył do magazynu pozwanej w ${W.city("pruszkow").loc({ core: false })} ładunek 33 palet sprzętu AGD. Rozładunek prowadził pracownik pozwanej przy użyciu wózka widłowego. Po rozładunku kierownik magazynu ${gz.full(N)} sporządził protokół szkody, w którym odnotował pęknięcia obudów urządzeń na czterech paletach. ${tw.sur(N)} podpisał protokół, zgłaszając jednocześnie ustnie, że uszkodzenia powstały podczas rozładunku. Wiadomością e-mail z dnia ${date(2023, 7, 12)} ${gz.sur(N)} przesłał powodowi protokół wraz z wyceną szkody na kwotę ${amt(6830)} netto.`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`W dniu ${date(2023, 7, 19)} powód został przyjęty do szpitala z powodu ${W.health("ostrego zespołu wieńcowego")}. W okresie od ${date(2023, 7, 20)} do ${date(2023, 8, 30)} przebywał na zwolnieniu lekarskim w związku z ${heart()} i nie wykonywał przewozów (${It("dowód: zaświadczenie lekarskie – k. 58, zeznania świadka ", ak.full(G), " – k. 102")}). Wiadomością z dnia ${date(2023, 8, 21)} żona powoda, ${ak.full(N)}, zwróciła się do pozwanej o zapłatę zaległych należności.`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`Pismem z dnia ${date(2023, 8, 22)} pozwana, działając przez Prezesa Zarządu ${pn.full(A)}, złożyła powodowi oświadczenie o potrąceniu wierzytelności z tytułu szkody w kwocie ${amt(6830)} z wierzytelnością powoda z tytułu wynagrodzenia. Pismem z dnia ${date(2023, 9, 4)} pełnomocnik powoda wezwała pozwaną do zapłaty kwoty ${amt(48345.15)} w terminie 7 dni na rachunek bankowy nr ${jkf.iban()}. Wezwanie okazało się bezskuteczne. Do dnia zamknięcia rozprawy pozwana nie zapłaciła ${jk.full(D)} żadnej kwoty, a w wewnętrznej korespondencji pisała o ${jk.full(L)} jako o kontrahencie „nierzetelnym”.`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`Powyższy stan faktyczny Sąd ustalił na podstawie dokumentów złożonych do akt sprawy, których autentyczność i treść nie były kwestionowane przez strony, a także na podstawie zeznań świadków ${tw.full(G)}, ${gz.full(G)}, ${mw.full(G)} i ${ak.full(G)} oraz przesłuchania powoda ${jk.full(G)} w charakterze strony.`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`Sąd dał wiarę zeznaniom świadka ${tw.full(G)}, który w sposób spójny i logiczny opisał przebieg rozładunku w dniu ${date(2023, 7, 7)}. Świadek wskazał, że palety zostały uszkodzone przez widły wózka, a protokół podpisał, ponieważ pracownik magazynu poinformował go, że bez podpisu nie otrzyma potwierdzenia dostawy. Zeznania ${tw.sur(G)} korespondowały z treścią wiadomości e-mail powoda z dnia ${date(2023, 7, 13)}.`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`Zeznania świadka ${gz.full(G)} Sąd uznał za wiarygodne jedynie w części, w jakiej potwierdzały fakt stwierdzenia uszkodzeń. Świadek nie był obecny przy samym rozładunku, a jego relacja co do przyczyn szkody opierała się na informacjach uzyskanych od podległego mu pracownika. Sąd miał również na uwadze, że świadek ${crime()}, co jednak samo w sobie nie dyskwalifikowało jego zeznań. Świadek ${mw.full(N)} nie posiadała wiedzy o przebiegu rozładunku; jej zeznania dotyczyły wyłącznie obiegu faktur w spółce i w tym zakresie były wiarygodne.`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`Zeznania świadka ${ak.full(G)} oraz powoda Sąd uznał za wiarygodne w zakresie dotyczącym stanu zdrowia powoda w okresie od ${date(2023, 7, 19)} do ${date(2023, 8, 30)}, znajdowały one bowiem potwierdzenie w dokumentacji medycznej.`,
        { indent: true },
      ),
    );
    b.push(H("Sąd zważył, co następuje:", 2));
    b.push(
      P(
        t`Powództwo zasługiwało na uwzględnienie w przeważającej części. Bezsporne było, że strony łączyła umowa o świadczenie usług przewozowych, do której zastosowanie znajdują przepisy ${act(ACTS[4])}, a w zakresie nieuregulowanym – przepisy ${act("Kodeksu cywilnego")} o umowie przewozu (${ST.kc("774")} i nast.). Nie było również sporne, że powód wykonał przewozy objęte fakturami, a pozwana nie zapłaciła wynagrodzenia.`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`Zarzut potrącenia nie zasługiwał na uwzględnienie. Zgodnie z ${ST.kc("6")} ciężar udowodnienia faktu spoczywa na osobie, która z faktu tego wywodzi skutki prawne. Pozwana nie wykazała, aby szkoda powstała w czasie od przyjęcia przesyłki do przewozu aż do jej wydania. Z zeznań świadka ${tw.full(G)} wynika, że uszkodzenia powstały w trakcie rozładunku wykonywanego przez pracownika pozwanej, a więc już po wydaniu przesyłki. W takim przypadku odpowiedzialność przewoźnika jest wyłączona. Tożsame stanowisko zajął Sąd Najwyższy w orzeczeniu przywołanym przez pełnomocnika powoda (${caselaw("wyrok Sądu Najwyższego z dnia 19 marca 2019 r., II CSK 14/18")}).`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`Nie zasługiwał również na uwzględnienie zarzut częściowego niewykonania umowy w ${W.dt("lipcu 2023 r.")} Faktura ${fv("FV/2023/07/008")} obejmuje wyłącznie przewozy wykonane do dnia ${date(2023, 7, 18)}, co potwierdziło zestawienie zleceń (k. 26). Przerwa w świadczeniu usług wynikała z nagłej choroby powoda – ${sick()} – a więc z okoliczności, za które powód nie ponosi odpowiedzialności (${ST.kc("471")}). Koszt zlecenia przewozów ${o("hydro").full()} w kwocie ${amt(3920)} nie został zresztą objęty oświadczeniem o potrąceniu.`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`O odsetkach orzeczono na podstawie ${ST.kc("481 § 1")} w zw. z ${act("art. 7 ust. 1 ustawy o przeciwdziałaniu nadmiernym opóźnieniom w transakcjach handlowych")}. Powództwo podlegało oddaleniu w zakresie rekompensaty za koszty odzyskiwania należności, gdyż powód nie wykazał kursu euro przyjętego do przeliczenia, a żądanie w tym zakresie nie zostało należycie sprecyzowane (${ST.kpc("187 § 1 pkt 1")}).`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`O kosztach procesu orzeczono na podstawie ${ST.kpc("100")} zd. 2 w zw. z ${ST.kpc("98 § 1 i 3")}, uznając, że powód uległ jedynie co do nieznacznej części żądania. Na koszty te złożyły się: opłata od pozwu w kwocie ${amt(2418)}, wynagrodzenie pełnomocnika w kwocie ${amt(5400)} ustalone na podstawie ${act(ACTS[3])} oraz opłata skarbowa od pełnomocnictwa w kwocie ${amt(17)}.`,
        { indent: true },
      ),
    );
    b.push(P(t`Mając na uwadze powyższe, orzeczono jak w sentencji.`, { indent: true }));
    b.push(P(t`SSR ${kn.full(N)}`, { style: "sig" }));
    b.push(
      P(
        t`ZARZĄDZENIE\n1. Odnotować w kontrolce uzasadnień.\n2. Odpis wyroku wraz z uzasadnieniem doręczyć pełnomocnikom stron: r.pr. ${es.full(D)} i adw. ${akk.full(D)}.\n3. Kal. 21 dni.\n${W.city("warszawa").nom({ core: false })}, dnia ${date(2024, 3, 28)}\nSSR ${kn.init(N)}`,
        { align: "left", small: true },
      ),
    );
    docs.push({
      id: "ck-08-wyrok-z-uzasadnieniem",
      lang: "pl",
      docType: "judgment",
      collection: C,
      generator: "chrome-html",
      title: "Wyrok XVI GC 1234/23",
      style: legalStyle,
      header: () => null,
      footer: (pg, total) => [t`Sygn. akt ${sygn()} · strona ${String(pg ?? 1)} z ${String(total)}`],
      pdf: { author: jkr.full(N), title: "Wyrok XVI GC 1234/23" },
      blocks: b,
      features: [
        "judgment-structure",
        "health-data",
        "criminal-data",
        "statute-decoys",
        "caselaw-decoys",
        "court-decoys",
        "metadata-pii",
        "inflected-names",
      ],
    });
  }
  return docs;
}
