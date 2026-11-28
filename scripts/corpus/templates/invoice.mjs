// Invoices: Polish "Faktura VAT", English invoice, German Rechnung.
import { B, H, P, TABLE, t } from "../model.mjs";
import { act, court, generic, product } from "./common.mjs";

const r2 = (x) => Math.round(x * 100) / 100;
const MONTH_YEAR =
  /(styczeń|luty|marzec|kwiecień|maj|czerwiec|lipiec|sierpień|wrzesień|październik|listopad|grudzień) \d{4}/;
/** item names may embed a billing period ("– maj 2025"): annotate it as DATE_TIME */
const nameRuns = (world, name) => {
  if (typeof name !== "string") return name;
  const m = MONTH_YEAR.exec(name);
  return m ? [name.slice(0, m.index), world.dt(m[0]), name.slice(m.index + m[0].length)] : name;
};
const addDays = (d, n) => {
  const x = new Date(Date.UTC(d.y, d.m - 1, d.d));
  x.setUTCDate(x.getUTCDate() + n);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate() };
};
const fmtQty = (q) => String(q).replace(".", ",");

export const CATALOG = {
  transport: [
    ["Usługa transportowa krajowa (FTL) – zlecenia zgodnie z zestawieniem", "usł.", 1, [9000, 16500], false],
    ["Dodatkowy postój pojazdu ponad limit (godz.)", "godz.", [2, 9], [80, 120], false],
    ["Opłaty drogowe – refaktura", "usł.", 1, [300, 900], false],
    ["Przewóz ładunku ponadgabarytowego", "usł.", 1, [2500, 4800], false],
  ],
  print: [
    ["Druk ulotek A5, 4+4, kreda 130 g", "szt.", [1000, 10000], [0.08, 0.21], false],
    ["Wizytówki 90x50 mm, karton 350 g, folia matowa", "kpl.", [2, 20], [45, 89], false],
    ["Katalog A4, 32 str., oprawa zeszytowa", "szt.", [200, 1500], [3.4, 7.9], false],
    ["Roll-up 85x200 cm z kasetą", "szt.", [1, 6], [189, 289], false],
    ["Projekt graficzny – 4 godziny", "usł.", 1, [400, 900], false],
    ["Papier ksero Pollux A4 80 g/m² (karton 5 ryz)", "kart.", [2, 30], [89, 119], true],
  ],
  it: [
    ["Laptop Lenovo ThinkPad T14 Gen 5, 16 GB RAM", "szt.", [1, 8], [5200, 6900], true],
    ['Monitor Dell P2723D 27"', "szt.", [1, 10], [1150, 1490], true],
    ["Licencja Microsoft 365 Business Standard (12 mies.)", "szt.", [5, 40], [520, 640], true],
    ["Usługa wdrożenia systemu ERP – etap 2", "usł.", 1, [12000, 38000], false],
    ["Abonament serwisowy IT – pakiet Standard", "mies.", [1, 3], [1800, 3200], false],
    ["Toner HP 59A (CF259A)", "szt.", [2, 12], [349, 429], true],
    ["Router Cisco Meraki MX68", "szt.", [1, 3], [3900, 4800], true],
    ["Konfiguracja stanowisk pracy", "godz.", [4, 30], [150, 220], false],
  ],
  eco: [
    ["Odbiór i zagospodarowanie odpadów – kod 15 01 01", "Mg", [1, 9], [210, 390], false],
    ["Wynajem kontenera KP-7", "doba", [3, 30], [35, 55], false],
    ["Transport odpadów", "kurs", [1, 8], [280, 450], false],
    ["Niszczenie dokumentów zgodnie z normą DIN 66399 (P-4)", "kg", [50, 600], [1.6, 2.9], false],
  ],
  medical: [
    ["Pakiet badań okresowych pracowników", "os.", [5, 60], [140, 260], false],
    ["Konsultacja lekarza medycyny pracy", "usł.", [5, 40], [90, 150], false],
    ["Abonament medyczny Standard – maj 2025", "os.", [10, 80], [69, 119], false],
  ],
  heat: [
    ["Pompa ciepła powietrze-woda Aero 12 kW", "szt.", [1, 4], [21000, 28900], false],
    ["Zasobnik c.w.u. 300 l", "szt.", [1, 4], [3900, 5200], false],
    ["Montaż i uruchomienie instalacji", "usł.", 1, [4500, 9800], false],
    ["Rura PEX 16x2,0 (zwój 200 m)", "zwój", [1, 10], [390, 520], false],
  ],
};

