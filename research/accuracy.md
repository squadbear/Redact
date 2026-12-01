# Detection quality: model vs rules vs propagation

How well does bardsai/eu-pii-anonimization-multilang-v3 (q8, the model the browser will run) find the PII in our
documents? What do rule-based detectors and mention propagation add? Which labels should be on by default?

All numbers below come from runs on 2026-11-27. The raw data is in `research/accuracy.json`, and
`node bench/accuracy/run.mjs` reproduces it (see the last section).

## Decisions in short

| # | Decision | Evidence |
|---|---|---|
| 1 | Do not ship the model alone. Ship model + `src/core/detect/rules.ts` + mention propagation. | On real extracted text, core masking recall goes from 69.7% (model) to 90.7% (+ rules) to 97.5% (+ propagation). Span precision goes from 98.0% to 99.8%. |
| 2 | Turn the rules on by default. They need about 0.4 s per 1.38M characters. | Rules alone have 99.8% span precision. The model misses most document references (10.8% found), licence plates (34.1%) and URLs (25%). With rules all three are at 99.3–100%. |
| 3 | Drop model spans inside legal citations and public-body names (`findNonPersonalRanges`), and drop role-word-only spans. | Decoy false positives fall from 96 to 2 and unknown false positives from 38 to 8–12, with no recall cost. |
| 4 | Propagate across the whole collection, with inflection-aware name matching. | Exact-form propagation adds +4.1 points (90.7 → 94.8). Stem matching adds +2.7 points more (→ 97.5). PERSON_NAME goes from 84.4% to 98.3%. Precision is unchanged at 99.8%. |
| 5 | DATE_TIME and FINANCIAL_AMOUNT off by default. URL on. | Turning off DATE_TIME and FINANCIAL_AMOUNT costs 0.1–0.2 points of core recall. Turning off URL costs 2.8 points on the non-scale documents: company websites such as `www.transport-kowalski.pl` contain a person's name. |
| 6 | Decode page by page. Do not filter on model score. | Whole-document decoding gives 73.4% vs 73.1% core recall at the same precision. Any score threshold costs recall: core recall falls from 69.7% to 64.1% at a threshold of 0.7, for +0.7 points of precision. |
| 7 | Do not auto-mask HEALTH_DATA or CRIMINAL_OFFENCE_DATA. Flag them for review. | The model hits 0 of the 36 annotated phrases. Its 46 CRIMINAL_OFFENCE_DATA predictions are noise ("SSO", "dla", "Warszawie"). |
| 8 | Scanned pages need OCR, or a "no text layer" warning. | 36 image-only mentions get 0% recall from the real files, against 75% when the OCR text is given. |

## Setup

**Corpus.** We used 40 of the 46 corpus documents: everything except the 100-, 200- and 500-page scale documents. Those
are the same generator as the smaller ones and are used for throughput and memory work.

- Size: 224 pages, 542,907 characters.
- Annotated mentions: 4,674 core and 3,841 optional (generic DATE_TIME, FINANCIAL_AMOUNT, company-seat LOCATION).
- Decoys: 695 (540 statute, 54 case-law, 20 court, 38 product, 43 generic). A prediction on a decoy is a sure false
  positive.
- 36 mentions sit on image-only pages. They are reported separately.
- The scale collection holds 3,812 of the 4,674 core mentions. Every table therefore also shows a "non-scale" column
  for the other 24 documents (case-kowalski, invoices-2025, edge).

**Two input texts.**

- **gt:** the GT `plainText`, split into pages.
- **ext:** text extracted from the real files the way the app will do it, with `bench/accuracy/extract.mjs`:
  - PDF: pdfjs-dist legacy `getTextContent`, a `\n` at every hasEOL.
  - DOCX: a fflate XML scanner covering the body, tables, page breaks, headers, footers, footnotes, comments, tracked
    insertions and deletions, and metadata.

  Extracted text differs from the GT: PDF tables are flattened to space-separated lines, columns are interleaved, IBANs
  and words wrap with hyphens, and pdfkit draws footers first. `align.mjs` aligns letters and digits between the two
  (Myers diff per page, plus a second pass for moved blocks). 100% of non-image mention characters were aligned in
  both runs.

