# Synthetic test corpus (PDF + DOCX + ground truth)

A seeded generator of realistic legal documents and invoices, mostly in Polish, plus English and German. Each
document comes with character-exact ground truth (GT) for PII anonymization and pseudonymization. Every person,
company, address and ID is fictional. All IDs are checksum-valid unless GT marks them `valid: false`.

```bash
node scripts/corpus/generate.mjs              # recreates tests/corpus/out/ (about 7 s on an M1 Max; built in a temp dir, then swapped in)
node scripts/corpus/verify.mjs                # self-check: GT integrity, text-extraction coverage, page counts, GT lint
node scripts/corpus/verify.mjs --json=out.json --quiet
node scripts/corpus/generate.mjs --only=scale --out=/tmp/x  # development: one collection into another dir
```

Options: `--seed=<s>` (default `pseudoano-corpus-v1`; you can also set `CORPUS_SEED`) and `--jobs=<n>` (parallel
Chromium pages, default 3). GT and the manifest are deterministic for a given seed, apart from `generatedAt` and
`bytes`, and they do not depend on `--jobs`. PDF and DOCX bytes are not byte-for-byte reproducible because they
contain creation timestamps.

## Output layout

```
tests/corpus/out/
  manifest.json
  pdf/<id>.pdf
  docx/<id>.docx
  gt/<id>.json
```

### manifest.json

```jsonc
{
  "version": 1,
  "seed": "pseudoano-corpus-v1",
  "generatedAt": "2026-…",
  "documents": [
    {
      "id": "ck-08-wyrok-z-uzasadnieniem",
      "file": "pdf/ck-08-wyrok-z-uzasadnieniem.pdf",
      "format": "pdf", // "pdf" | "docx"
      "lang": "pl", // "pl" | "en" | "de"
      "docType": "judgment", // judgment | contract | poa | invoice | nda | letter | mixed
      "collection": "case-kowalski", // case-kowalski | invoices-2025 | scale | edge
      "pages": 4, // PDF: real page count. DOCX: estimate (see "Pages" below)
      "generator": "chrome-html", // chrome-html | pdfkit | docx-lib
      "features": ["health-data", "…"], // edge-case tags, free-form
      "gt": "gt/ck-08-wyrok-z-uzasadnieniem.json",
      "chars": 13021, // plainText.length
      "bytes": 160233,
      "mentions": 121 // extra, informational
    }
  ],
  "entities": [
    {
      "entityId": "P001", // stable across ALL documents and collections
      "label": "PERSON_NAME", // a PiiLabel from src/core/types.ts
      "canonical": "Jan Kowalski",
      "forms": ["JAN KOWALSKI", "J. Kowalski", "Jan Kowalski", "Jana Kowalskiego", "Kowalskiego", "Janie", "…"],
      "meta": { "gender": "m", "kind": "adj -ski" }
    }
  ]
}
```

Entity id prefixes: `P` person, `O` organization, `A` postal address, `L` location, `I` identifier (PESEL, NIP,
REGON, KRS, ID card, licence, plate, VAT IDs, IP/IMEI/account), `B` bank account / payment card, `E` e-mail,
`T` phone, `U` URL, `R` document reference (case no., invoice no., contract no., land register, KSeF…), `D` date
or date of birth, `F` amount, `H` health data, `C` criminal-offence data, `X` other.

Useful `meta` keys:

| Key | Meaning |
|---|---|
| `gender` | Gender of a person |
| `kind` | Declension pattern for a person; legal form for an organization; ID type (`PESEL`, `NIP`, `REGON9`, `REGON14`, `KRS`, `IBAN`, `IDCARD`, `CARD`, `KW`, `PLATE`, `DE-USTID`, `GB-VAT`, `BAR-NO`…) |
| `owner` | `entityId` of the person or organization an ID belongs to |
| `valid` | Checksum validity |
| `role` | Set to `judge`, `court-reporter`, `attorney` or `expert` for court officials and lawyers, who are annotated as normal `PERSON_NAME`. Filter on this if your policy keeps them. |
| `containsPerson` | On an organization whose name embeds a person, e.g. "Usługi Transportowe Jan Kowalski" |

`forms` lists every surface form that occurs anywhere in the corpus. Use it for "find more", consistency and
inflection tests.

### gt/&lt;id&gt;.json

```jsonc
{
  "id": "…",
  "plainText": "…", // pages separated by "\f"; paragraphs, table rows, header/footer lines by "\n"; table cells by "\t"
  "mentions": [
    {
      "entityId": "P001",
      "label": "PERSON_NAME",
      "text": "Jana Kowalskiego",
      "page": 1, // 1-based; always equals 1 + number of "\f" before `start`
      "part": "body", // body|header|footer|footnote|comment|tracked-insert|tracked-delete|textbox|table|metadata|image-only
      "start": 812,
      "end": 828, // UTF-16 offsets into plainText; plainText.slice(start,end) === text
      "core": true, // false = optional to mask (generic DATE_TIME, FINANCIAL_AMOUNT, place-of-signing / company-seat LOCATION)
      "valid": true, // only on checksum-bearing IDs (PESEL, NIP, REGON, IBAN/NRB, ID card, Luhn card, KW, DE/GB VAT)
      "hyphenatedInPdf": true // only when the PDF splits this mention across a line with a hyphen ("Pietr-|zaka")
    }
  ],
  "decoys": [{ "text": "art. 471 k.c.", "kind": "statute", "page": 2, "start": 100, "end": 113 }]
}
```