function lineItems(rng, cat, n) {
  const pool = CATALOG[cat];
  const items = [];
  for (let i = 0; i < n; i++) {
    const [name, unit, q, p, isProduct] = pool[i % pool.length];
    const qty = Array.isArray(q) ? rng.int(q[0], q[1]) : q;
    const price = r2(p[0] + rng.float() * (p[1] - p[0]));
    const suffix = i >= pool.length ? ` (partia ${Math.floor(i / pool.length) + 1})` : "";
    items.push({
      name: name + suffix,
      isProduct,
      unit,
      qty,
      price,
      vat:
        name.startsWith("Abonament medyczny") ||
        name.startsWith("Pakiet badań") ||
        name.startsWith("Konsultacja lekarza")
          ? 0
          : 23,
    });
  }
  return items;
}

function partyRows(_world, p, lang, opts = {}) {
  // returns list of cell-run arrays for a party block (seller/buyer)
  const o = p.org;
  const lines = [];
  lines.push(B(opts.upperName ? o.upper() : o.full()));
  if (p.persons?.length)
    lines.push(
      t`${o.d.legal === "s.c." ? "wspólnicy: " : "właściciel: "}${p.persons.flatMap((x, i) => (i ? [", ", x.full(0)] : [x.full(0)]))}`,
    );
  lines.push(opts.twoLine ? o.address.lines() : o.address.nom());
  if (o.lang === "pl") lines.push(t`NIP: ${opts.nipTypo ? o.nipTypo() : o.nip(opts.nipFmt ?? "dash")}`);
  else lines.push(t`${lang === "de" ? "USt-IdNr.: " : "VAT No.: "}${o.vat()}`);
  if (opts.regon && o.lang === "pl") lines.push(t`REGON: ${o.regon()}`);
  if (opts.contact)
    lines.push(
      t`tel. ${o.phone(opts.phoneFmt ?? "intl")}, e-mail: ${opts.contactPerson ? opts.contactPerson.email() : o.email()}`,
    );
  return lines;
}

/**
 * Polish VAT invoice.
 * o: { id, collection, generator, seller:{org, person?}, buyer:{org, person?}, number, issue:{y,m,d}, saleDate?, dueDays, cat, nItems, issuer, receiver, place, ksef, nipTypo, contractRef, correction, twoLine, header }
 */