**Model run.** Node, transformers.js 4.3.2 on onnxruntime-node (CPU), `model_quantized.onnx` (q8).

- The decoder is `bench/accuracy/ref-decoder.mjs`, a port of the HF-space `pii.js`: 512-token windows with 128
  overlap, word-level voting, format checks and regex e-mails.
- One `predict()` call per page. Spans are cached per document.

**Parity with the browser.** `bench/accuracy/parity.mjs` compares this setup with the golden logits that bench/infer
captured in Chromium (WASM q8, the original `pii.js`).

- Tokenization: identical on 8/8 documents.
- Logits: mean absolute difference 0.33.
- Per-token argmax agreement: 98.95% over 3,729 tokens.
- Decoded spans: F1 0.953. Only 4 of 8 documents decode identically; the differences are low-confidence borderline
  spans.

So the browser numbers should be within a few points of the numbers here, not identical. bench/infer measured
q8 against fp32 in the browser at span F1 0.88, so the noise between quantizations is larger than the Node/WASM
difference. Both miss the same inflected names: FP32 in Node also misses "Monikę Olszewską" and "Roberta
Malinowskiego" in context.

**Metrics.** Matching is by character overlap on letters and digits.

- **found:** at least 90% of the mention's letters and digits are covered by predicted spans of any label. This is
  masking recall.
- **typed:** the same, but the covering spans must have the same label group (`LABEL_GROUP`). This matters for
  pseudonymization.
- **span precision:** TP / (TP + decoy + unknown).
  - TP: the span overlaps a GT mention.
  - decoy: it overlaps no mention but does overlap a decoy.
  - unknown: it overlaps neither.
  - PERSON_ROLE_OR_TITLE spans are neutral (not annotated).

**Systems compared.**

| System | Contents |
|---|---|
| model | Raw decoder output |
| rules | `detectRules()` alone |
| +cite | `mergeSpans(model, [], {suppress: findNonPersonalRanges(text)})`: citation and public-body suppression plus the role-word filter |
| model+rules+cite | Production merge |
| propDoc / propColl | Naive propagation: every other case-insensitive whole-word occurrence of a detected name, organization, ID, e-mail or phone surface form, in the same document or in the whole collection |
| guarded | Model forms need score ≥ 0.5. A name form that also appears as a free-standing lower-case word in the collection is dropped. A capitalised form only matches capitalised text. |
| +stem | Inflection-aware person-name propagation (`plStem`/`propagateStem` in `bench/accuracy/evaluate.mjs`). Detected names are reduced to stems ("Olszewską" → `olszewsk`, "Piotrze" → `piotr`, "Monice" → `monik`). Any capitalised token or token pair with a known stem is added. |

## Headline results (extracted text, page-by-page)

Core-mention recall in % (found / typed); "non-scale" is the 24 non-scale documents.

| System | Labels | Core found | Core typed | Non-scale found | Non-scale typed | Span precision | Decoy FP | Unknown FP |
|---|---|---|---|---|---|---|---|---|
| model | all | 69.7 | 67.1 | 80.9 | 77.7 | 98.0 | 96 | 38 |
| model | no DATE_TIME / FINANCIAL_AMOUNT | 68.9 | 67.1 | 80.9 | 77.7 | 98.4 | 27 | 38 |
| rules only | all | 48.3 | 48.3 | 50.8 | 50.8 | 99.8 | 0 | 4 |
| model+cite | all | 69.7 | 67.1 | 80.9 | 77.7 | 99.8 | 2 | 8 |
| model+rules | all | 90.7 | 89.1 | 90.8 | 90.6 | 98.6 | 95 | 12 |
| model+rules+cite | all | 90.7 | 89.1 | 90.8 | 90.6 | 99.8 | 2 | 12 |
| model+propDoc (no rules) | all | 72.5 | 69.5 | 81.4 | 78.3 | 95.5 | 106 | 213 |
| model+rules+cite+propDoc | all | 93.5 | 91.6 | 91.6 | 91.4 | 99.8 | 2 | 12 |
| model+rules+cite+propColl | all | 94.8 | 92.4 | 92.3 | 92.1 | 99.8 | 2 | 12 |
| model+rules+cite+propColl-guarded | all | 94.8 | 92.4 | 92.3 | 92.1 | 99.8 | 2 | 12 |
| **model+rules+cite+propColl-guarded+stem** | all | **97.5** | **95.1** | **94.1** | **93.9** | **99.8** | 2 | 12 |
| same | no DATE_TIME / FINANCIAL_AMOUNT | 97.3 | 95.1 | 94.1 | 93.9 | 99.7 | 1 | 12 |
| same | "core" (also no URL / PERSON_ROLE) | 96.8 | 94.6 | 91.3 | 91.1 | 99.7 | 1 | 12 |

