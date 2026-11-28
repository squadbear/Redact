// Benchmark corpus for the inference research (all personal data below is fictitious).
// AGREEMENT_TEXTS: 36 varied snippets (PL/EN/DE + FR/ES/IT/CS/NL) from court judgments, contracts, powers of attorney,
// invoices and e-mails, dense in names, IDs, IBANs, addresses, phones, e-mails, dates and amounts.
// POLISH_PAGE: ~3000 chars of Polish legal prose (one typical A4 page) for tokens-per-page.

export const AGREEMENT_TEXTS = [
  // ---------------------------------------------------------------- Polish
  {
    id: "pl-judgment-1",
    lang: "pl",
    text: `Sygn. akt I C 1234/21

WYROK
W IMIENIU RZECZYPOSPOLITEJ POLSKIEJ

Dnia 14 marca 2022 r. Sąd Rejonowy dla Krakowa-Śródmieścia w Krakowie, I Wydział Cywilny, w składzie: Przewodniczący SSR Anna Wiśniewska, Protokolant Katarzyna Lis, po rozpoznaniu w dniu 28 lutego 2022 r. w Krakowie na rozprawie sprawy z powództwa Jana Kowalskiego przeciwko Markowi Nowakowi o zapłatę zasądza od pozwanego Marka Nowaka na rzecz powoda Jana Kowalskiego kwotę 12 500,00 zł (dwanaście tysięcy pięćset złotych) wraz z ustawowymi odsetkami za opóźnienie od dnia 1 czerwca 2021 r. do dnia zapłaty.`,
  },
  {
    id: "pl-judgment-2",
    lang: "pl",
    text: `UZASADNIENIE
Powód Jan Kowalski (PESEL 85010112345), zamieszkały w Krakowie przy ul. Długiej 5/12, 31-147 Kraków, wniósł o zasądzenie od pozwanego Marka Nowaka kwoty 12 500 zł tytułem zwrotu pożyczki udzielonej w dniu 3 stycznia 2020 r. Pozwany, prowadzący działalność gospodarczą pod firmą „Nowak-Bud” Marek Nowak (NIP 6762345678, REGON 123456785), nie stawił się na rozprawę. Kowalskiemu przysługuje roszczenie, gdyż Nowak nie zwrócił pożyczki w terminie. Świadek Ewa Zielińska zeznała, że widziała przekazanie pieniędzy w mieszkaniu Kowalskich.`,
  },
  {
    id: "pl-contract-1",
    lang: "pl",
    text: `UMOWA NAJMU LOKALU MIESZKALNEGO
zawarta w dniu 1 września 2023 r. w Warszawie pomiędzy:
Panią Magdaleną Kaczmarek, legitymującą się dowodem osobistym serii ABC 123456, PESEL 90061507891, zamieszkałą przy ul. Marszałkowskiej 84/92 m. 15, 00-514 Warszawa, zwaną dalej „Wynajmującym”,
a
Panem Tomaszem Wójcikiem, PESEL 92112203456, tel. +48 601 234 567, e-mail: tomasz.wojcik92@gmail.com, zwanym dalej „Najemcą”.
§ 1. Wynajmujący oddaje Najemcy do używania lokal mieszkalny nr 7 położony w budynku przy ul. Puławskiej 12 w Warszawie, dla którego Sąd Rejonowy dla Warszawy-Mokotowa prowadzi księgę wieczystą nr WA2M/00012345/6.`,
  },
  {
    id: "pl-contract-2",
    lang: "pl",
    text: `§ 4. Czynsz najmu wynosi 3 200,00 zł (słownie: trzy tysiące dwieście złotych) miesięcznie i płatny jest z góry do 10. dnia każdego miesiąca na rachunek bankowy Wynajmującego nr PL61 1090 1014 0000 0712 1981 2874 prowadzony w Santander Bank Polska S.A. Najemca wpłaca kaucję w wysokości 6 400 zł. W razie zwłoki Wynajmujący może wypowiedzieć umowę. Korespondencję należy kierować na adres: Magdalena Kaczmarek, ul. Marszałkowska 84/92 m. 15, 00-514 Warszawa.`,
  },
  {
    id: "pl-poa",
    lang: "pl",
    text: `PEŁNOMOCNICTWO
Ja, niżej podpisana Barbara Lewandowska, córka Stanisława, urodzona 12.04.1961 r. w Lublinie, legitymująca się dowodem osobistym nr DAX 987654, zamieszkała w Lublinie przy ul. Narutowicza 33/4, udzielam pełnomocnictwa adwokatowi Piotrowi Zalewskiemu (Kancelaria Adwokacka Piotr Zalewski, ul. Krakowskie Przedmieście 47, 20-076 Lublin, wpisanemu na listę adwokatów Okręgowej Rady Adwokackiej w Lublinie pod nr LUB/Adw/1234) do reprezentowania mnie w sprawie o podział majątku wspólnego toczącej się przed Sądem Okręgowym w Lublinie pod sygn. akt I Ns 567/23.`,
  },
  {
    id: "pl-invoice-1",
    lang: "pl",
    text: `FAKTURA VAT nr FV/2024/03/0157
Data wystawienia: 15.03.2024    Data sprzedaży: 15.03.2024    Termin płatności: 29.03.2024
Sprzedawca: TECHSERWIS Sp. z o.o., ul. Przemysłowa 14, 61-579 Poznań, NIP: 779-23-45-678, KRS 0000456789
Nabywca: Biuro Rachunkowe Anna Dąbrowska, ul. Słoneczna 3, 62-020 Swarzędz, NIP: 7772345612
Lp. | Nazwa | Ilość | Cena netto | VAT | Wartość brutto
1 | Serwis drukarki HP LaserJet M404 | 1 | 450,00 | 23% | 553,50
2 | Toner CF259A | 2 | 289,00 | 23% | 710,94
Razem do zapłaty: 1 264,44 zł
Rachunek: mBank S.A. 12 1140 2004 0000 3102 7654 3210
Wystawił: Krzysztof Pawlak, tel. 61 852 33 10`,
  },
  {
    id: "pl-email",
    lang: "pl",
    text: `Od: Agnieszka Szymańska <a.szymanska@kancelaria-szymanska.pl>
Do: Robert Jankowski <robert.jankowski@onet.pl>
Data: wtorek, 7 maja 2024 10:42
Temat: Sprawa VIII GC 789/24 – termin rozprawy

Szanowny Panie Robercie,
uprzejmie informuję, że Sąd Okręgowy w Gdańsku wyznaczył termin rozprawy na 18 czerwca 2024 r., godz. 11:30, sala 214. Proszę o przesłanie skanu dowodu rejestracyjnego pojazdu o numerze rejestracyjnym GD 4521K oraz polisy OC nr 908765432101. W razie pytań proszę dzwonić pod nr 58 301 22 45 lub 502 118 909.
Z poważaniem
Agnieszka Szymańska, radca prawny`,
  },
  {
    id: "pl-notarial",
    lang: "pl",
    text: `Repertorium A nr 4567/2023
AKT NOTARIALNY
Dnia dwudziestego drugiego listopada dwa tysiące dwudziestego trzeciego roku (22.11.2023 r.) przed notariuszem Michałem Kamińskim, prowadzącym Kancelarię Notarialną we Wrocławiu przy ulicy Świdnickiej 18, stawili się:
1. Zofia Mazur, córka Józefa i Heleny, PESEL 58030312345, zamieszkała: 50-001 Wrocław, ul. Ruska 51/3,
2. Adam Krawczyk, syn Andrzeja i Teresy, PESEL 87072498765, zamieszkały: 53-333 Wrocław, ul. Powstańców Śląskich 95/12,
których tożsamość notariusz ustalił na podstawie dowodów osobistych CBA 345678 i CDE 901234.`,
  },
  {
    id: "pl-criminal",
    lang: "pl",
    text: `Sygn. akt II K 345/22
Oskarżony Damian Wróblewski, syn Ryszarda, ur. 3 lipca 1995 r. w Radomiu, był uprzednio karany wyrokiem Sądu Rejonowego w Radomiu z dnia 12.05.2019 r. (sygn. II K 1022/18) za przestępstwo z art. 279 § 1 k.k. Z opinii biegłego psychiatry dr. Leszka Górskiego wynika, że oskarżony cierpi na zaburzenia depresyjne, lecz w chwili czynu miał zachowaną poczytalność. Pokrzywdzona Monika Adamczyk doznała obrażeń ciała w postaci złamania kości promieniowej.`,
  },
  {
    id: "pl-hr",
    lang: "pl",
    text: `ŚWIADECTWO PRACY
1. Stwierdza się, że Pani Joanna Pietrzak, imiona rodziców: Marek, Elżbieta, urodzona 23.09.1988 r., PESEL 88092312340, była zatrudniona w Zakładach Mięsnych „Smak” S.A. z siedzibą w Łodzi, ul. Piotrkowska 120, w okresie od 01.02.2015 r. do 31.12.2023 r. w pełnym wymiarze czasu pracy na stanowisku starszej księgowej. Pracownica była członkiem NSZZ „Solidarność”. Wynagrodzenie zasadnicze wynosiło 7 850,00 zł brutto.`,
  },
  {
    id: "pl-court-letter",
    lang: "pl",
    text: `Sąd Okręgowy w Poznaniu
XII Wydział Cywilny Rodzinny
al. Marcinkowskiego 32, 61-745 Poznań

Poznań, dnia 9 października 2023 r.
Sygn. akt XII C 2211/23

WEZWANIE
Sąd wzywa pozwanego Grzegorza Sikorę (adres: os. Bolesława Chrobrego 14/56, 60-681 Poznań) do złożenia odpowiedzi na pozew w terminie 14 dni. Pozew wniosła Beata Sikora z d. Michalak, reprezentowana przez r.pr. Natalię Baran. Numer konta do wpłat sądowych: 54 1010 1469 0055 4022 3100 0000.`,
  },
  {
    id: "pl-short",
    lang: "pl",
    text: `Kontakt: Jan Kowalski, tel. 600 123 456, jan.kowalski@example.pl, ul. Długa 5, 00-238 Warszawa`,
  },

  // ---------------------------------------------------------------- English
  {
    id: "en-judgment",
    lang: "en",
    text: `IN THE HIGH COURT OF JUSTICE
BUSINESS AND PROPERTY COURTS OF ENGLAND AND WALES
Claim No. BL-2021-001234
BETWEEN:
MR DAVID HARRISON (Claimant)
- and -
NORTHGATE LOGISTICS LIMITED (company no. 08123456) (Defendant)

JUDGMENT
1. The Claimant, Mr Harrison, of 14 Elm Grove, Bristol BS8 2TY, was employed by the Defendant as a fleet manager from 3 March 2015 until his dismissal on 30 June 2020. He was represented by Ms Sarah O'Connell of counsel, instructed by Pemberton & Lowe LLP.`,
  },
  {
    id: "en-contract",
    lang: "en",
    text: `THIS SERVICES AGREEMENT is made on 12 January 2024
BETWEEN
(1) Brightwave Analytics Ltd, a company incorporated in England and Wales with company number 11223344, whose registered office is at 2 Riverside Way, Manchester M3 4LQ ("Supplier"); and
(2) Emily Carter, sole trader trading as Carter Design, of Flat 5, 27 Victoria Road, Leeds LS6 1DR, VAT number GB 123 4567 89 ("Customer").
Notices shall be sent to legal@brightwave-analytics.co.uk or to emily@carterdesign.uk, telephone +44 7700 900123.`,
  },
  {
    id: "en-invoice",
    lang: "en",
    text: `INVOICE #INV-2024-0042
Date: 05/04/2024  Due: 05/05/2024
Bill to: Michael O'Brien, 221B Baker Street, London NW1 6XE, United Kingdom
From: Greenfield Consulting LLC, 1200 Market St, Suite 300, San Francisco, CA 94102, EIN 94-1234567
Description: Legal translation services (42 pages) — $3,150.00
Tax (8.625%): $271.69
TOTAL DUE: $3,421.69
Pay by wire: Bank of America, routing 026009593, account 4455667788, or card ending 4242 (VISA 4111 1111 1111 4242, exp 09/27, CVV 123).`,
  },
  {
    id: "en-email",
    lang: "en",
    text: `From: Jessica Taylor <jtaylor@harmonlaw.com>
Sent: Monday, March 4, 2024 9:15 AM
To: Robert Chen
Subject: Deposition of Dr. Alan Whitmore

Robert,
Dr. Whitmore's deposition is confirmed for March 21 at our office, 500 Fifth Avenue, 12th Floor, New York, NY 10110. His SSN on the subpoena is 123-45-6789 — please redact before filing. My direct line is (212) 555-0147. The court reporter will log in from 192.168.12.45 if remote.
Thanks, Jess`,
  },
  {
    id: "en-medical",
    lang: "en",
    text: `WITNESS STATEMENT OF MARGARET ELLIS
I, Margaret Ellis, born 17 August 1972, of 8 Willow Lane, Cambridge CB2 1TN, NHS number 485 777 3456, will say as follows:
1. On 2 February 2023 I attended Addenbrooke's Hospital where I was diagnosed with type 2 diabetes and hypertension. I am a practising Catholic and a member of Unite the Union.
2. My husband, Peter Ellis, drove me in our car, registration AB12 CDE.`,
  },
  {
    id: "en-poa",
    lang: "en",
    text: `LASTING POWER OF ATTORNEY
I, Thomas Edward Grant, date of birth 02/11/1948, of 77 Kingsway, Swansea SA1 5JQ, appoint my daughter Rachel Louise Grant of 3 Mill Court, Cardiff CF10 1AA and my solicitor Ian Hughes of Hughes & Partners, 9 Park Place, Cardiff CF10 3DP, to act jointly and severally as my attorneys. Passport number 533401872. Signed in the presence of witness Olivia Brown, 14 High Street, Penarth CF64 1EE.`,
  },
  {
    id: "en-lease",
    lang: "en",
    text: `Tenant: Daniel Murphy and Aoife Murphy. Landlord: Westbrook Properties Ltd. Premises: Apartment 12, Harbour View, 45 Quay Street, Galway H91 E2K7, Ireland. Term: 12 months from 1 June 2024. Rent: €1,850 per month payable to IBAN IE29 AIBK 9311 5212 3456 78, BIC AIBKIE2D. PPS number of lead tenant: 1234567T. Emergency contact: +353 87 123 4567.`,
  },
  {
    id: "en-short",
    lang: "en",
    text: `Please contact John Smith at john.smith@acme-corp.com or +1 (415) 555-2671 regarding contract C-2024-118.`,
  },

  // ---------------------------------------------------------------- German
  {
    id: "de-urteil",
    lang: "de",
    text: `LANDGERICHT MÜNCHEN I
Az.: 12 O 4567/22
IM NAMEN DES VOLKES
ENDURTEIL
In dem Rechtsstreit
Herr Stefan Huber, Leopoldstraße 112, 80802 München
- Kläger -
Prozessbevollmächtigte: Rechtsanwälte Dr. Weber & Kollegen, Maximilianstraße 35, 80539 München
gegen
Frau Claudia Bauer, Sonnenstraße 9, 82152 Planegg
- Beklagte -
wegen Schadensersatz
erlässt das Landgericht München I durch die Richterin am Landgericht Dr. Schneider aufgrund der mündlichen Verhandlung vom 7. März 2023 folgendes Endurteil.`,
  },
  {
    id: "de-vertrag",
    lang: "de",
    text: `ARBEITSVERTRAG
zwischen der Müller Maschinenbau GmbH, vertreten durch den Geschäftsführer Klaus Müller, Industriestraße 4, 70565 Stuttgart (HRB 765432, USt-IdNr. DE 812345678)
und
Frau Laura Schmidt, geb. 14.02.1993, wohnhaft Königstraße 28, 70173 Stuttgart, Steuer-ID 12 345 678 901, Sozialversicherungsnummer 12 140293 S 123.
Das Bruttogehalt beträgt 4.850,00 EUR monatlich und wird auf das Konto DE89 3704 0044 0532 0130 00 bei der Commerzbank überwiesen.`,
  },
  {
    id: "de-rechnung",
    lang: "de",
    text: `RECHNUNG Nr. 2024-1187
Rechnungsdatum: 22.05.2024
Kunde: Herr Jürgen Fischer, Am Stadtpark 3, 10115 Berlin, Kundennr. K-55821
Leistung: Rechtsberatung im Mietrecht (3,5 Std. à 220,00 €) = 770,00 €
zzgl. 19 % MwSt. = 146,30 €
Gesamtbetrag: 916,30 €
Bitte überweisen Sie den Betrag bis zum 05.06.2024 auf IBAN DE02 1203 0000 0000 2020 51, BIC BYLADEM1001.
Kanzlei Becker | Friedrichstraße 68 | 10117 Berlin | Tel. 030 2093 4455 | kanzlei@becker-recht.de`,
  },
  {
    id: "de-vollmacht",
    lang: "de",
    text: `VOLLMACHT
Hiermit bevollmächtige ich, Sabine Wagner, geboren am 30.06.1979 in Hamburg, Personalausweisnummer L01X00T47, wohnhaft Eppendorfer Weg 211, 20253 Hamburg, Herrn Rechtsanwalt Thomas Koch, Kanzlei Koch & Partner, Jungfernstieg 7, 20354 Hamburg, mich in der Angelegenheit Wagner ./. Allianz Versicherungs-AG (Schadennummer 401-23-778899) außergerichtlich und gerichtlich zu vertreten.`,
  },
  {
    id: "de-email",
    lang: "de",
    text: `Von: Markus Hoffmann <m.hoffmann@hoffmann-steuer.de>
An: Petra Schulz
Betreff: Steuerbescheid 2022

Sehr geehrte Frau Schulz,
anbei der Steuerbescheid des Finanzamts Köln-Altstadt (Steuernummer 214/5678/1234). Bitte rufen Sie mich unter 0221 345 67 89 oder mobil 0171 2345678 an. Ihr Kfz mit dem Kennzeichen K-PS 1234 wurde als Betriebsvermögen erfasst.
Mit freundlichen Grüßen
Markus Hoffmann`,
  },
  {
    id: "de-short",
    lang: "de",
    text: `Ansprechpartner: Frau Dr. Ingrid Lehmann, Tel. +49 89 1234 5678, Fax +49 89 1234 5679, i.lehmann@lehmann-ip.de`,
  },

  // ---------------------------------------------------------------- other EU languages
  {
    id: "fr-facture",
    lang: "fr",
    text: `FACTURE N° F-2024-0315
Client : Mme Sophie Martin, 12 rue de la République, 69002 Lyon
Émetteur : Cabinet Dubois Avocats, 45 avenue Foch, 75116 Paris, SIRET 812 345 678 00015, TVA FR 32 812345678
Honoraires : 2 400,00 € HT — TVA 20 % : 480,00 € — Total TTC : 2 880,00 €
Règlement par virement : IBAN FR76 3000 6000 0112 3456 7890 189. Contact : Me Philippe Dubois, 01 45 67 89 10, p.dubois@dubois-avocats.fr`,
  },
  {
    id: "es-contrato",
    lang: "es",
    text: `CONTRATO DE ARRENDAMIENTO
En Madrid, a 3 de febrero de 2024, REUNIDOS: De una parte, D. Javier García López, mayor de edad, con DNI 12345678Z y domicilio en Calle de Alcalá 155, 4º B, 28009 Madrid; y de otra parte, Dña. Lucía Fernández Ruiz, con NIE X1234567L, teléfono 612 345 678 y correo lucia.fernandez@correo.es. La renta mensual es de 1.200 euros, que se abonará en la cuenta ES91 2100 0418 4502 0005 1332.`,
  },
  {
    id: "it-sentenza",
    lang: "it",
    text: `TRIBUNALE ORDINARIO DI MILANO
Sezione IX Civile — R.G. n. 23456/2022
Il Giudice dott.ssa Francesca Rossi ha pronunciato la seguente SENTENZA nella causa promossa da Marco Bianchi (C.F. BNCMRC80A01F205X), residente in Via Torino 45, 20123 Milano, rappresentato dall'avv. Giulia Ferrari, contro Esposito Costruzioni S.r.l. (P.IVA 01234567890), in persona del legale rappresentante sig. Antonio Esposito.`,
  },
  {
    id: "cs-faktura",
    lang: "cs",
    text: `FAKTURA – DAŇOVÝ DOKLAD č. 2024015
Dodavatel: Novák Software s.r.o., Vinohradská 1511/230, 100 00 Praha 10, IČO 12345678, DIČ CZ12345678
Odběratel: Ing. Petra Dvořáková, Masarykova 12, 602 00 Brno
Celkem k úhradě: 18 150,00 Kč, splatnost 30. 4. 2024, číslo účtu 123456789/0800, variabilní symbol 2024015. Kontakt: Jiří Novák, tel. +420 603 123 456, jiri.novak@novaksoftware.cz`,
  },
  {
    id: "nl-brief",
    lang: "nl",
    text: `Geachte heer Jansen,
Namens onze cliënte, mevrouw Anouk de Vries, wonende te Keizersgracht 123, 1015 CJ Amsterdam, BSN 123456782, sommeren wij u het openstaande bedrag van € 4.250,00 binnen veertien dagen over te maken op rekeningnummer NL91 ABNA 0417 1643 00 ten name van Advocatenkantoor Visser, KvK 12345678.
Met vriendelijke groet,
mr. Pieter Visser`,
  },

  // ---------------------------------------------------------------- tricky formatting
  {
    id: "pl-table",
    lang: "pl",
    text: `Lista uczestników szkolenia BHP (12.01.2024):
Imię i nazwisko | PESEL | Stanowisko | Telefon
Krystyna Wieczorek | 67051209876 | magazynier | 512 345 678
Paweł Kozłowski | 79120312345 | kierowca kat. C | 698 001 223
Dorota Jabłońska | 85082467890 | kadrowa | 600 987 654
Łukasz Majewski | 99010154321 | operator wózka | 731 222 333`,
  },
  {
    id: "pl-ocr",
    lang: "pl",
    text: `Sad Rejonowy w Gdyni Wydzial I Cywilny sygn akt I C 88/24 powod Henryk Olszewski zam Gdynia ul Swietojanska 101 m 4 pozwany Bank XYZ SA Oddzial w Gdansku nr rach 34 1050 1445 1000 0090 3012 3456 tel 586 612 345 email h.olszewski@wp.pl data 2024-02-15`,
  },
  {
    id: "en-addresses",
    lang: "en",
    text: `Service list:
1) Hon. Patricia M. Reynolds, U.S. District Court, 312 N Spring St, Los Angeles, CA 90012
2) Kevin J. Walsh, Esq., Walsh & Grady LLP, 100 Summer St, Boston, MA 02110, kwalsh@walshgrady.com
3) Linda Park, Registered Agent, 1209 Orange St, Wilmington, DE 19801
Case No. 2:23-cv-04567-ABC (C.D. Cal.)`,
  },
  {
    id: "de-tabelle",
    lang: "de",
    text: `Name;Geburtsdatum;Anschrift;IBAN
Müller, Hans;01.01.1960;Hauptstr. 1, 01067 Dresden;DE12 5001 0517 0648 4898 90
Schäfer, Ursula;15.07.1955;Ringstraße 22, 04109 Leipzig;DE75 5121 0800 1245 1261 99
Zimmermann, Felix;30.11.1990;Lindenallee 5, 99084 Erfurt;DE44 5001 0517 5407 3249 31`,
  },
  {
    id: "mixed-noise",
    lang: "pl",
    text: `  Nr sprawy:   KM 1234/23
Wierzyciel:   PKO BP S.A.
Dłużnik:   Sebastian   Wróbel   (PESEL:   91031512345)

Komornik Sądowy przy Sądzie Rejonowym w Toruniu   Iwona   Kubiak
tel.  56 622 11 00  —  e-mail:  torun.kubiak@komornik.pl   ☎ 📧 ✔`,
  },
];

