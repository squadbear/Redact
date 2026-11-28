// Collection "edge": layout / format edge cases for PDF and DOCX extraction.
import { B, H, M, P, PAGEBREAK, TABLE, t } from "../model.mjs";
import { A, G, I, L, N } from "../names.mjs";
import { act, caselaw, court, EU, generic, product, ST } from "./common.mjs";

export function edgeDocs(world, rng) {
  const W = world,
    p = (k) => W.p(k),
    o = (k) => W.o(k);
  const C = "edge";
  const date = (y, m, d, f = "long") => W.date(y, m, d, f);
  const amt = (v, f = "pl") => W.amount(v, f);
  const docs = [];
  const lp = p("pietrzak"),
    jab = p("jablonska"),
    bur = o("bursztyn"),
    es = p("szymanska"),
    kanc = o("kancelaria"),
    zw = p("zielinska"),
    mal = p("malinowski"),
    sik = p("sikora"),
    dud = p("dudek"),
    pawl = p("pawlak"),
    kacz = p("kaczmarek"),
    wrob = p("wrobel");
  const sygnP = () => W.ref("sygn:VI P 318/24", "VI P 318/24", "case-number");

  // ---------- edge-01: two-column page, header/footer PII on every page, tiny-font table, hyphenation, rotated page ----------
  {
    const b = [];
    b.push(H("NOTATKA SŁUŻBOWA – sprawa pracownicza", 0));
    b.push(
      P(
        t`Dotyczy: powództwa ${lp.full(G)} przeciwko ${bur.full()} o przywrócenie do pracy (sygn. akt ${sygnP()}, ${court("srGdPn")}, VI Wydział Pracy i Ubezpieczeń Społecznych).`,
        { align: "left" },
      ),
    );
    b.push(
      P(
        t`Powód ${lp.full(N)}, urodzony ${lp.dob("num")}, PESEL ${lp.pesel()}, zamieszkały przy ${lp.home.przy()}, był zatrudniony w ${bur.decl(L)} na stanowisku kierownika zespołu wdrożeń od ${date(2019, 4, 1)}. Pismem z dnia ${date(2024, 2, 12)} pracodawca, reprezentowany przez członka zarządu ${jab.full(A)}, rozwiązał z nim umowę o pracę bez wypowiedzenia na podstawie ${ST.raw("art. 52 § 1 pkt 1 k.p.")}, zarzucając ciężkie naruszenie podstawowych obowiązków pracowniczych.`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`Pełnomocnikiem powoda jest r.pr. ${es.full(N)} (${kanc.full()}, ${kanc.address.nom()}, tel. ${kanc.phone("intl")}). Kontakt z powodem odbywa się wyłącznie za pośrednictwem pełnomocnika lub pod adresem ${lp.email()}. Powód wskazał, że w okresie wypowiedzenia ${W.health("leczył się z powodu depresji")}, co – jego zdaniem – pracodawca pominął przy ocenie zarzucanych mu uchybień.`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`Wynagrodzenie powoda liczone jak ekwiwalent za urlop wypoczynkowy wynosiło ${amt(14850)} brutto miesięcznie. Powód domaga się przywrócenia do pracy oraz wynagrodzenia za czas pozostawania bez pracy, a ewentualnie odszkodowania w wysokości ${amt(44550)} (${ST.raw("art. 56 § 1 k.p.")}). Pracodawca powołuje się na ${caselaw("wyrok Sądu Najwyższego z dnia 5 października 2012 r., IV CSK 166/12")} oraz na naruszenie ${act("rozporządzenia Parlamentu Europejskiego i Rady (UE) 2016/679")} przez powoda, który miał przesłać na prywatny adres ${lp.email()} bazę danych klientów.`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`Z dokumentów przekazanych przez pracodawcę wynika, że dostęp do systemu CRM odbywał się z adresu IP ${W.sensitive("X", "IP_ADDRESS", "91.198.174.192")} w dniu ${date(2024, 2, 7)} o godz. ${W.dt("23:41")}, a dane zostały pobrane z konta użytkownika ${W.sensitive("X", "ACCOUNT_IDENTIFIER", "lpietrzak.adm")}. Służbowy telefon powoda (IMEI ${W.sensitive("X", "DEVICE_IDENTIFIER", "356938035643809")}) został zwrócony w dniu rozwiązania umowy.`,
        { indent: true },
      ),
    );
    b.push(PAGEBREAK());
    b.push({
      type: "cols",
      blocks: [
        P(
          t`${B("Zeznania świadka ")}${B(zw.full(G))}. Świadek, zatrudniona w dziale kadr, zeznała, że ${lp.sur(N)} w ${W.dt("lutym 2024 r.")} kilkukrotnie pozostawał w biurze po godzinach pracy. Nie widziała jednak, aby kopiował dokumenty. Wskazała, że o incydencie dowiedziała się od ${jab.full(G)}, która poleciła jej przygotowanie pisma rozwiązującego umowę. Świadek potwierdziła, że pismo zostało doręczone powodowi osobiście w siedzibie spółki przy ${bur.address.przy()}.`,
        ),
        P(
          t`${B("Zeznania świadka ")}${B(mal.full(G))}. Świadek, będący klientem pozwanej, zeznał, że w dniu ${date(2024, 2, 9)} otrzymał od ${lp.init(G)} wiadomość z prywatnego adresu e-mail z ofertą współpracy z nowym podmiotem. Wiadomość zawierała numer telefonu ${lp.phone("intl")}. Świadek przekazał tę wiadomość pozwanej, ponieważ – jak wskazał – „${lp.first(N)} zawsze był rzetelny, a ta oferta wydała mi się dziwna”.`,
        ),
        P(
          t`${B("Zeznania świadka ")}${B(sik.full(G))}. Świadek, informatyk pozwanej, opisał sposób rejestrowania logowań w systemie CRM. Wyjaśnił, że eksport danych wymagał uprawnień administratora, które powód posiadał od ${date(2021, 6, 1)}. Według świadka eksport z dnia ${date(2024, 2, 7)} obejmował ${"4 812"} rekordów, w tym dane kontaktowe klientów i historię zamówień. Świadek przyznał, że nie weryfikował, kto faktycznie korzystał z konta.`,
        ),
        P(
          t`${B("Stanowisko powoda")}. Powód zaprzeczył, aby przesyłał bazę danych na prywatny adres. Wyjaśnił, że pracował zdalnie z domu przy ${lp.home.przy()}, a eksport był potrzebny do przygotowania raportu kwartalnego dla ${jab.pan(G)}. Wskazał również, że jego żona, ${dud.full(N)}, może potwierdzić, iż w nocy ${date(2024, 2, 7)} był w domu. Pełnomocnik powoda wniosła o dopuszczenie dowodu z opinii biegłego informatyka.`,
        ),
        P(
          t`${B("Ocena wstępna")}. W ocenie kancelarii zarzut ciężkiego naruszenia obowiązków może się okazać trudny do wykazania, jeżeli pozwana nie przedstawi logów potwierdzających tożsamość osoby dokonującej eksportu. Istotne będzie także ustalenie, czy pracodawca zachował miesięczny termin z ${ST.raw("art. 52 § 2 k.p.")}, liczony od dnia uzyskania wiadomości o okoliczności uzasadniającej rozwiązanie umowy.`,
        ),
      ],
    });
    b.push(PAGEBREAK());
    b.push(H("Załącznik 1 – wykaz pracowników zespołu wdrożeń (dane kadrowe)", 2));
    const staff = [
      lp,
      zw,
      sik,
      pawl,
      kacz,
      wrob,
      p("baran"),
      p("olszewska"),
      p("lis"),
      p("dudek"),
      p("sikora"),
      p("golab"),
    ].filter((x, i, a) => a.indexOf(x) === i);
    const rows = [["Lp.", "Imię i nazwisko", "PESEL", "Adres zamieszkania", "Telefon", "Nr dowodu", "Wynagrodzenie"]];
    staff.forEach((x, i) =>
      rows.push([
        String(i + 1),
        x.rev(),
        x.pesel(),
        x.home ? x.home.nom() : "—",
        x.phone("plain"),
        x.idCard(),
        amt(9000 + 731 * i),
      ]),
    );
    b.push(
      TABLE(rows, { header: true, small: true, widths: [0.04, 0.16, 0.13, 0.3, 0.12, 0.11, 0.14], numCols: [0, 6] }),
    );
    b.push(
      P(
        t`Dane w załączniku przekazał dział kadr (${zw.full(N)}, ${zw.email()}) w dniu ${date(2024, 3, 4)} wyłącznie na potrzeby postępowania.`,
        { small: true, align: "left" },
      ),
    );
    b.push(PAGEBREAK());
    b.push(H("Załącznik 2 – przepisany fragment odręcznego oświadczenia powoda", 2));
    const surG = lp.sur(G);
    surG.fmt = { hy: 5 }; // Pietr-zaka
    const fullD = new M(lp.ent, "Łukaszowi Pietrzakowi", { fmt: { hy: 13 } });
    const burAddr = `${bur.address.prefix}${bur.address.street[1]} ${bur.address.num} ${bur.address.city.c.prep} ${bur.address.city.c.loc}`;
    b.push(
      P(
        t`Ja, ${new M(lp.ent, "Łukasz Pietrzak", { fmt: { hy: 10 } })}, oświadczam, że w dniu ${date(2024, 2, 7)} nie wykonywałem żadnego eksportu danych z systemu CRM spółki ${new M(bur.ent, "Bursztyn Tech S.A.", { fmt: { hy: 5 } })}, a mój służbowy laptop pozostawał w biurze przy ${new M(bur.address.ent, burAddr, { fmt: { hy: 4 + Math.ceil(bur.address.street[1].length / 2) } })}. Hasło do mojego konta znała również asystentka ${new M(pawl.ent, "Beata Pawlak", { fmt: { hy: 9 } })}, która w tym czasie zastępowała ${new M(jab.ent, "Dorotę Jabłońską", { fmt: { hy: 9 } })}. Wnoszę o przesłuchanie świadka ${new M(kacz.ent, "Agnieszki Kaczmarek", { fmt: { hy: 13 } })} oraz o zwrócenie się do dostawcy usług internetowych o dane abonenta przypisane do numeru IP. Pismo dotyczące ${surG} należy kierować na adres pełnomocnika. Zwracam się z prośbą o doręczenie odpisu protokołu bezpośrednio ${fullD} na adres ${lp.email()}.`,
        { wrap: 70 },
      ),
    );
    b.push(P(t`Podpis nieczytelny; data: ${date(2024, 3, 1, "num")}`, { small: true, align: "left" }));
    b.push(PAGEBREAK());
    b.push(H("Załącznik 3 – fragment umowy o pracę (strona obrócona w skanerze)", 2));
    b.push(
      P(
        t`UMOWA O PRACĘ zawarta w dniu ${date(2019, 3, 25)} w ${W.city("gdansk").loc({ core: false })} pomiędzy ${bur.full()} (KRS ${bur.krs()}, NIP ${bur.nip()}), reprezentowaną przez ${jab.full(A)}, a ${lp.full(I)}, PESEL ${lp.pesel()}, zamieszkałym przy ${lp.home.przy()}. Pracownik zostaje zatrudniony na czas nieokreślony na stanowisku kierownika zespołu wdrożeń z wynagrodzeniem zasadniczym ${amt(11200)} brutto miesięcznie, płatnym na rachunek nr ${W.ibanM("PL83 1140 2004 0000 3102 7911 5632")}.`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`Miejscem wykonywania pracy jest siedziba pracodawcy przy ${bur.address.przyZip()} z możliwością pracy zdalnej w miejscu zamieszkania pracownika. Pracownik oświadcza, że zapoznał się z regulaminem pracy oraz z zasadami ochrony danych osobowych zgodnymi z ${act(EU[0])}.`,
        { indent: true },
      ),
    );
    const hdr = (_pg, _total) => [t`Kancelaria ${es.full(N)} · sprawa ${lp.full(N)} / ${bur.cap()} · sygn. ${sygnP()}`];
    const ftr = (pg, total) => [
      t`Poufne – tajemnica zawodowa radcy prawnego. Sporządziła: ${es.init(N)}, ${es.email()}${pg ? ` · str. ${pg}/${total}` : ""}`,
    ];
    docs.push({
      id: "edge-01-uklad-dwukolumnowy-pl",
      lang: "pl",
      docType: "mixed",
      collection: C,
      generator: "chrome-html",
      title: "Notatka – sprawa Pietrzak",
      style: { font: "Georgia, 'Times New Roman', serif", size: 10.5, lh: 1.3, justify: true },
      header: hdr,
      footer: ftr,
      pdf: { rotate: { 5: 90 }, author: es.full(N), title: `Sprawa ${lp.canonical}` },
      expectPages: 5,
      blocks: b,
      features: [
        "header-pii-every-page",
        "footer-pii-every-page",
        "two-column-page",
        "tiny-font-table",
        "hyphenated-pii",
        "rotated-page",
        "pdf-metadata-pii",
        "ip-address",
        "device-id",
        "account-id",
        "health-data",
      ],
    });
  }

  // ---------- edge-02: one scanned (image-only) page inside a text PDF ----------
  {
    const kl = p("kowalski"),
      wz = p("wojcik");
    const b = [];
    b.push(P(t`${W.city("pruszkow").nom({ core: false })}, ${date(2024, 5, 6)}`, { align: "right" }));
    b.push(P(t`${B(o("hydro").full())}\n${o("hydro").address.nom()}`, { align: "left" }));
    b.push(H("Zgłoszenie szkody komunikacyjnej", 1));
    b.push(
      P(
        t`Działając w imieniu własnym, zgłaszam szkodę powstałą w dniu ${date(2024, 4, 29)} na parkingu przy ${W.address("site:edge-parking", "pruszkow").przy()}, gdzie samochód służbowy spółki o numerze rejestracyjnym ${W.plate("WPR 4471C", "WPR 4471C")}, prowadzony przez ${wz.full(A)}, uderzył w mój zaparkowany pojazd marki ${product("Skoda Octavia")} o numerze rejestracyjnym ${W.plate("WPI 52718", "WPI 52718")}. Sprawca przyznał się do winy, co potwierdza oświadczenie stanowiące załącznik do niniejszego pisma (strona 2 – skan).`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`Koszt naprawy oszacowano na ${amt(7340.5)}. Proszę o kontakt pod numerem ${kl.phone("intl")} lub e-mailem ${kl.email()}.`,
        { indent: true },
      ),
    );
    b.push(P(t`${kl.full(N)}`, { style: "sig" }));
    b.push(PAGEBREAK());
    b.push(H("OŚWIADCZENIE SPRAWCY KOLIZJI", 1, { align: "center" }));
    b.push(
      P(
        t`Ja, ${wz.full(N)}, PESEL ${wz.pesel()}, zamieszkały przy ${wz.home.przyZip()}, legitymujący się dowodem osobistym nr ${wz.idCard()}, posiadający prawo jazdy kat. C+E nr ${W.sensitive("I", "DOCUMENT_IDENTIFIER", "00417/19/1421")}, oświadczam, że w dniu ${date(2024, 4, 29)} około godz. ${W.dt("14:20")}, kierując pojazdem marki ${product("Iveco Daily")} o nr rej. ${W.plate("WPR 4471C", "WPR 4471C")}, stanowiącym własność ${o("hydro").full()}, podczas cofania uderzyłem w prawidłowo zaparkowany pojazd o nr rej. ${W.plate("WPI 52718", "WPI 52718")}, należący do ${kl.full(G)}.`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`Pojazd sprawcy jest ubezpieczony w zakresie OC, polisa nr ${W.ref("polisa:907312055841", "907312055841", "insurance-policy")}. Uszkodzeniu uległ lewy tylny błotnik i zderzak. Nikt nie odniósł obrażeń.`,
        { indent: true },
      ),
    );
    b.push(P(t`Podpis sprawcy: ${wz.full(N)}          Podpis poszkodowanego: ${kl.full(N)}`, { align: "left" }));
    b.push(PAGEBREAK());
    b.push(
      P(t`Do wiadomości: ${p("kowalska").full(N)}, współwłaścicielka pojazdu, ${p("kowalska").email()}`, {
        align: "left",
        small: true,
      }),
    );
    b.push(
      P(t`W załączeniu: dokumentacja zdjęciowa (6 zdjęć), skan oświadczenia sprawcy, kopia dowodu rejestracyjnego.`, {
        align: "left",
        small: true,
      }),
    );
    docs.push({
      id: "edge-02-zeskanowana-strona-pl",
      lang: "pl",
      docType: "letter",
      collection: C,
      generator: "chrome-html",
      title: "Zgłoszenie szkody",
      style: { font: "Arial, Helvetica, sans-serif", size: 11, lh: 1.35, justify: false },
      header: null,
      footer: null,
      pdf: { imagePages: [2] },
      expectPages: 3,
      blocks: b,
      features: ["image-only-page", "mixed-text-and-scan", "vehicle-plates", "driving-licence"],
    });
  }

  // ---------- edge-03: fully image-only PDF ----------
  {
    const kc = p("kaczmarek"),
      zb = p("zareba");
    const b = [];
    b.push(H("PROTOKÓŁ ZDAWCZO-ODBIORCZY LOKALU", 1, { align: "center" }));
    b.push(
      P(t`sporządzony w dniu ${date(2024, 9, 30)} w ${W.city("warszawa").loc({ core: false })}`, { align: "center" }),
    );
    b.push(
      P(
        t`Wynajmujący: ${kc.full(N)}, PESEL ${kc.pesel()}, zam. ${kc.home.nom()}, tel. ${kc.phone("intl")}.\nNajemca: ${zb.full(N)}, PESEL ${zb.pesel()}, dowód osobisty ${zb.idCard()}, e-mail ${zb.email()}.`,
        { align: "left" },
      ),
    );
    b.push(
      P(
        t`Przedmiot najmu: lokal mieszkalny nr 14 położony przy ${W.address("site:edge-lokal", "warszawa").przyZip()}, dla którego prowadzona jest księga wieczysta nr ${W.kw("edge-lokal", rng.fork("kw"))}. Stan liczników w dniu przekazania: energia elektryczna 18 412 kWh, woda zimna 312,4 m³, woda ciepła 141,8 m³.`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`Kaucja w wysokości ${amt(6400)} zostanie zwrócona najemcy na rachunek ${W.ibanM("PL10 1050 0099 7603 1234 5678 9123")} w terminie 30 dni. Najemca przekazał 3 komplety kluczy oraz pilot do bramy garażu (miejsce postojowe nr 7, pojazd ${W.plate("WE 845KM", "WE 845KM")}).`,
        { indent: true },
      ),
    );
    b.push(
      P(
        t`Uwagi: ściany w pokoju dziennym wymagają odmalowania; uszkodzona listwa przypodłogowa w przedpokoju. Strony nie zgłaszają innych zastrzeżeń.`,
        { indent: true },
      ),
    );
    b.push(
      TABLE(
        [
          ["Wynajmujący", "Najemca"],
          [kc.full(N), zb.full(N)],
        ],
        { header: true, plain: true, widths: [0.5, 0.5] },
      ),
    );
    b.push(PAGEBREAK());
    b.push(H("Załącznik – oświadczenie o stanie zdrowia najemcy (do celów ubezpieczenia OC)", 2));
    b.push(
      P(
        t`Oświadczam, że ${zb.full(N)} ${W.health("choruje na padaczkę i przyjmuje leki przeciwpadaczkowe")}, w związku z czym w lokalu zainstalowano czujnik dymu z powiadomieniem na numer ${zb.phone("plain")}. Osobą kontaktową w nagłych wypadkach jest ${p("wysocka").full(N)}, tel. ${p("wysocka").phone("intl")}.`,
        { indent: true },
      ),
    );
    docs.push({
      id: "edge-03-pdf-tylko-obraz-pl",
      lang: "pl",
      docType: "contract",
      collection: C,
      generator: "chrome-html",
      title: "Protokół zdawczo-odbiorczy (skan)",
      style: { font: "'Courier New', Courier, monospace", size: 11, lh: 1.35, justify: false },
      header: null,
      footer: null,
      pdf: { imageOnly: true },
      expectPages: 2,
      blocks: b,
      features: ["image-only-pdf", "no-text-layer", "health-data", "invalid-checksum"],
    });
  }

  // ---------- edge-04: English service agreement, pdfkit producer, PII in running header/footer ----------
  {
    const hc = o("harbor"),
      bt = o("bursztyn"),
      ec = p("carter"),
      ob = p("bennett"),
      lpz = lp;
    const b = [];
    b.push(H("SERVICE AGREEMENT", 0));
    b.push(
      P(t`This Service Agreement (the "Agreement") is made on ${date(2025, 1, 15, "en")} between:`, { align: "left" }),
    );
    b.push(
      P(
        t`(1) ${B(hc.full())}, a limited liability partnership registered in England and Wales under number ${hc.companyNo()}, whose registered office is at ${hc.address.nom()} ("Consultant"), represented by ${ec.full(N)}, Partner; and`,
        { align: "left" },
      ),
    );
    b.push(
      P(
        t`(2) ${B(bt.full())}, a joint-stock company incorporated in Poland, KRS ${bt.krs()}, VAT ID ${bt.nip("eu")}, whose registered office is at ${bt.address.nom()} ("Client"), represented by ${jab.full(N)}, Member of the Management Board.`,
        { align: "left" },
      ),
    );
    b.push(H("1. Services", 2));
    b.push(
      P(
        t`1.1 The Consultant shall provide data-protection advisory services, including a gap analysis under ${act("Regulation (EU) 2016/679")} and the UK GDPR, the preparation of records of processing activities and staff training ("Services"), as further described in Schedule 1.`,
        { align: "left" },
      ),
    );
    b.push(
      P(
        t`1.2 The Consultant's lead adviser shall be ${ob.full(N)} (${ob.email()}, ${ob.phone("intl")}). The Client's point of contact shall be ${lpz.full(N)}, Head of Implementation (${lpz.email()}).`,
        { align: "left" },
      ),
    );
    b.push(H("2. Fees and payment", 2));
    b.push(
      P(
        t`2.1 The Client shall pay a fixed fee of ${amt(38500, "en")} plus VAT, if applicable, in three instalments: ${amt(15400, "en")} on signature, ${amt(11550, "en")} on delivery of the gap analysis and ${amt(11550, "en")} on completion of training.`,
        { align: "left" },
      ),
    );
    b.push(
      P(
        t`2.2 Invoices are payable within 30 days to the Consultant's account IBAN ${hc.iban()}. Late payments bear interest under the ${act("Late Payment of Commercial Debts (Interest) Act 1998")}.`,
        { align: "left" },
      ),
    );
    b.push(H("3. Confidentiality", 2));
    b.push(
      P(
        t`3.1 Each party shall keep confidential all information disclosed by the other party, including personal data of employees and customers. The Consultant acknowledges that the Client's employee files (for example the file of ${jab.full(N)}, born ${jab.dob("en")}) contain special-category data.`,
        { align: "left" },
      ),
    );
    b.push(
      P(
        t`3.2 The obligations in this clause survive termination for five (5) years. Nothing in this Agreement prevents disclosure required by law or by a competent authority, including the ${generic("Information Commissioner's Office")} or the ${generic("Prezes Urzędu Ochrony Danych Osobowych")}.`,
        { align: "left" },
      ),
    );
    b.push(H("4. Term and termination", 2));
    b.push(
      P(
        t`4.1 This Agreement commences on ${date(2025, 2, 1, "en")} and ends on ${date(2025, 7, 31, "en")} unless terminated earlier by either party on thirty (30) days' written notice sent to: for the Consultant – ${ec.full(N)}, ${hc.address.nom()}; for the Client – ${jab.full(N)}, ${bt.address.nom()}.`,
        { align: "left" },
      ),
    );
    b.push(
      P(
        t`4.2 This Agreement is governed by the laws of England and Wales. The courts of England have exclusive jurisdiction, without prejudice to ${caselaw("Case C-311/18")} principles on international transfers.`,
        { align: "left" },
      ),
    );
    b.push(H("Schedule 1 – Workshop plan", 2));
    b.push(
      TABLE(
        [
          ["Date", "Topic", "Trainer", "Venue"],
          [date(2025, 2, 18, "en"), "GDPR basics for managers", ob.full(N), bt.address.nom()],
          [date(2025, 3, 11, "en"), "Data subject requests", ec.full(N), "online (Teams)"],
          [date(2025, 4, 8, "en"), "Breach notification drill", ob.full(N), bt.address.nom()],
          [date(2025, 5, 20, "en"), "Vendor due diligence", ec.full(N), "online (Teams)"],
        ],
        { header: true, widths: [0.18, 0.32, 0.2, 0.3] },
      ),
    );
    b.push(
      P(
        t`Signed for and on behalf of ${hc.full()}: ${ec.full(N)}, Partner\nSigned for and on behalf of ${bt.full()}: ${jab.full(N)}, Member of the Management Board`,
        { align: "left" },
      ),
    );
    docs.push({
      id: "edge-04-service-agreement-pdfkit-en",
      lang: "en",
      docType: "contract",
      collection: C,
      generator: "pdfkit",
      title: "Service Agreement",
      style: { size: 10.5, lh: 1.35, justify: false, pdfkitFamily: "georgia", ml: 22, mr: 22 },
      header: (_pg) => [t`CONFIDENTIAL – ${hc.full()} / ${bt.full()} – prepared by ${ob.full(N)}`],
      footer: (pg, total) => [t`Contact: ${ec.email()} · ${ec.phone("intl")}${pg ? ` · Page ${pg} of ${total}` : ""}`],
      pdf: { author: ob.full(N), creatorApp: "LegalDraft Studio" },
      blocks: b,
      features: ["pdfkit-producer", "header-pii-every-page", "footer-pii-every-page", "english", "pdf-metadata-pii"],
    });
  }

  // ---------- edge-05: DOCX feature torture test ----------
  {
    const kl = p("kowalski"),
      ak = p("kowalska"),
      wd = p("wysocka"),
      am = p("mazur");
    const when = "2025-03-14T10:22:00Z";
    const b = [];
    b.push(H("Ugoda pozasądowa (projekt do uzgodnienia)", 0));
    // split runs inside a word / identifier
    b.push(
      P(
        t`zawarta pomiędzy ${new M(kl.ent, "Janem Kowalskim", {
          fmt: {
            split: [
              { len: 9, b: true },
              { len: 6, i: true },
            ],
          },
        })}, PESEL ${new M(kl.pesel().ent, kl.peselValue, { valid: true, fmt: { split: [{ len: 6 }, { len: 5, b: true }] } })}, a ${o("alfa").full()}, reprezentowaną przez ${new M(p("nowakp").ent, "Piotra Nowaka", { fmt: { split: [{ len: 2 }, { len: 4, u: true }, { len: 1 }, { len: 6, b: true }] } })} – Prezesa Zarządu.`,
        { align: "left" },
      ),
    );
    // footnote + comment
    b.push(
      P(
        [
          ...t`1. Strony zgodnie ustalają, że zadłużenie ${o("alfa").short()} wobec ${kl.full(G)}`,
          { t: "", fnRef: 1 },
          ...t` wynosi ${amt(48345.15)}.`,
        ],
        { align: "left" },
      ),
    );
    b.push(
      P(
        [
          { t: "", cmStart: 0 },
          ...t`2. Pozwana zapłaci kwotę ugodową w dwóch ratach na rachunek ${o("jkusl").iban()} wskazany przez ${kl.sur(A)}`,
          { t: "", cmEnd: 0 },
          ...t`, przy czym pierwsza rata jest płatna do dnia ${date(2025, 4, 30)}.`,
        ],
        { align: "left" },
      ),
    );
    // tracked insertion + deletion with PII
    b.push(
      P(
        [
          ...t`3. Korespondencję w sprawie wykonania ugody strony kierują: po stronie powoda do `,
          { t: "r.pr. ", tr: "del", author: am, date: when, trId: 11 },
          new M(p("szymanska").ent, "Ewy Szymańskiej", { fmt: { tr: "del", author: am, date: when, trId: 12 } }),
          { t: "apl. radc. ", tr: "ins", author: am, date: when, trId: 13 },
          new M(p("baran").ent, "Adama Barana", { fmt: { tr: "ins", author: am, date: when, trId: 14 } }),
          { t: " (e-mail: ", tr: "ins", author: am, date: when, trId: 15 },
          new M(p("baran").email().ent, p("baran").emailValue, {
            fmt: { tr: "ins", author: am, date: when, trId: 16 },
          }),
          { t: ")", tr: "ins", author: am, date: when, trId: 17 },
          ...t`, a po stronie pozwanej do `,
          new M(p("wisniewska").ent, "Magdaleny Wiśniewskiej-Sobczak", {
            fmt: { tr: "del", author: wd, date: when, trId: 18 },
          }),
          new M(p("nowakp").ent, "Piotra Nowaka", { fmt: { tr: "ins", author: wd, date: when, trId: 19 } }),
          ...t` (tel. `,
          new M(p("nowakp").phone("intl").ent, p("nowakp").phone("intl").text, {
            fmt: { tr: "del", author: wd, date: when, trId: 20 },
          }),
          new M(p("nowakp").phone("plain").ent, p("nowakp").phone("plain").text, {
            fmt: { tr: "ins", author: wd, date: when, trId: 21 },
          }),
          ...t`).`,
        ],
        { align: "left" },
      ),
    );
    // mailto hyperlink
    b.push(
      P(
        t`4. Potwierdzenia przelewów należy przesyłać na adres ${new M(kl.email().ent, kl.emailValue, { fmt: { link: "mailto:" + kl.emailValue } })} oraz do wiadomości ${new M(ak.email().ent, ak.emailValue, { fmt: { link: "mailto:" + ak.emailValue } })}. Wzór potwierdzenia: ${W.sensitive("U", "URL", "https://www.transport-kowalski.pl/dokumenty/ugoda-wzor.pdf")}.`,
        { align: "left" },
      ),
    );
    // table
    b.push(
      TABLE(
        [
          ["Rata", "Termin", "Kwota", "Odbiorca"],
          ["I", date(2025, 4, 30, "num-nor"), amt(24172.58), kl.full(N)],
          ["II", date(2025, 6, 30, "num-nor"), amt(24172.57), kl.full(N)],
        ],
        { header: true, widths: [0.1, 0.25, 0.25, 0.4], numCols: [2] },
      ),
    );
    // text box
    b.push({
      type: "textbox",
      blocks: [
        P(
          t`${B("Uwaga dla klienta:")} proszę o weryfikację numeru PESEL ${kl.pesel()} i adresu ${kl.home.nom()} przed podpisaniem. Kontakt: ${p("szymanska").phone("intl")}.`,
          { align: "left" },
        ),
      ],
    });
    b.push(
      P(
        t`5. Ugoda wchodzi w życie z dniem podpisania i wyczerpuje wszelkie roszczenia stron wynikające z umowy nr ${W.ref("umowa:17/2023", "17/2023", "contract-number")}, z zastrzeżeniem ${ST.kc("917")}.`,
        { align: "left" },
      ),
    );
    b.push(
      P(t`${B("Za powoda:")} ${kl.full(N)}          ${B("Za pozwaną:")} ${p("nowakp").full(N)}`, { align: "left" }),
    );
    docs.push({
      id: "edge-05-docx-funkcje-pl",
      lang: "pl",
      docType: "contract",
      collection: C,
      generator: "docx-lib",
      title: "Ugoda – projekt",
      style: { font: "Calibri, Carlito, Arial, sans-serif", size: 11, lh: 1.3, justify: false, docxFont: "Calibri" },
      header: () => [
        t`PROJEKT – ${kl.upper()} / ${o("alfa").upper()} – wersja robocza przygotowana przez ${p("szymanska").full(A)}`,
      ],
      footer: () => [t`${o("kancelaria").full()} · ${o("kancelaria").address.nom()} · ${p("szymanska").email()}`],
      footnotes: {
        1: t`Powód prowadzi działalność pod firmą ${o("jkusl").full()}, NIP ${o("jkusl").nip()}, adres: ${kl.home.nom()}.`,
      },
      comments: [
        {
          id: 0,
          author: wd,
          date: new Date(when),
          runs: t`Czy ${kl.full(N)} potwierdził ten rachunek? Dzwoniłam pod ${kl.phone("plain")} – brak odpowiedzi. ${wd.first(N)}`,
        },
      ],
      tracked: true,
      docxMeta: { creator: p("szymanska").full(N), lastModifiedBy: am.full(N), description: "Ugoda Kowalski – Alfa" },
      blocks: b,
      features: [
        "split-runs",
        "header-pii",
        "footer-pii",
        "footnotes",
        "comments",
        "comment-author-pii",
        "tracked-insert",
        "tracked-delete",
        "textbox",
        "table",
        "mailto-hyperlink",
        "core-properties-pii",
      ],
    });
  }

  // ---------- edge-06: English NDA with tracked changes & comments ----------
  {
    const hc = o("harbor"),
      ter = o("termex"),
      ec = p("carter"),
      dh = p("hughes"),
      kp = p("kepa"),
      ob = p("bennett");
    const when = "2025-05-02T08:15:00Z";
    const b = [];
    b.push(H("MUTUAL NON-DISCLOSURE AGREEMENT", 0));
    b.push(
      P(
        t`This Agreement is entered into on ${date(2025, 5, 2, "en")} by and between ${B(hc.full())} (company no. ${hc.companyNo()}), ${hc.address.nom()}, and ${B(ter.full())}, a company incorporated in Poland under KRS no. ${ter.krs()}, with its registered office at ${ter.address.nom()}, represented by ${kp.full(N)}.`,
        { align: "left" },
      ),
    );
    b.push(H("1. Purpose", 2));
    b.push(
      P(
        t`The parties wish to evaluate a potential collaboration concerning heat-pump control software (the "Purpose"). Each party may disclose Confidential Information to the other solely for the Purpose.`,
        { align: "left" },
      ),
    );
    b.push(H("2. Confidential Information", 2));
    b.push(
      P(
        [
          { t: "", cmStart: 0 },
          ...t`"Confidential Information" means any information disclosed by a party, including technical data, customer lists and personal data within the meaning of ${act("Regulation (EU) 2016/679")}`,
          { t: "", cmEnd: 0 },
          ...t`. Personal data shall be disclosed only where strictly necessary and shall be pseudonymised where possible.`,
        ],
        { align: "left" },
      ),
    );
    b.push(H("3. Notices", 2));
    b.push(
      P(
        [
          ...t`Notices shall be sent to: for ${hc.short()} – `,
          new M(ec.ent, "Emily Carter", { fmt: { tr: "del", author: dh, date: when, trId: 31 } }),
          new M(ob.ent, "Oliver Bennett", { fmt: { tr: "ins", author: dh, date: when, trId: 32 } }),
          ...t` (`,
          new M(ec.email().ent, ec.emailValue, {
            fmt: { tr: "del", author: dh, date: when, trId: 33, link: "mailto:" + ec.emailValue },
          }),
          new M(ob.email().ent, ob.emailValue, {
            fmt: { tr: "ins", author: dh, date: when, trId: 34, link: "mailto:" + ob.emailValue },
          }),
          ...t`); for ${ter.decl(N)} – ${kp.full(N)} (${kp.email()}, ${kp.phone("intl")}).`,
        ],
        { align: "left" },
      ),
    );
    b.push(H("4. Term", 2));
    b.push(
      P(
        [
          ...t`This Agreement remains in force for `,
          { t: "two (2)", tr: "del", author: dh, date: when, trId: 35 },
          { t: "three (3)", tr: "ins", author: dh, date: when, trId: 36 },
          ...t` years from ${date(2025, 5, 2, "en")}. It is governed by English law; the courts of London have exclusive jurisdiction.`,
        ],
        { align: "left" },
      ),
    );
    b.push(
      P(t`Signed: ${ec.full(N)} (Partner, ${hc.full()})          Signed: ${kp.full(N)} (Prokurent, ${ter.full()})`, {
        align: "left",
      }),
    );
    docs.push({
      id: "edge-06-nda-tracked-changes-en",
      lang: "en",
      docType: "nda",
      collection: C,
      generator: "docx-lib",
      title: "Mutual NDA",
      style: { font: "Calibri, Carlito, Arial, sans-serif", size: 11, lh: 1.3, justify: false, docxFont: "Calibri" },
      header: () => [t`DRAFT v3 – reviewed by ${dh.full(N)} – ${dh.phone("intl")}`],
      footer: () => [t`${hc.full()} · ${hc.www("https")}`],
      comments: [
        {
          id: 0,
          author: ec,
          date: new Date(when),
          runs: t`Daniel – please confirm with ${kp.full(N)} whether ${ter.short()} will share employee data at all. ${ec.first(N)}`,
        },
      ],
      tracked: true,
      docxMeta: { creator: ec.full(N), lastModifiedBy: dh.full(N) },
      blocks: b,
      features: [
        "tracked-insert",
        "tracked-delete",
        "comments",
        "comment-author-pii",
        "mailto-hyperlink",
        "core-properties-pii",
        "english",
      ],
    });
  }
  return docs;
}