On the GT text the same systems score as follows (core found / span precision):

| System | Core found | Span precision |
|---|---|---|
| model | 70.3 | 98.5 |
| model+rules+cite | 90.8 | 99.8 |
| model+rules+cite+propColl | 94.1 | 99.8 |
| + stem | 97.0 | 99.8 |

Real extraction costs the model almost no core recall (70.3 vs 69.7). It does cost optional recall: FINANCIAL_AMOUNT
falls from 30.4 to 22.9 and DATE_TIME from 92.5 to 85.1, because table flattening glues cells together.

Naive propagation without the role-word filter and suppression (model+propDoc) is harmful. It spreads model mistakes
such as "Świadek" (witness), labelled PERSON_NAME, to every occurrence: unknown false positives rise from 38 to 213.
With the filters in place (model+rules+cite+prop*), propagation adds no false positives.

### By label (ext; model vs best = model+rules+cite+propColl-guarded+stem)

| Label | n | GT text: model found | ext: model found / typed | GT text: best found | ext: best found / typed | Comment |
|---|---|---|---|---|---|---|
| PERSON_NAME | 1,978 | 84.2 | 84.4 / 82.6 | 96.8 | 98.3 / 94.7 | Inflected forms are the main gap (see misses) |
| DOCUMENT_REFERENCE | 959 | 12.5 | 10.8 / 6.8 | 99.5 | 99.3 / 98.7 | Rules: case signature, invoice number, doc number, KW |
| POSTAL_ADDRESS | 539 | 83.3 | 81.6 / 79.8 | 99.6 | 99.3 / 94.2 | Rule + merge with the model's address/location pieces |
| ORGANIZATION_NAME | 293 | 79.9 | 79.2 / 77.8 | 89.8 | 89.4 / 88.1 | 98.6% at least touched; GT spans are longer ("Usługi Transportowe Jan Kowalski") |
| EMAIL_ADDRESS | 262 | 99.6 | 99.2 / 99.2 | 99.6 | 99.6 / 99.6 | |
| PHONE_NUMBER | 258 | 99.6 | 99.2 / 98.8 | 99.6 | 99.2 / 98.8 | |
| ORGANIZATION_IDENTIFIER | 136 | 100 | 99.3 / 98.5 | 100 | 99.3 / 98.5 | Model often types NIP as PERSON_IDENTIFIER; the checksum rule fixes the type |
| BANK_ACCOUNT_IDENTIFIER | 100 | 100 | 100 / 99 | 100 | 100 / 100 | |
| VEHICLE_IDENTIFIER | 44 | 38.6 | 34.1 / 2.3 | 100 | 100 / 95.5 | Model calls plates PERSON/DOCUMENT IDs |
| HEALTH_DATA | 27 | 0 | 0 / 0 | 0 | 0 / 0 | Not one character touched |
| URL | 24 | 25 | 25 / 25 | 100 | 100 / 100 | Model drops most bare `www.` domains |
| PERSON_IDENTIFIER (PESEL) | 21 | 100 | 100 / 76.2 | 100 | 100 / 100 | |
| DOCUMENT_IDENTIFIER | 15 | 80 | 80 / 6.7 | 93.3 | 93.3 / 93.3 | ID cards, licence, bar numbers |
| CRIMINAL_OFFENCE_DATA | 9 | 0 | 0 / 0 | 0 | 0 / 0 | |
| DATE_OF_BIRTH | 3 | 66.7 | 66.7 / 66.7 | 66.7 | 66.7 / 66.7 | One DOB is typed DATE_TIME |
| DATE_TIME (optional) | 2,044 | 92.5 | 85.1 | 92.5 | 85.1 | |
| FINANCIAL_AMOUNT (optional) | 1,705 | 30.4 | 22.9 | 30.4 | 23.0 | The model rarely tags amounts inside tables |