export function invoicePL(world, rng, o) {
  const items = o.items ?? lineItems(rng, o.cat, o.nItems ?? rng.int(2, 6));
  const ref = world.ref("inv:" + o.number, o.number, "invoice");
  const issue = o.issue,
    sale = o.saleDate ?? issue,
    due = addDays(issue, o.dueDays ?? 14);
  const blocks = [];
  blocks.push(H(t`${o.correction ? "FAKTURA KORYGUJĄCA" : "FAKTURA VAT"} nr ${ref}`, 0));
  if (o.correction)
    blocks.push(
      P(
        t`do faktury nr ${world.ref("inv:" + o.correction.of, o.correction.of, "invoice")} z dnia ${world.date(o.correction.date.y, o.correction.date.m, o.correction.date.d, "num")}; przyczyna korekty: ${o.correction.reason}`,
        { align: "center", small: true },
      ),
    );
  blocks.push(
    P(
      t`Data wystawienia: ${world.date(issue.y, issue.m, issue.d, "num-nor")}\nData sprzedaży / wykonania usługi: ${world.date(sale.y, sale.m, sale.d, "num-nor")}\nMiejsce wystawienia: ${world.city(o.place).nom({ core: false })}`,
      { align: "right" },
    ),
  );
  const s = partyRows(world, o.seller, "pl", {
    contact: true,
    regon: true,
    twoLine: o.twoLine,
    contactPerson: o.issuer,
  });
  const b = partyRows(world, o.buyer, "pl", {
    twoLine: o.twoLine,
    nipTypo: o.nipTypo,
    nipFmt: rng.pick(["dash", "plain", "eu"]),
  });
  const n = Math.max(s.length, b.length);
  const rows = [[B("Sprzedawca:"), B("Nabywca:")]];
  for (let i = 0; i < n; i++) rows.push([s[i] ?? "", b[i] ?? ""]);
  blocks.push(TABLE(rows, { header: true, plain: true, widths: [0.5, 0.5] }));
  // items
  const head = [
    "Lp.",
    "Nazwa towaru lub usługi",
    "Ilość",
    "J.m.",
    "Cena netto",
    "Wartość netto",
    "VAT",
    "Kwota VAT",
    "Wartość brutto",
  ];
  const itRows = [head];
  const totals = {};
  items.forEach((it, i) => {
    const net = r2(it.qty * it.price),
      vat = r2((net * it.vat) / 100),
      gross = r2(net + vat);
    const tk = it.vat === 0 ? "zw" : `${it.vat}%`;
    totals[tk] ??= { net: 0, vat: 0, gross: 0 };
    totals[tk].net = r2(totals[tk].net + net);
    totals[tk].vat = r2(totals[tk].vat + vat);
    totals[tk].gross = r2(totals[tk].gross + gross);
    itRows.push([
      String(i + 1),
      it.isProduct ? product(it.name) : nameRuns(world, it.name),
      fmtQty(it.qty),
      it.unit,
      world.amount(it.price, "pl-bare"),
      world.amount(net, "pl-bare"),
      tk,
      world.amount(vat, "pl-bare"),
      world.amount(gross, "pl-bare"),
    ]);
  });
  blocks.push(
    TABLE(itRows, {
      header: true,
      widths: [0.05, 0.33, 0.07, 0.06, 0.1, 0.11, 0.06, 0.1, 0.12],
      numCols: [0, 2, 4, 5, 6, 7, 8],
    }),
  );
  const sum = Object.values(totals).reduce(
    (a, x) => ({ net: r2(a.net + x.net), vat: r2(a.vat + x.vat), gross: r2(a.gross + x.gross) }),
    { net: 0, vat: 0, gross: 0 },
  );
  const sRows = [["Stawka VAT", "Wartość netto", "Kwota VAT", "Wartość brutto"]];
  for (const [k, x] of Object.entries(totals))
    sRows.push([k, world.amount(x.net, "pl-bare"), world.amount(x.vat, "pl-bare"), world.amount(x.gross, "pl-bare")]);
  sRows.push([
    B("Razem"),
    world.amount(sum.net, "pl-bare", { fmt: { b: true } }),
    world.amount(sum.vat, "pl-bare", { fmt: { b: true } }),
    world.amount(sum.gross, "pl-bare", { fmt: { b: true } }),
  ]);
  blocks.push(TABLE(sRows, { header: true, widths: [0.25, 0.25, 0.25, 0.25], numCols: [1, 2, 3] }));
  blocks.push(
    P(
      t`${B("Do zapłaty: ")}${world.amount(sum.gross, "pl", { fmt: { b: true } })}\nSłownie: ${world.amount(sum.gross, "words")}`,
    ),
  );
  blocks.push(
    P(
      t`Sposób płatności: przelew. Termin płatności: ${world.date(due.y, due.m, due.d, "num-nor")} (${o.dueDays ?? 14} dni).\nNumer rachunku: ${o.seller.org.iban(rng.pick(["spaced", "nrb"]))}`,
    ),
  );
  const notes = [];
  if (sum.gross > 15000) notes.push(generic("Mechanizm podzielonej płatności"));
  if (o.contractRef) notes.push(t`Usługi wykonane na podstawie umowy nr ${o.contractRef}.`);
  if (o.ksef) {
    const nip = o.seller.org.nipValue;
    const k = `${nip}-${issue.y}${String(issue.m).padStart(2, "0")}${String(issue.d).padStart(2, "0")}-${rng.digits(4)}${"ABCDEF"[rng.int(0, 5)]}${rng.digits(5)}${"0123456789ABCDEF"[rng.int(0, 15)]}-${rng.digits(2)}`;
    notes.push(t`Numer KSeF: ${world.ref("ksef:" + k, k, "ksef")}`);
  }
  if (o.extraNote) notes.push(o.extraNote);
  if (notes.length) blocks.push(P(t`Uwagi: ${notes.flatMap((x, i) => (i ? [" ", x] : [x]))}`, { small: true }));
  blocks.push(
    TABLE(
      [
        ["Wystawił(a):", "Odebrał(a):"],
        [o.issuer.full(0), o.receiver ? o.receiver.full(0) : ""],
      ],
      { header: true, plain: true, widths: [0.5, 0.5] },
    ),
  );
  return {
    id: o.id,
    lang: "pl",
    docType: "invoice",
    collection: o.collection,
    generator: o.generator,
    title: `Faktura ${o.number}`,
    style: {
      font: "Arial, Helvetica, sans-serif",
      size: 9.5,
      lh: 1.25,
      justify: false,
      docxFont: "Arial",
      mt: 12,
      mb: 10,
      ml: 15,
      mr: 15,
      paraGap: 5,
    },
    header:
      o.header === false
        ? null
        : (pg, total) =>
            [
              t`${o.seller.org.full()} · ${o.seller.org.www()}`,
              pg && total > 1 ? t`Faktura ${o.number} – strona ${pg} z ${total}` : null,
            ].filter(Boolean),
    footer: o.footerPII
      ? () => [
          t`${o.seller.org.full()}, ${o.seller.org.address.nom()}, KRS ${o.seller.org.krs()}, kapitał zakładowy ${world.amount(50000, "pl")}`,
        ]
      : null,
    blocks,
    features: [
      "invoice-table",
      ...(o.twoLine ? ["multiline-address"] : []),
      ...(o.nipTypo ? ["invalid-checksum"] : []),
      ...(o.ksef ? ["ksef-number"] : []),
      ...(o.correction ? ["correction-invoice"] : []),
    ],
  };
}