/** ~3000 characters of Polish legal prose (one typical A4 page of a judgment justification). */
export const POLISH_PAGE = `Sąd ustalił następujący stan faktyczny. W dniu 3 stycznia 2020 r. powód Jan Kowalski zawarł z pozwanym Markiem Nowakiem umowę pożyczki, na mocy której przekazał pozwanemu kwotę 12 500 zł z przeznaczeniem na sfinansowanie bieżącej działalności gospodarczej prowadzonej przez pozwanego pod firmą „Nowak-Bud” Marek Nowak. Strony ustaliły, że pożyczka zostanie zwrócona jednorazowo w terminie do dnia 31 maja 2021 r. przelewem na rachunek bankowy powoda. Umowa została zawarta w formie pisemnej, a jej zawarciu towarzyszyła świadek Ewa Zielińska, znajoma powoda, która potwierdziła własnoręcznym podpisem fakt przekazania pieniędzy w gotówce. Pozwany nie zwrócił pożyczki w umówionym terminie. Pismem z dnia 15 czerwca 2021 r. powód wezwał pozwanego do zapłaty kwoty 12 500 zł w terminie 7 dni od dnia doręczenia wezwania, pod rygorem skierowania sprawy na drogę postępowania sądowego. Wezwanie zostało doręczone pozwanemu w dniu 21 czerwca 2021 r., co potwierdza zwrotne potwierdzenie odbioru. Pozwany nie udzielił odpowiedzi na wezwanie i do dnia zamknięcia rozprawy nie uregulował należności. Powyższy stan faktyczny Sąd ustalił na podstawie dokumentów złożonych przez powoda, w szczególności umowy pożyczki z dnia 3 stycznia 2020 r., wezwania do zapłaty wraz z potwierdzeniem nadania i odbioru, a także na podstawie zeznań świadka Ewy Zielińskiej oraz przesłuchania powoda w charakterze strony. Sąd dał wiarę zeznaniom świadka, albowiem były one spójne, logiczne i korespondowały z treścią dokumentów. Świadek w sposób szczegółowy opisała okoliczności przekazania pieniędzy, wskazując, że odbyło się ono w mieszkaniu powoda przy ul. Długiej 5/12 w Krakowie, w godzinach popołudniowych. Brak jest podstaw do kwestionowania wiarygodności świadka, która nie jest w żaden sposób powiązana ze stronami relacją rodzinną ani zależnością gospodarczą. Sąd zważył, co następuje. Powództwo zasługiwało na uwzględnienie w całości. Zgodnie z art. 720 § 1 Kodeksu cywilnego przez umowę pożyczki dający pożyczkę zobowiązuje się przenieść na własność biorącego określoną ilość pieniędzy albo rzeczy oznaczonych tylko co do gatunku, a biorący zobowiązuje się zwrócić tę samą ilość pieniędzy albo tę samą ilość rzeczy tego samego gatunku i tej samej jakości. Umowa pożyczki, której wartość przekracza tysiąc złotych, wymaga zachowania formy dokumentowej. W niniejszej sprawie forma ta została zachowana. Pozwany, mimo prawidłowego wezwania, nie stawił się na rozprawę i nie zajął stanowiska w sprawie, wobec czego Sąd, na podstawie art. 339 § 1 Kodeksu postępowania cywilnego, wydał wyrok zaoczny, przyjmując za prawdziwe twierdzenia powoda o okolicznościach faktycznych przytoczonych w pozwie. O odsetkach orzeczono na podstawie art. 481 § 1 Kodeksu cywilnego, zasądzając odsetki ustawowe za opóźnienie od dnia 1 czerwca 2021 r., tj. od dnia następującego po dniu, w którym upłynął termin zwrotu pożyczki. O kosztach procesu orzeczono zgodnie z zasadą odpowiedzialności za wynik procesu wyrażoną w art. 98 § 1 Kodeksu postępowania cywilnego, obciążając nimi w całości pozwanego jako stronę przegrywającą spór. Na zasądzone koszty złożyły się opłata od pozwu w kwocie 750 zł, wynagrodzenie pełnomocnika w osobie radcy prawnego Natalii Baran w kwocie 3 600 zł oraz opłata skarbowa od pełnomocnictwa w kwocie 17 zł.`;