### By collection, language, document type, part (ext, core found; model → best)

| Slice | n | Model | Best |
|---|---|---|---|
| scale (judgments, 1–50 p.) | 3,812 | 67.2 | 98.2 |
| case-kowalski | 313 | 69.3 | 91.4 |
| invoices-2025 | 285 | 86.7 | 97.2 |
| edge | 264 | 88.3 | 93.9 |
| Polish | 4,501 | 69.0 | 97.6 |
| English | 119 | 89.9 | 95.8 |
| German | 54 | 83.3 | 92.6 |
| judgment | 3,880 | 67.0 | 98.1 |
| invoice | 299 | 86.0 | 96.3 |
| contract | 123 | 85.4 | 93.5 |
| letter | 100 | 70.0 | 92.0 |
| power of attorney | 28 | 78.6 | 92.9 |
| body text | 3,612 | 76.5 | 97.1 |
| tables | 795 | 45.3 | 99.4 |
| running headers | 170 | 26.5 | 96.5 |
| footers | 55 | 89.1 | 96.4 |
| DOCX metadata / comments / tracked ins+del / text box / footnotes | 19 / 6 / 11 / 3 / 3 | 100 / 83 / 91 / 100 / 67 | 100 / 83 / 91 / 100 / 67 |
| PDF (Chrome) / PDF (pdfkit) / DOCX | 2,328 / 160 / 2,186 | 66.7 / 85.6 / 71.7 | 97.7 / 95.0 / 97.4 |
| judges / attorneys / parties (PERSON_NAME) | 51 / 92 / 1,746 | 96.1 / 71.7 / 84.1 | 100 / 96.7 / 98.3 |
| checksum-valid IDs / deliberately invalid IDs | 280 / 4 | 88.6 / 100 | 99.6 / 100 |

Polish legal prose is the hard part for the model. English and German are 14–21 points better before rules. In the
three hardest slices the model scores 45% (tables), 26% (headers) and 67% (judgments). These are exactly the
document references and running headers that the rules recover.

### Per-page vs whole-document decoding

38 documents (up to 25 pages), GT text, model only.

| Mode | Core found | Core typed | Span precision | Spans |
|---|---|---|---|---|
| page by page | 73.1 | 70.3 | 98.1 | 3,604 |
| whole document | 73.4 | 70.9 | 97.9 | 3,586 |

Splitting into pages loses nothing that matters: 0.3 points of recall, inside the noise. Page-by-page decoding lets the
app show results progressively, cache per page and free memory per page.

### Label policy: what turning labels off costs

Measured as the drop in core recall when a label is hidden, model only, GT text.

- **DATE_TIME and FINANCIAL_AMOUNT off:** core recall 70.3 → 69.5.
  - DOCUMENT_REFERENCE: 12.5 → 8.8. The model labels "17/2023" and "GW/14/2019" as DATE_TIME. After the rules this
    loss is gone: model+rules+cite goes 90.8 → 90.7.
  - DATE_OF_BIRTH: 2 of 3 → 1 of 3, because one DOB is typed DATE_TIME. Recommendation: map a model DATE_TIME span
    that follows "ur./urodzony/urodzona/born/geb." to DATE_OF_BIRTH. This is not implemented yet.
- **URL off:** URL is a core label in the GT (company and personal websites). Turning it off costs 2.8 points on the
  non-scale documents (94.1 → 91.3).
- **Precision:** only the generic labels produce decoy false positives (dates inside statute and case-law citations).
  With citation suppression these fall from 96 to 2, so precision is not a reason to turn them off.

Recommended defaults for legal documents and invoices:

- **On:** every person, contact, address, ID, financial-ID, organization and sensitive label, including URL.
- **Off:** DATE_TIME (user toggle), FINANCIAL_AMOUNT (user toggle, often needed for invoices that leave the company),
  PERSON_ROLE_OR_TITLE (it is not personal data; masking "Prezes Zarządu" breaks readability).