/** English invoice (e.g. Brightline Software Ltd → Polish buyer). */
export function invoiceEN(world, rng, o) {
  const items =
    o.items ??
    [
      ["Brightline Insight Platform – annual subscription (25 seats)", 1, [9000, 14000]],
      ["Implementation workshop (2 days, on-site)", 2, [1200, 1600]],
      ["Premium support (quarterly plan)", 1, [1500, 2400]],
      ["Custom connector development (hours)", rng.int(10, 40), [95, 140]],
    ]
      .slice(0, o.nItems ?? 4)
      .map(([name, qty, p]) => ({ name, qty, price: r2(p[0] + rng.float() * (p[1] - p[0])) }));
  const ref = world.ref("inv:" + o.number, o.number, "invoice");
  const due = addDays(o.issue, 30);
  const blocks = [];
  blocks.push(H(t`INVOICE ${ref}`, 0));
  blocks.push(
    P(
      t`Invoice date: ${world.date(o.issue.y, o.issue.m, o.issue.d, "en")}\nDue date: ${world.date(due.y, due.m, due.d, "en")}\nPO number: ${world.ref("po:" + o.po, o.po, "purchase-order")}`,
      { align: "right" },
    ),
  );
  const s = o.seller.org,
    b = o.buyer.org;
  blocks.push(
    TABLE(
      [
        [B("From:"), B("Bill to:")],
        [B(s.full()), B(b.full())],
        [s.address.nom(), b.address.nom()],
        [t`Company No. ${s.companyNo()}`, t`VAT ID: ${b.nip("eu")}`],
        [t`VAT Reg. No. ${s.vat()}`, t`Attn: ${o.buyer.person.full(0)}`],
        [t`${s.email("accounts")} · ${s.phone()}`, o.buyer.person.email()],
      ],
      { header: true, plain: true, widths: [0.5, 0.5] },
    ),
  );
  const rows = [["#", "Description", "Qty", "Unit price", "Amount"]];
  let net = 0;
  items.forEach((it, i) => {
    const a = r2(it.qty * it.price);
    net = r2(net + a);
    rows.push([String(i + 1), it.name, String(it.qty), world.amount(it.price, "en"), world.amount(a, "en")]);
  });
  blocks.push(TABLE(rows, { header: true, widths: [0.06, 0.56, 0.08, 0.15, 0.15], numCols: [0, 2, 3, 4] }));
  blocks.push(
    P(
      t`Subtotal: ${world.amount(net, "en")}\nVAT (0% – reverse charge): ${world.amount(0, "en")}\n${B("Total due: ")}${world.amount(net, "en", { fmt: { b: true } })}`,
      { align: "right" },
    ),
  );
  blocks.push(
    P(
      t`Reverse charge: the customer is liable to account for VAT under Article 196 of ${act("Council Directive 2006/112/EC")}.`,
      { small: true },
    ),
  );
  blocks.push(
    P(
      t`Please pay by bank transfer to ${s.full()}, IBAN ${s.iban()}, BIC NWBKGB2L, quoting reference ${world.ref("inv:" + o.number, o.number, "invoice")}. Questions about this invoice: ${o.seller.person.full(0)}, ${o.seller.person.email()}, ${o.seller.person.phone("intl")}.`,
    ),
  );
  blocks.push(P(t`Thank you for your business.`, { align: "center" }));
  return {
    id: o.id,
    lang: "en",
    docType: "invoice",
    collection: o.collection,
    generator: o.generator,
    title: `Invoice ${o.number}`,
    style: {
      font: "Helvetica, Arial, sans-serif",
      size: 10,
      lh: 1.25,
      justify: false,
      docxFont: "Calibri",
      ml: 18,
      mr: 18,
      paraGap: 6,
    },
    header: () => [t`${s.upper()} · ${s.www("https")}`],
    footer: () => [t`Registered in England and Wales No. ${s.companyNo()} · Registered office: ${s.address.nom()}`],
    blocks,
    features: ["invoice-table", "english"],
  };
}