Decoys are text that must not be anonymized. A prediction that overlaps a decoy is a false positive. The kinds
are:

- `statute`: k.c./k.p.c. articles, Dz.U. citations, EU regulations and directives, BGB.
- `caselaw`: Supreme Court, appeal court and CJEU citations.
- `court`: court names. **Decision: courts are public authorities, not personal data, so they are decoys and not
  `ORGANIZATION_NAME`.** If your policy is lenient, treat them as neutral.
- `product`: brands and models on invoices and in vehicle descriptions.
- `generic`: "Rzeczypospolitej Polskiej", KRS/CEIDG register names, public offices, court addresses.

### Annotation conventions

- Mentions never overlap or nest. An organization name that contains a person's name is one
  `ORGANIZATION_NAME` mention.
- Honorifics, quotes and label words are left outside the span: "Pana **Kowalskiego**",
  „**Alfa Logistics**”, "NIP **525-…**", "PESEL **…**".
- Every inflected or variant form is annotated: all 6 cases, the vocative "Panie **Janie**", "**J. Kowalski**",
  "**Jan K.**", "**JAN KOWALSKI**", the surname alone, "**Kowalski Jan**" (in tables), double-barrelled names,
  "spółka **Alfa Logistics**", "**ALFA LOGISTICS SP. Z O.O.**" and inflected company names ("**Termeksu**").
- `POSTAL_ADDRESS` covers the full address, in nominative or inflected form: "**ul. Długa 5, 00-238 Warszawa**",
  "przy **ul. Długiej 5 w Warszawie**". Two-line block addresses are one mention containing `"\n"` (feature
  `multiline-address`). A city on its own is `LOCATION`: "zamieszkały w **Piasecznie**" is core, while
  "z siedzibą w **Warszawie**" and "Warszawa, dnia …" are core:false.
- Dates: `DATE_OF_BIRTH` is core. Every other date, month-year expression ("**lipcu 2023 r.**"), time and
  timestamp ("**10 lipca 2023 09:14**") is `DATE_TIME` with core:false. Spans include "r." ("**14 marca 2024 r.**").
- Every amount is `FINANCIAL_AMOUNT` with core:false, including the currency, unit prices in invoice tables and
  amounts written out in words ("słownie").
- Case signatures, invoice, contract, KSeF, policy and protocol numbers and land-register (KW) numbers are
  `DOCUMENT_REFERENCE`. ID-card numbers, driving-licence numbers and bar numbers are `DOCUMENT_IDENTIFIER`.
  PESEL is `PERSON_IDENTIFIER`. NIP, REGON, KRS, VAT IDs and company numbers are `ORGANIZATION_IDENTIFIER`.
  Plates are `VEHICLE_IDENTIFIER`.
- Citations of other courts' cases (for example "IV CSK 166/12") are `caselaw` decoys and not
  `DOCUMENT_REFERENCE`. Only the documents' own case numbers are PII.
- `PERSON_ROLE_OR_TITLE` is not annotated. "Prezes Zarządu", "radca prawny", "świadek" and similar should be
  scored as neutral.

### plainText layout per format

- **PDF:** every page is `[header lines] + body blocks + [footer lines]`, so header and footer PII repeats on
  every page with `part: "header"` or `"footer"`. Text inside image-only regions (scanned pages, or a fully
  image-only PDF) is included as the text an OCR would read, with `part: "image-only"`. Those pages have no text
  layer. PDF Info `Author` metadata, when set, is appended at the end of the last page as `Author: <name>`
  (`part: "metadata"`).
- **DOCX:** the pages hold only the body. The following are appended once, after the body of the last page, in
  this order:
  1. the default header lines (`header`)
  2. the footer lines (`footer`)
  3. the footnote texts (`footnote`)
  4. the comment texts (`comment`)
  5. metadata lines (`metadata`): `comment author: X`, `revision author: X`, `creator: X` and `lastModifiedBy: X`
     from `docProps/core.xml` and the `w:author` attributes
- **Tracked changes:** inserted and deleted runs both appear inline, as in Word's "All Markup" view, with no
  separator. That is exactly what naive XML extraction produces ("Ewy Szymańskiej" deleted, then "Adama Barana"
  inserted). Footnote reference marks are not in plainText.
- **Split runs:** "Janem Kowalskim" is stored as `Janem Kow` (bold) plus `alskim` (italic), and a PESEL is split
  across 2 runs. Only the DOCX carries this. plainText holds the joined text.

### Pages