## Rules (`src/core/detect/rules.ts`)

Per-rule precision on the extracted text (rules only). TP means the span overlaps a GT mention.

| Rule | Spans | TP | FP | What it fixes |
|---|---|---|---|---|
| invoice-number (FV/…, INV-…, PO/…, NO/…) | 628 | 624 | 4 (*) | DOCUMENT_REFERENCE, which the model misses |
| postal-address (ul. … NN-NNN City / "przy ul. X 5 w Mieście") | 524 | 524 | 0 | Address extent; absorbs the model's LOCATION pieces |
| email | 258 | 258 | 0 | |
| phone-intl / phone-pl | 159 / 95 | 159 / 95 | 0 | |
| doc-number (umowy nr …, polisa nr …, Rechnung Nr. …) | 132 | 132 | 0 | |
| case-signature (after "sygn. akt", "Az.", "Case No.") | 129 | 129 | 0 | The running header "Sygn. akt IX GC 1187/21" (112 misses by the model) |
| iban (EU table, mod-97, wrapped lines) / nrb | 96 / 4 | 96 / 4 | 0 | |
| nip / regon / krs / vat-eu / hrb / uk-company | 67 / 16 / 27 / 16 / 3 / 5 | all | 0 | Correct ORGANIZATION_IDENTIFIER type |
| kw (land register, checksum) | 50 | 50 | 0 | |
| plate (with a vehicle keyword) | 44 | 44 | 0 | VEHICLE_IDENTIFIER: 34% → 100% |
| pesel (checksum + birth date) | 21 | 21 | 0 | PERSON_IDENTIFIER typing: 76% → 100% |
| url | 24 | 24 | 0 | URL: 25% → 100% |
| id-card / passport / driving-licence / imei / card / ksef / ipv4 / ipv6 | 12 / 0 / 0 / 1 / 1 / 5 / 2 / 0 | all | 0 | |

(*) The 4 "false positives" are invoice numbers in running page headers ("Faktura FS/2025/03/118 – strona 1 z 2")
that the corpus GT forgot to annotate. They are real PII. See "Corpus issues" below.

**Caveat: these precision numbers are an upper bound.** The rules were written while looking at this synthetic corpus,
whose identifiers all use standard formats. Precision on real documents will be lower.

The protection against false-positive floods is the precision design:

- Checksum-bearing IDs are accepted only with a valid checksum. A failing checksum is accepted only when the
  identifier's own keyword is right in front of it ("PESEL 7208…", "NIP: …"). PESEL additionally needs a real birth
  date.
- Identifiers without a checksum need a context word: KRS, plates, passport, driving licence, IMEI, case signatures.
  Case-law citations such as "I CSK 470/16" have the same shape as our own case numbers and are left alone.
- Amounts are never phones: "530 016 732,00 zł" and "1 530 016 732" are rejected.
- Currency codes are never ID-card series.
- A 2-4-4 digit grouping is never a VAT number. Without this guard, a PDF line break inside "PL56 1146 2910\n1394 …"
  produced a checksum-valid "PL VAT" by coincidence.

`tests/unit/rules.test.ts` holds 56 tests: positive, negative and checksum edge cases for every rule, merge semantics,
and a speed test. Speed: 0.40 s for the 1.38M-character 500-page document (median of 3: 404/400/399 ms), about
3.5M characters/s.

**`mergeSpans(model, rules, {suppress})`** places spans strongest first. Authority, highest first:

1. checksum-validated rule
2. model name and sensitive labels
3. other model labels
4. unvalidated rule
5. generic model labels (DATE_TIME, FINANCIAL_AMOUNT, URL, ROLE)

Conflicts are resolved like this:

- **Overlapping compatible spans** (same group, or address + location) become their union. In the ID group the rule's
  label wins.
- **Otherwise the weaker span** keeps only the remainders outside the stronger one, and only if a remainder has ≥ 3
  letters/digits. For ID-like labels a remainder also needs ≥ 2 digits.

As a result:

- a PESEL, NIP or IBAN keeps its exact extent and type;
- "NIP 525-…" loses the keyword;
- names beat pattern guesses;
- "17/2023" after "umowy nr" becomes DOCUMENT_REFERENCE instead of DATE_TIME.

`findNonPersonalRanges` covers statutes, Dz.U., EU law, case law, German norms, court names, KRS/CEIDG/KRK registers
and public offices. Model spans entirely inside these ranges are dropped, except PERSON_NAME (judges stay masked).
Model spans made only of role words or honorifics ("Świadek", "Pan", "SSO") are dropped, and names lose leading role
words.

## Propagation

On the extracted text, each step adds recall without adding false positives:

| Step | Core found | Δ (points) |
|---|---|---|
| model+rules+cite | 90.7 | |
| + same-document exact forms | 93.5 | +2.8 |
| + whole-collection exact forms | 94.8 | +1.3 |
| + inflection-aware name stems | 97.5 | +2.7 |

On the non-scale documents the same steps give 90.8 → 91.6 → 92.3 → 94.1. Span precision stays at 99.8% and the
number of unknown false positives stays at 12 across all of them. Propagation runs in about 0.6 s for all 40 documents
in Node.

The guard (score ≥ 0.5, common-word check) changed nothing measurable here, because the role-word filter already
removes the bad forms. Keep it anyway: it is cheap insurance against a model false positive being spread across a
whole collection.

Stem propagation is the single biggest lever for Polish. The model misses accusative and instrumental forms in
context:

- "działając przez Monikę Olszewską"
- "z inspektorem Michałem Sikorą"
- "Pozwana upoważniła Roberta Malinowskiego"

The model misses some of these even in isolation, and FP32 misses them too. Once the nominative form has been found
anywhere in the collection, stem matching picks them up.

**Production note:** the stem matcher lives in the bench (`evaluate.mjs`: `plStem`, `nameIndexOf`, `propagateStem`;
about 40 lines). It should move into the entity and "find more" module. The same stem index is what consistent
stable placeholders need: one entity for "Jan Kowalski", "Jana Kowalskiego" and "Kowalskim".

## Top systematic misses

Model only, extracted text. Counts are occurrences.

| Count | Label | Text | Cause | Fixed by |
|---|---|---|---|---|
| 112 | DOCUMENT_REFERENCE | "IX GC 1187/21" (running header "Sygn. akt …") | The model ignores case numbers | Rule `case-signature` |
| 76 | DOCUMENT_REFERENCE | "GW/14/2019" (umowy … nr) | Seen as a date or nothing | Rule `doc-number` |
| 45 / 30 / 27 / 22 | PERSON_NAME | "Roberta Malinowskiego", "Michałem Sikorą", "Monikę Olszewską", "Krzysztofa Kępy" | Inflected forms in context | Stem propagation |
| 16 | POSTAL_ADDRESS | "ul. Ogrodowej 126A/32 w Warszawie" | The model covers only part of it | Address rule + location absorb |
| 14 | ORGANIZATION_NAME | "Usługi Transportowe Jan Kowalski" | The model marks only the person part | Not fixed. Acceptable for masking; the person part is masked. |
| 12 | ORGANIZATION_NAME | "Termex S.A." in invoice page headers | Header context | Collection propagation (3 left) |
| 12 / 10 | PERSON_NAME | "Krzysztofie" (vocative), "M. Sikorą" | Inflection, initials | Stem propagation |
| 11 | DOCUMENT_REFERENCE | "17/2023" (UMOWA … NR 17/2023) | | Rule `doc-number` |
| 8 + 8 | HEALTH_DATA / CRIMINAL_OFFENCE_DATA | "przebywa w szpitalu z powodu zapalenia płuc", "był prawomocnie skazany za …" | The model never tags these phrases | Not fixed |

What remains after the best system (on the extracted text):

| Label | Missed core mentions | Remaining cases |
|---|---|---|
| PERSON_NAME | 34 | Mostly partial coverage of "Krzysztofa Kępy" and "Marka Woźniaka", where the e-alternation Marek/Marka is not folded |
| ORGANIZATION_NAME | 31 | Long trade names |
| HEALTH_DATA | 27 | |
| CRIMINAL_OFFENCE_DATA | 9 | |
| DOCUMENT_REFERENCE | 7 | "FV 12/01/2025" with a space after the prefix |
| POSTAL_ADDRESS | 4 | |