/** German invoice (Rechnung). */
export function invoiceDE(world, rng, o) {
  const s = o.seller.org,
    b = o.buyer.org;
  const items = [
    ["Edelstahl-Wärmetauscher WT-40, Baureihe 2025", rng.int(4, 20), [380, 520]],
    ["Kupferrohr 22 mm, Ring 25 m", rng.int(5, 40), [140, 190]],
    ["Expressversand (Palette)", rng.int(1, 3), [120, 180]],
    ["Ventilgruppe VG-3", rng.int(2, 12), [65, 95]],
  ]
    .slice(0, o.nItems ?? 4)
    .map(([name, qty, p]) => ({ name, qty, price: r2(p[0] + rng.float() * (p[1] - p[0])) }));
  const ref = world.ref("inv:" + o.number, o.number, "invoice");
  const due = addDays(o.issue, 30);
  const blocks = [];
  blocks.push(P(t`${s.full()} · ${s.address.nom()}`, { small: true }));
  blocks.push(
    P(t`${b.full()}\n${o.buyer.person ? t`z. Hd. Herrn ${o.buyer.person.full(0)}\n` : ""}${b.address.nom()}\nPolen`),
  );
  blocks.push(H(t`Rechnung Nr. ${ref}`, 1));
  blocks.push(
    P(
      t`Rechnungsdatum: ${world.date(o.issue.y, o.issue.m, o.issue.d, "de-num")}\nKundennummer: ${world.ref("cust:" + o.cust, o.cust, "customer-number")}\nIhre USt-IdNr.: ${b.nip("eu")}`,
      { align: "right" },
    ),
  );
  blocks.push(P(t`Sehr geehrte Damen und Herren,\nwir erlauben uns, Ihnen folgende Lieferung in Rechnung zu stellen:`));
  const rows = [["Pos.", "Bezeichnung", "Menge", "Einzelpreis", "Gesamt"]];
  let net = 0;
  items.forEach((it, i) => {
    const a = r2(it.qty * it.price);
    net = r2(net + a);
    rows.push([String(i + 1), it.name, String(it.qty), world.amount(it.price, "de"), world.amount(a, "de")]);
  });
  blocks.push(TABLE(rows, { header: true, widths: [0.07, 0.53, 0.1, 0.15, 0.15], numCols: [0, 2, 3, 4] }));
  blocks.push(
    P(
      t`Nettobetrag: ${world.amount(net, "de")}\nUmsatzsteuer 0 % (innergemeinschaftliche Lieferung, ${act("§ 4 Nr. 1b UStG")}): ${world.amount(0, "de")}\n${B("Rechnungsbetrag: ")}${world.amount(net, "de", { fmt: { b: true } })}`,
      { align: "right" },
    ),
  );
  blocks.push(
    P(
      t`Zahlbar bis ${world.date(due.y, due.m, due.d, "de")} ohne Abzug auf unser Konto IBAN ${s.iban()}, BIC COBADEFFXXX. Bei Rückfragen wenden Sie sich bitte an ${o.seller.person.full(0)}, Tel. ${o.seller.person.phone("intl")}, ${o.seller.person.email()}.`,
    ),
  );
  blocks.push(P(t`Mit freundlichen Grüßen\n${s.full()}`));
  return {
    id: o.id,
    lang: "de",
    docType: "invoice",
    collection: o.collection,
    generator: o.generator,
    title: `Rechnung ${o.number}`,
    style: {
      font: "Arial, Helvetica, sans-serif",
      size: 10,
      lh: 1.3,
      justify: false,
      docxFont: "Arial",
      ml: 22,
      mr: 18,
      paraGap: 6,
    },
    header: null,
    footer: () => [
      t`${s.full()} · Sitz: ${s.address.cityM({ core: false })} · ${court("Amtsgericht Hamburg")} ${s.companyNo()} · Geschäftsführer: ${world.p("becker").full(0)} · USt-IdNr. ${s.vat()}`,
    ],
    blocks,
    features: ["invoice-table", "german"],
  };
}