/** Small deterministic PRNG (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A long multi-page "document": the corpus snippets and the Polish page in a seeded random order, separated by
 * blank lines (page breaks), repeated until `targetChars`.
 */
export function longDocument(seed, targetChars) {
  const r = rng(seed);
  const parts = [...AGREEMENT_TEXTS.map((t) => t.text), POLISH_PAGE, POLISH_PAGE];
  let out = "";
  while (out.length < targetChars) {
    const shuffled = parts
      .map((p) => [r(), p])
      .sort((a, b) => a[0] - b[0])
      .map((x) => x[1]);
    for (const p of shuffled) {
      out += (out ? "\n\n" : "") + p;
      if (out.length >= targetChars) break;
    }
  }
  return out;
}

/** Long documents used for window-size agreement (multi-window). */
export const LONG_DOCS = [
  { id: "long-1", text: longDocument(1, 12000) },
  { id: "long-2", text: longDocument(2, 20000) },
  { id: "long-3", text: longDocument(3, 30000) },
  { id: "long-4", text: longDocument(4, 9000) },
];

/**
 * Hand-written "must mask" personal data per snippet (exact substrings; every occurrence counts, also inside the
 * long documents). Core personal data only: names (incl. inflected forms), personal IDs, bank accounts/cards,
 * phones, e-mails, postal addresses (without the "ul." prefix), plates, birth dates, IPs. Used for a
 * label-agnostic recall check: a variant is acceptable only if it does not leak more of these than the reference.
 */