## Top false positives

Model only, extracted text:

| Count | Kind | Label | Text |
|---|---|---|---|
| 69 | Decoy: statute/case law | DATE_TIME | The date inside a citation ("ustawy z dnia 15 listopada 1984 r.", "wyrok SN z dnia 26 maja 2017 r.") |
| 18 | Unknown | PERSON_NAME | "Świadek" |
| 15 | Decoy: court/generic | ORGANIZATION_NAME | Court names ("w Poznaniu", "Miasta Stołecznego Warszawy") |
| 8 | Decoy: court | PROPER_NAME | "Okręgowy" |
| 5 | Unknown | CRIMINAL_OFFENCE_DATA | "SSO" (a judge's title) |
| 3 + 2 | Unknown | LOCATION | "Polen", "Poland" (country of a company address; arguably harmless) |

After citation and public-body suppression plus the role filter, 12 unknown and 2 decoy false positives remain out of
7,694 spans:

- Unknown (12):
  - "Polen" ×3, "Poland" ×2, "England" ×1
  - the 4 unannotated header invoice numbers
  - "Daniel" (a first name the GT does not annotate at that position)
  - "1199" (an address fragment)
- Decoy (2):
  - "2016" inside a statute citation
  - the court address "ul. Czerniakowska 100A, 00-454 Warszawa"

## Decoder tweaks that were evaluated

- **Score threshold:** dropping model spans below a score threshold. Core recall and span precision (extracted text):

  | Threshold | Core recall | Span precision |
  |---|---|---|
  | none | 69.7 | 98.0 |
  | 0.5 | 67.8 | 98.3 |
  | 0.7 | 64.1 | 98.7 |
  | 0.9 | 59.2 | 99.3 |

  Not worth it. The precision problems are systematic (citations, role words), not low-confidence noise, and the
  ranges and filters above fix them at no recall cost. Keep `score` for UI ordering only, for example "review
  low-confidence first".
- **Window and segmentation:** keep 512/128. Per-page decoding equals whole-document decoding (see above).
- **Extraction tweaks** that would help the model (not decoder changes):
  1. PDF tables: join cells with " \t " or " | " instead of a single space. The flattened table "Usługi Transportowe Jan
     Kowalski Alfa Logistics sp. z o.o." glues two parties together, and table-cell recall is 45% for the model.
  2. DOCX tracked changes: put a separator (or a page-level "accepted view") between `w:del` and `w:ins` runs. The GT's
     "All Markup" text glues "e.carter@harborfinch.co.uk" and "oliverbennett82@…" into one string, so the e-mail regex
     cannot split them.
  3. Remove the hyphen when a PDF line breaks inside a word: 2 of 6 hyphenated mentions are missed.

## Throughput (Node, side number)

onnxruntime-node q8 on CPU (M1 Max, 8P+2E cores), `scale-010p-pdf`: 10 pages, 25,702 characters, 27 windows. Median
of 3 runs after a warm-up, under the benchmark lock.

| Configuration | Wall time (median) | Content tokens/s | Model positions/s | ms per window | RSS |
|---|---|---|---|---|---|
| page by page, default threads | 5.03 s | 1,952 | 2,432 | 184 | 1.0 GB |
| whole document, default threads | 5.57 s | 1,764 | 2,369 | 212 | 1.3 GB |
| page by page, 8 intra-op threads | 4.61 s | 2,129 | 2,674 | 167 | 1.3 GB |
| page by page, 4 intra-op threads | 6.01 s | 1,634 | 2,043 | 219 | 1.4 GB |

- Polish text is about 2.6 characters per token, so roughly 5,000 characters/s, about 2 pages/s.
- The full corpus run (590 windows, 211k tokens) took 108 s.
- An earlier whole-document corpus run showed 1,483 positions/s. That run overlapped other load on the machine; the
  controlled runs above show page and whole-document modes run at the same speed.
- These Node CPU numbers are not browser numbers. bench/infer measured WASM q8 in Chromium at about 370 ms per short
  window.

## Corpus issues found (for the corpus owner)

1. **Unannotated invoice numbers in running page headers.** "Faktura FS/2025/03/118 – strona 1 z 2" appears in
   `inv25-04`, and "FV/2025/06/0203" in `inv25-13`. These 4 spans count as false positives here but are real
   DOCUMENT_REFERENCE PII.
2. **Long GT spans for sensitive categories** ("był prawomocnie skazany za przestępstwo przeciwko wiarygodności
   dokumentów"). Any detector that marks only the core phrase scores 0 at the 90% threshold. The model marks nothing
   at all, so this changes nothing today. It will matter once a lexicon-based "sensitive phrase" helper exists.
3. **Unannotated first name in an `edge-06` DOCX comment.** In "Daniel – please confirm with Krzysztof Kępa", the
   name "Daniel" (Daniel Hughes) is not annotated. It counts as a false positive here.
4. **URL GT stops at the domain.** In "https://www.alfalogistics.pl/rodo" only the domain is annotated, while the rule
   masks the whole URL. Harmless under the overlap metric.

## Recommendations for the app

1. **Detection pipeline per page:** model → `detectRules(pageText)` → `mergeSpans(model, rules, {suppress:
   findNonPersonalRanges(pageText)})`. Then collection-level propagation (exact forms plus Polish name stems), shown as
   `source: "propagated"` so the user can review it.
2. **Default labels:**
   - On: everything except DATE_TIME, FINANCIAL_AMOUNT and PERSON_ROLE_OR_TITLE.
   - Keep URL on.
   - DATE_OF_BIRTH stays on; also map a DATE_TIME span that follows "ur." or "urodzony" to DATE_OF_BIRTH.
   - FINANCIAL_AMOUNT as a toggle. Be aware the model finds only 23% of amounts in extracted text (30% in the GT
     text). If amounts must
     be masked, add a rule: `\d{1,3}( \d{3})*,\d{2} (zł|PLN|EUR|€)` plus "słownie:". It is not written yet.
3. **Sensitive categories:** treat HEALTH_DATA and CRIMINAL_OFFENCE_DATA as "review required". Offer a keyword
   highlighter (szpital, leczenie, zawał, choroba, skazany, karany, Krajowy Rejestr Karny, …) instead of trusting the
   model.
4. **Propagation default: ON, across the collection,** with the guards. "Find more" should use the same stem index.
5. **No score threshold.** Sort the review queue by `score` instead.
6. **Extraction:**
   - Use cell separators for PDF tables.
   - Add a separator between tracked deletions and insertions.
   - De-hyphenate line ends inside words.
   - Detect pages without a text layer and offer OCR or a warning (36 mentions are invisible otherwise).
7. **Validate on real documents.** The rule precision here (99.8%) is an upper bound on a synthetic corpus. Before
   relying on it, run `detectRules` over a sample of real, already-anonymized court judgments and check the new
   false-positive classes.

## Reproduce

```bash
# from the repository root
node bench/accuracy/run.mjs              # inference for uncached docs (each step under scripts/with-lock.mjs), evaluation, parity
node bench/accuracy/run.mjs --eval       # evaluation only, from cached spans (~5 s)
node bench/accuracy/run.mjs --throughput # + Node throughput side benchmark
npx vitest run tests/unit/rules.test.ts  # rule + merge tests
npx tsc -p bench/accuracy/tsconfig.check.json   # typecheck rules.ts + tests (the root tsconfig.json fails under TS 7: baseUrl)
```

| File | Contents |
|---|---|
| `bench/accuracy/ref-decoder.mjs` | Node port of pii.js, with score and margin added |
| `extract.mjs` | PDF/DOCX extraction |
| `align.mjs` | GT ↔ extracted alignment |
| `infer.mjs` | Cached inference; cache in `$ACC_CACHE` or the scratchpad `accuracy/cache` |
| `evaluate.mjs` | Metrics, systems, propagation, tables |
| `parity.mjs` | Node vs browser parity |
| `throughput.mjs` | Node throughput side benchmark |