/** German business letter: payment reminder referring to earlier invoices (collection invoices-2025). */
export function letterDE(world, _rng, o) {
  const s = o.seller.org,
    b = o.buyer.org,
    sh = o.seller.person,
    bk = o.buyer.person,
    gf = world.p("becker");
  const ref = (n) => world.ref("inv:" + n, n, "invoice");
  const blocks = [];
  blocks.push(P(t`${s.full()} · ${s.address.nom()}`, { small: true }));
  blocks.push(P(t`${b.full()}\nz. Hd. Herrn ${bk.full(0)}\n${b.address.nom()}\nPolen`));
  blocks.push(
    P(t`${s.address.cityM({ core: false })}, den ${world.date(o.date.y, o.date.m, o.date.d, "de")}`, {
      align: "right",
    }),
  );
  blocks.push(
    H(
      t`Zahlungserinnerung – Rahmenliefervertrag Nr. ${world.ref("rv:RV-2024-117", "RV-2024-117", "contract-number")}`,
      1,
    ),
  );
  blocks.push(P(t`Sehr geehrter Herr ${bk.sur(0)},`));
  blocks.push(
    P(
      t`bei der Durchsicht unserer Buchhaltung haben wir festgestellt, dass die folgenden Rechnungen trotz Fälligkeit noch nicht beglichen wurden:`,
    ),
  );
  blocks.push(
    TABLE(
      [
        ["Rechnung", "Datum", "Betrag", "fällig seit"],
        [
          ref("NW-2025-0318"),
          world.date(2025, 4, 22, "de-num"),
          world.amount(o.amounts[0], "de"),
          world.date(2025, 5, 22, "de-num"),
        ],
        [
          ref("NW-2025-0412"),
          world.date(2025, 7, 9, "de-num"),
          world.amount(o.amounts[1], "de"),
          world.date(2025, 8, 8, "de-num"),
        ],
      ],
      { header: true, widths: [0.25, 0.2, 0.3, 0.25], numCols: [2] },
    ),
  );
  blocks.push(
    P(
      t`Wir bitten Sie, den offenen Gesamtbetrag von ${world.amount(o.amounts[0] + o.amounts[1], "de")} bis zum ${world.date(o.due.y, o.due.m, o.due.d, "de")} auf unser Konto IBAN ${s.iban()} bei der Commerzbank zu überweisen. Gemäß ${act("§ 288 Abs. 2 BGB")} behalten wir uns vor, Verzugszinsen in Höhe von neun Prozentpunkten über dem Basiszinssatz sowie die Pauschale nach ${act("§ 288 Abs. 5 BGB")} geltend zu machen.`,
    ),
  );
  blocks.push(
    P(
      t`Sollte sich Ihre Zahlung mit diesem Schreiben überschnitten haben, betrachten Sie es bitte als gegenstandslos. Für Rückfragen steht Ihnen Frau ${sh.full(0)} (Tel. ${sh.phone("intl")}, ${sh.email()}) gerne zur Verfügung. Ihre personenbezogenen Daten verarbeiten wir gemäß ${act("Art. 6 Abs. 1 lit. b DSGVO")}.`,
    ),
  );
  blocks.push(
    P(t`Mit freundlichen Grüßen\n\n${sh.full(0)}\nForderungsmanagement\n\ni. A. ${gf.full(0)}, Geschäftsführer`),
  );
  return {
    id: o.id,
    lang: "de",
    docType: "letter",
    collection: o.collection,
    generator: o.generator,
    title: "Zahlungserinnerung",
    style: {
      font: "Arial, Helvetica, sans-serif",
      size: 10.5,
      lh: 1.35,
      justify: false,
      docxFont: "Arial",
      ml: 25,
      mr: 20,
      paraGap: 7,
    },
    header: () => [t`${s.upper()}`],
    footer: () => [
      t`${s.full()} · ${court("Amtsgericht Hamburg")} ${s.companyNo()} · USt-IdNr. ${s.vat()} · ${s.www("https")}`,
    ],
    blocks,
    features: ["german", "letter", "header-pii", "footer-pii"],
  };
}