- **PDF:** blocks are measured in Chromium (or in pdfkit for the second producer) and paginated explicitly. The
  manifest gives the real page count, and verify checks it.
- **DOCX:** gets the same pagination as explicit page breaks, using the same fonts and margins but single line
  spacing (tighter than the CSS 1.3 used for measuring), so Word should not overflow. `pages` is therefore a
  close estimate. It was not checked in Word.

## Collections

| Collection | What it is | Main test |
|---|---|---|
| `case-kowalski` | 8 documents from one dispute: contract (DOCX), 2 invoices (PDF and DOCX), e-mail thread (DOCX), demand letter (pdfkit PDF), power of attorney (DOCX), statement of defence (PDF), judgment with justification (PDF) | Consistent pseudonyms across documents: people in up to 7 inflected forms, company variants, shared IBAN, PESEL, case number, plates |
| `invoices-2025` | 16 short documents between 8 recurring companies: PL faktura VAT (incl. a correction invoice, KSeF numbers, a 2-page one), EN invoices, DE Rechnung and a DE Zahlungserinnerung. Mixed chrome-html, pdfkit and docx-lib | Tables, recurring NIP/IBAN/contacts, one invalid NIP |
| `scale` | One long Polish commercial judgment at 1, 3, 10, 25, 50, 100, 200 and 500 pages. PDF and DOCX share content and pagination. Ids are `scale-NNNp-pdf` and `scale-NNNp-docx`. Each of the 28 hand-written persons appears in all 6 cases. 2,570–2,765 chars per page from 10 pages up; the 1-page document holds 1,919, mostly the operative part of the judgment. Each size has its own seed, so the text differs between sizes | Throughput and memory. Recurring entities across hundreds of pages |
| `edge` | PDF: two-column page, header/footer PII on every page, a 6pt table, forced hyphenation inside PII, a page rotated 90°, PDF Author metadata (`edge-01`); one scanned page inside a text PDF (`edge-02`); a fully image-only PDF (`edge-03`); pdfkit/Georgia producer with running header/footer (`edge-04`). DOCX: split runs, header/footer, footnote, comment and author, tracked insertions and deletions with PII, text box, table, mailto link, core properties (`edge-05`); English NDA with tracked changes and a comment (`edge-06`) | Extraction robustness |

Deliberately invalid checksums, with `valid: false`, are: a mistyped PESEL (`ck-04`), an IBAN mistyped in a
letter (`ck-05`), a buyer NIP (`inv25-08`) and an IBAN (`edge-03`).

## verify.mjs

1. **GT integrity:**
   - offsets, page numbers and `chars`
   - labels against `src/core/types.ts`, parts and `core`
   - entity ids exist and each mention text is listed in the entity's `forms`
   - `valid` matches the checksum validators in `ids.mjs`
   - mentions do not overlap
2. **Extraction coverage:**
   - PDFs go through `pdfjs-dist/legacy`. DOCX goes through fflate with regex over `document.xml`, headers,
     footers, footnotes, comments, `w:delText`, `w:author` and `core.xml`.
   - verify reports the share of non-image-only mention texts found in the extracted text. It checks with
     whitespace normalized (`cov(ws)`) and with whitespace removed (`cov(noWs)`).
   - A hyphen at a line end is read both as soft hyphenation and as a real hyphen.
   - For PDFs, verify also checks that each mention is on its GT page (`pageCov`).
3. **Pages:**
   - the real PDF page count must equal the manifest
   - image-only pages must have no text layer
4. **GT lint:** finds PII-looking strings that no mention or decoy covers: dates, times, amounts, e-mails,
   IBAN-, PESEL- and NIP-like numbers, phones, URLs, and occurrences of any known entity form.

The exit code is non-zero on any problem or when `cov(noWs)` is below 99.5%.

## Files

| File | Contents |
|---|---|
| `generate.mjs` | Orchestration (Chromium worker pool) |
| `pipeline.mjs` | Spec → pagination → files and GT |
| `gt.mjs` | Builds plainText, mentions and decoys |
| `paginate.mjs` | Greedy paginator: keep-with-next, table split with the header repeated, binary search for an exact page count |
| `render-html.mjs`, `chrome.mjs` | HTML/CSS rendering, measuring, `page.pdf()`, "scan" screenshots |
| `render-pdfkit.mjs` | Second PDF producer (Arial, Times, Georgia TTF subsets) |
| `render-docx.mjs` | docx-lib rendering: headers, footers, footnotes, comments, tracked changes, text box, hyperlinks |
| `model.mjs` | Runs, blocks, the `t` tagged template, mention refs, entity registry |
| `world.mjs` | Recurring people, companies, addresses and IDs; date and amount helpers; Polish number-to-words |
| `names.mjs` | Hand-written declension tables (28 Polish persons), cities and streets |
| `ids.mjs` | Checksum generators and validators: PESEL, NIP, REGON 9/14, IBAN (PL/DE/GB), ID card, Luhn, KW, DE USt-IdNr, GB VAT |
| `templates/*.mjs` | Content for each collection |