export const GOLD_CORE = {
  "pl-judgment-1": ["Anna Wiśniewska", "Katarzyna Lis", "Jana Kowalskiego", "Markowi Nowakowi", "Marka Nowaka"],
  "pl-judgment-2": [
    "Jan Kowalski",
    "85010112345",
    "Długiej 5/12, 31-147 Kraków",
    "Marka Nowaka",
    "Marek Nowak",
    "6762345678",
    "123456785",
    "Kowalskiemu",
    "Ewa Zielińska",
    "Kowalskich",
  ],
  "pl-contract-1": [
    "Magdaleną Kaczmarek",
    "ABC 123456",
    "90061507891",
    "Marszałkowskiej 84/92 m. 15, 00-514 Warszawa",
    "Tomaszem Wójcikiem",
    "92112203456",
    "+48 601 234 567",
    "tomasz.wojcik92@gmail.com",
    "Puławskiej 12",
    "WA2M/00012345/6",
  ],
  "pl-contract-2": [
    "PL61 1090 1014 0000 0712 1981 2874",
    "Magdalena Kaczmarek",
    "Marszałkowska 84/92 m. 15, 00-514 Warszawa",
  ],
  "pl-poa": [
    "Barbara Lewandowska",
    "Stanisława",
    "12.04.1961",
    "DAX 987654",
    "Narutowicza 33/4",
    "Piotrowi Zalewskiemu",
    "Piotr Zalewski",
    "Krakowskie Przedmieście 47, 20-076 Lublin",
    "LUB/Adw/1234",
  ],
  "pl-invoice-1": [
    "Anna Dąbrowska",
    "Słoneczna 3, 62-020 Swarzędz",
    "7772345612",
    "12 1140 2004 0000 3102 7654 3210",
    "Krzysztof Pawlak",
    "61 852 33 10",
  ],
  "pl-email": [
    "Agnieszka Szymańska",
    "a.szymanska@kancelaria-szymanska.pl",
    "Robert Jankowski",
    "robert.jankowski@onet.pl",
    "Robercie",
    "GD 4521K",
    "908765432101",
    "58 301 22 45",
    "502 118 909",
  ],
  "pl-notarial": [
    "Michałem Kamińskim",
    "Zofia Mazur",
    "Józefa",
    "Heleny",
    "58030312345",
    "50-001 Wrocław",
    "Ruska 51/3",
    "Adam Krawczyk",
    "Andrzeja",
    "Teresy",
    "87072498765",
    "53-333 Wrocław",
    "Powstańców Śląskich 95/12",
    "CBA 345678",
    "CDE 901234",
  ],
  "pl-criminal": ["Damian Wróblewski", "Ryszarda", "3 lipca 1995", "Leszka Górskiego", "Monika Adamczyk"],
  "pl-hr": ["Joanna Pietrzak", "Marek, Elżbieta", "23.09.1988", "88092312340"],
  "pl-court-letter": [
    "Grzegorza Sikorę",
    "Bolesława Chrobrego 14/56, 60-681 Poznań",
    "Beata Sikora",
    "Michalak",
    "Natalię Baran",
  ],
  "pl-short": ["Jan Kowalski", "600 123 456", "jan.kowalski@example.pl", "Długa 5, 00-238 Warszawa"],
  "en-judgment": ["DAVID HARRISON", "Harrison", "14 Elm Grove, Bristol BS8 2TY", "Sarah O'Connell"],
  "en-contract": [
    "Emily Carter",
    "Flat 5, 27 Victoria Road, Leeds LS6 1DR",
    "GB 123 4567 89",
    "emily@carterdesign.uk",
    "+44 7700 900123",
  ],
  "en-invoice": ["Michael O'Brien", "221B Baker Street, London NW1 6XE", "4455667788", "4111 1111 1111 4242"],
  "en-email": [
    "Jessica Taylor",
    "jtaylor@harmonlaw.com",
    "Robert Chen",
    "Alan Whitmore",
    "Whitmore",
    "123-45-6789",
    "(212) 555-0147",
    "192.168.12.45",
  ],
  "en-medical": [
    "MARGARET ELLIS",
    "Margaret Ellis",
    "17 August 1972",
    "8 Willow Lane, Cambridge CB2 1TN",
    "485 777 3456",
    "Peter Ellis",
    "AB12 CDE",
  ],
  "en-poa": [
    "Thomas Edward Grant",
    "02/11/1948",
    "77 Kingsway, Swansea SA1 5JQ",
    "Rachel Louise Grant",
    "3 Mill Court, Cardiff CF10 1AA",
    "Ian Hughes",
    "533401872",
    "Olivia Brown",
    "14 High Street, Penarth CF64 1EE",
  ],
  "en-lease": [
    "Daniel Murphy",
    "Aoife Murphy",
    "Apartment 12, Harbour View, 45 Quay Street, Galway H91 E2K7",
    "IE29 AIBK 9311 5212 3456 78",
    "1234567T",
    "+353 87 123 4567",
  ],
  "en-short": ["John Smith", "john.smith@acme-corp.com", "+1 (415) 555-2671"],
  "de-urteil": [
    "Stefan Huber",
    "Leopoldstraße 112, 80802 München",
    "Weber",
    "Claudia Bauer",
    "Sonnenstraße 9, 82152 Planegg",
    "Schneider",
  ],
  "de-vertrag": [
    "Klaus Müller",
    "Laura Schmidt",
    "14.02.1993",
    "Königstraße 28, 70173 Stuttgart",
    "12 345 678 901",
    "12 140293 S 123",
    "DE89 3704 0044 0532 0130 00",
  ],
  "de-rechnung": [
    "Jürgen Fischer",
    "Am Stadtpark 3, 10115 Berlin",
    "K-55821",
    "030 2093 4455",
    "kanzlei@becker-recht.de",
  ],
  "de-vollmacht": [
    "Sabine Wagner",
    "30.06.1979",
    "L01X00T47",
    "Eppendorfer Weg 211, 20253 Hamburg",
    "Thomas Koch",
    "Jungfernstieg 7, 20354 Hamburg",
    "401-23-778899",
  ],
  "de-email": [
    "Markus Hoffmann",
    "m.hoffmann@hoffmann-steuer.de",
    "Petra Schulz",
    "Frau Schulz",
    "214/5678/1234",
    "0221 345 67 89",
    "0171 2345678",
    "K-PS 1234",
  ],
  "de-short": ["Ingrid Lehmann", "+49 89 1234 5678", "+49 89 1234 5679", "i.lehmann@lehmann-ip.de"],
  "fr-facture": [
    "Sophie Martin",
    "12 rue de la République, 69002 Lyon",
    "FR76 3000 6000 0112 3456 7890 189",
    "Philippe Dubois",
    "01 45 67 89 10",
    "p.dubois@dubois-avocats.fr",
  ],
  "es-contrato": [
    "Javier García López",
    "12345678Z",
    "Calle de Alcalá 155, 4º B, 28009 Madrid",
    "Lucía Fernández Ruiz",
    "X1234567L",
    "612 345 678",
    "lucia.fernandez@correo.es",
    "ES91 2100 0418 4502 0005 1332",
  ],
  "it-sentenza": [
    "Francesca Rossi",
    "Marco Bianchi",
    "BNCMRC80A01F205X",
    "Via Torino 45, 20123 Milano",
    "Giulia Ferrari",
    "Antonio Esposito",
  ],
  "cs-faktura": [
    "Petra Dvořáková",
    "Masarykova 12, 602 00 Brno",
    "Jiří Novák",
    "+420 603 123 456",
    "jiri.novak@novaksoftware.cz",
    "123456789/0800",
  ],
  "nl-brief": [
    "heer Jansen",
    "Anouk de Vries",
    "Keizersgracht 123, 1015 CJ Amsterdam",
    "BSN 123456782",
    "NL91 ABNA 0417 1643 00",
    "Pieter Visser",
  ],
  "pl-table": [
    "Krystyna Wieczorek",
    "67051209876",
    "512 345 678",
    "Paweł Kozłowski",
    "79120312345",
    "698 001 223",
    "Dorota Jabłońska",
    "85082467890",
    "600 987 654",
    "Łukasz Majewski",
    "99010154321",
    "731 222 333",
  ],
  "pl-ocr": [
    "Henryk Olszewski",
    "Swietojanska 101 m 4",
    "34 1050 1445 1000 0090 3012 3456",
    "586 612 345",
    "h.olszewski@wp.pl",
  ],
  "en-addresses": ["Patricia M. Reynolds", "Kevin J. Walsh", "kwalsh@walshgrady.com", "Linda Park"],
  "de-tabelle": [
    "Müller, Hans",
    "01.01.1960",
    "Hauptstr. 1, 01067 Dresden",
    "DE12 5001 0517 0648 4898 90",
    "Schäfer, Ursula",
    "15.07.1955",
    "Ringstraße 22, 04109 Leipzig",
    "DE75 5121 0800 1245 1261 99",
    "Zimmermann, Felix",
    "30.11.1990",
    "Lindenallee 5, 99084 Erfurt",
    "DE44 5001 0517 5407 3249 31",
  ],
  "mixed-noise": ["Sebastian   Wróbel", "91031512345", "Iwona   Kubiak", "56 622 11 00", "torun.kubiak@komornik.pl"],
};
