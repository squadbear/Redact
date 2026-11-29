# SquadBear Redact — architecture

In-browser anonymization **and consistent pseudonymization** of PDF/DOCX collections (legal documents, invoices;
Polish-first, 24 EU languages) with `bardsai/eu-pii-anonimization-multilang-v3`. Nothing leaves the browser.

Decisions below come from the research phase (`research/*.md|json`, corpus in `tests/corpus/out`, harnesses in
`bench/*`). Research was **stopped early** (inference/PDF/DOCX/resolve agents had not written final reports) —
numbers marked *provisional* must be re-measured with the full app (`tests/e2e`).

## Decisions and evidence

| Area | Decision | Evidence |
|---|---|---|
| Inference backend | **WebGPU fp16** (external-data `model_ext_fp16.onnx` + `_data`), batch 8, 512/128 windows. Fallback **WASM q8** (`model_ext_quantized.onnx` + `_data`, else `model_quantized.onnx`), 8 threads, batch 1. Optional low-memory **q4f16** on WebGPU. The full-precision model (fp32) is not offered: an adapter without `shader-f16` uses WASM q8. | fp16 ≈ 5,460 positions/s at batch 8 vs fp32 3,570, WASM q8 ≈ 700. fp16 spans == fp32 on the 241-mention quality set; q4f16 changes spans. External data cuts load peak (fp16 renderer 4.2 → 3.1 GB; q8 2.55 → 1.7 GB). 2 WASM workers × 4 threads = 590/s, worse than 1 × 8. |
| Decoder | `src/core/detect/decoder.ts` (port of the official `pii.js`), batched across segments; padding to equal length is safe. | Parity 40/40 docs, 1,488/1,488 spans identical to `pii.js`. Padded batch vs batch 1: identical spans, max logit diff 9e-5. |
| Detection pipeline | model → `detectRules` → `mergeSpans(model, rules, {suppress: findNonPersonalRanges})` per segment (page / paragraph chunk), then project-wide **propagation** with Polish stem matching. | Core recall: model 69.7% → +rules 90.7% → +propagation 94.8% → +PL stems 97.5%, precision 99.8% (synthetic corpus; rules were tuned on it — expect lower on real docs). Page vs whole-doc decoding: no difference. |
| Default labels | All on except `DATE_TIME`, `FINANCIAL_AMOUNT`, `PERSON_ROLE_OR_TITLE` (kept). `HEALTH_DATA` / `CRIMINAL_OFFENCE_DATA`: keyword hits become **suggested** mentions (review), not auto-masked. | Disabling dates/amounts costs 0.1–0.2 pts core recall. Model touches 0/36 health/criminal phrases; its predictions there are noise. |
| PDF engine | **PDFium** (`@embedpdf/pdfium` WASM build, in the document worker; `src/core/pdf/pdfium/`) for text + per-char quads and for **true redaction** export (`EPDFText_RedactInQuads` + replacement text + metadata scrub; the box and pseudonym styles write a rebuilt copy with only the pages and their resources). **pdf.js** (main thread + its worker) for viewer rendering. Raster export as belt-and-braces option. | Replaced mupdf.js (AGPL-3.0) after gates on the corpus (29 PDFs, 928 pages): 36,200 of 36,202 text-layer mentions located (as many as mupdf.js), 0 leaked (re-extracted with poppler and PDFium), 0 characters over-removed, 0 kept words moved > 3 pt (mupdf.js: 130, up to 16.9 pt). Lines and paragraphs: own rule (`src/core/pdf/paragraphs.ts`, swept on the corpus ground truth): GT hard breaks found as blank lines, F1 averaged over documents 98.5 (the first draft, which followed the previous engine's rule, 89.0); detection within 0.4 points overall, best-system ORGANIZATION_NAME −1.8. Extraction ≈ 4.1 ms/page; export 8.5–9.4 ms/page up to 100 pages, 15.5 ms/page at 500. pdf-lib "draw a box": 81/82 mentions still extractable → rejected. pdf.js render ≈ 20 ms/page @1.5×. |
| PDF licence | App code Apache-2.0; PDFium BSD-3-Clause and Apache-2.0 via `@embedpdf/pdfium` (MIT); the bundled Liberation Sans (fallback for non-embedded fonts and replacement-text font) SIL OFL 1.1; the model Apache-2.0 (README, *Credits and licence*; NOTICE; the build's third-party notices). PDF export is behind `DocumentApi`. | — |
| DOCX | Own OOXML pipeline (`src/core/docx`): fflate + tiny XML tokenizer (DOMParser is not available in workers), exact offset map over **all** parts (headers/footers, footnotes, comments+authors, tracked insert/delete, text boxes, metadata). Rewrite keeps formatting of the first affected run. | 100% GT coverage vs mammoth 87%. 500-page Word-like file: extract 0.3 s, rewrite 0.7 s. |
| Entity resolution | `EntityResolver` (incremental, stable ids, merge/split/assign) with Polish morphology. | Case collection pairwise F1 0.999 (persons 1.0); 50k mentions well under 1 s. |
| Pseudonyms | `PseudonymRegistry`: deterministic from project secret + entity key, collision-free, checksum-valid IDs, **inflected Polish surrogates** matching the mention's case. Own lexicon (36 KB gz) instead of faker (171 KB gz for PL alone). | 18,997/18,997 corpus person mentions rendered in the right case (same lexicon as corpus → optimistic). |
| Storage | Dexie/IndexedDB: originals (Blob), text, PDF geometry per page, mentions, entities, resolver state. Inference result cache in a separate DB keyed by sha256(pipelineVersion+text). Model files: HTTP cache (immutable) + transformers.js Cache Storage. Incognito sessions (`/app/?incognito`, `src/services/workspace.ts`): same schema on an in-memory fake-indexeddb (lazy chunk, ~15 kB gzip), no cache, no UI prefs written. Cleanup (added for cleanup): cache rows list their owner documents (cache DB v2, `owners` index); deleting a document or collection releases them (rows another document still uses stay; rows without owners are matched by recomputed keys, and adopted by the document before re-processing drops its text) and drops resolver state only that document contributed (`src/services/detection-cache.ts`, `EntityResolver.forgetDocument`: entities still awaited by a document being re-processed, or pointed at by a rejected mention, stay). Writes for a deleted document or collection are refused inside their transaction (pipeline, entity commit, resolver save), other tabs hear about deletes on a BroadcastChannel and stop that work, and a sweep 5 s after start removes rows without a parent (`sweepOrphans`). Two tabs on one collection: each entity operation holds the collection's Web Lock (`pseudoano.entities:<db>:<id>`), so another tab's operations wait for it; every entity write saves the resolver row with its mentions and bumps `ProjectRecord.entityGen` in the same transaction, and a tab whose in-memory copy is older reloads it first. Without Web Locks a write from an older copy is refused and the operation retried (`StaleError`), and an entity record a live mention points at is never deleted, so one tab never deletes the other's entities or pseudonyms. A tab holds a document's Web Lock (`pseudoano.doc:<id>`) from queueing it until its job ends; another tab's start-up resume and queue leave such documents alone, and take them over if that tab is closed before it finishes them. A shared Web Lock while any tab loads the model blocks "Remove model files" meanwhile. Settings → Storage (`storageBreakdown`, added for storage breakdown) shows only what the browser reports: total and quota, model files from Cache Storage (exact, listed in a short-lived worker), documents and results as one figure (Chrome's `usageDetails.indexedDB`, elsewhere the total minus model files), the detection cache's row count, and each collection's number of documents. When Chrome still counts Cache Storage although no cache is left (removed model files another tab holds), one sentence says so. There are no per-collection sizes (older rows may still carry an unused `storedBytes`). | Geometry ≈ 12 B/char → 500 pages ≈ 17 MB: load per visible page, never all in RAM. Per-collection size estimates were dropped: IndexedDB compresses values, so serialized sizes were up to 2× off Chrome's own figure, and measuring them took ~500 ms with 2,400 pages. Deleting a 900-page collection (21k mentions, 4.5 s) freed 8–10 MB of its 35 MB at once and 1–23 MB by the next reload (LevelDB compacts lazily). A `Cache` object held by the page kept a deleted model cache counted for 10–60 s; without one, removing model files frees 620 MB at once. |
| Default output | **Indexed** (`[PERSON_NAME_1]`, one token per entity across the collection); DB v3 migrates collections still on the untouched old default (pseudonym) unless they have locked or key-file-imported pseudonyms. Incognito sessions default to **Redact** and black out scanned pages by default. | User request: consistent tokens are the expected default for collections; realistic surrogates stay one click away. |
| Memory | One inference worker (model loaded once, idle-unload after 10 min), one document worker (one PDFium instance, each document closed after its call; a crashed instance is replaced), sequential document queue, viewer virtualized (only visible ±1 pages rendered, LRU of 8 bitmaps), pdf.js document destroyed on doc switch. | 2 workers double memory for no gain; page bitmap @1.5× ≈ 17 MB. |
| Limits (*provisional*) | See `src/config/limits.ts`: 500 pages / 1.6 M chars per document; PDF ≤ 200 MB, DOCX ≤ 100 MB; warn > 250 pages (WebGPU) / > 40 pages (WASM). | Throughput ≈ 4 pages/s WebGPU, ≈ 0.5 pages/s WASM (≈1,300 positions per Polish legal page). Corpus verified to 500 pages. |

## Limits

From `src/config/limits.ts`. **These are provisional:** they come from partial benchmarks on an Apple M1 Max and
should be re-measured with the e2e and bench suites.

| Limit | Value | Notes |
|---|---|---|
| Pages per document | 500 | Hard cap; the largest size verified end to end |
| Characters per document | 1.6 M | Hard cap (500 dense pages ≈ 1.4 M) |
| PDF / DOCX file size | 200 MB / 100 MB | Hard caps (PDFium loads the whole file into WASM memory) |
| Long-document warning | > 250 pages (WebGPU), > 40 pages (WASM) | More than about 60 s of processing |
| Collection warning | > 5,000 pages | Soft warning |
| ETA seed throughput | 4 pages/s (WebGPU), 0.5 pages/s (WASM) | Replaced by measured speed at runtime. Measured under load: about 2.2 pages/s on WebGPU fp16 for a 500-page PDF |
| Rendered PDF pages kept | 8 bitmaps (LRU) | About 17 MB each at 1.5× |
| Model idle unload | 10 min | Frees 1.5–3 GB; configurable |

Memory: loading the model peaks at about 3.4 GB on WebGPU fp16 and 2.1 GB on WASM q8 (external data), and
settles at about 1.6 / 1.2 GB.

## Module map and ownership

```
src/core/            pure TS (no DOM) — shared by workers, services, tests, Node scripts
  types.ts           domain types (PII labels, Span, Mention, Entity, OutputMode, APPLIED_STATUSES)
  detect/            decoder.ts (model decoding), rules.ts (+ mergeSpans, findNonPersonalRanges), pipeline.ts,
                     sensitive.ts, propagate.ts
  pdf/               geometry.ts, pagetext.ts, paragraphs.ts (paragraph rule), ink-snap.ts, pdfium/ (WASM runtime,
                     text + quads, redaction, clean / raster output, metadata and flattening, fallback font)
  docx/              extract.ts, rewrite.ts, xml.ts, zip.ts, validate.ts
  resolve/           EntityResolver, normalization, Polish morphology
  pseudo/            PseudonymRegistry (surrogates), policy (OutputMode/per-label actions), apply
  search.ts          literal / regex / inflection-aware search over texts
src/config/limits.ts document / collection limits
src/workers/         inference.worker.ts (transformers.js + decoder + rules + cache), document.worker.ts (PDFium + docx)
src/services/        contracts.ts (THE interface), db.ts (Dexie; in-memory in incognito), workspace.ts (incognito flag),
                     inference.ts / documents.ts (worker clients),
                     pipeline.ts (queue), entities.ts (public entry of the entity service) with entity-store.ts
                     (state, persistence, mutex), entity-pipeline.ts, entity-review.ts, entity-search.ts and
                     entity-output.ts (replacements, key-file data),
                     export.ts / vault.ts (zip, key file, AES-GCM), hooks.ts (React hooks), index.ts (ServicesApi)
src/app/             React UI: ui/ (design system), shell/, features/{projects,upload,settings,export,viewer,entities,search,incognito}
```

Data flow: `addFiles` → blob + DocumentRecord → document worker `ingest` (text, segments, PDF geometry, DOCX viewer
model, metadata) → inference worker `detect` (cache → model → rules → merge) streamed per segment → `entities`
(resolver links + pseudonyms, then propagation across the project) → UI (liveQuery). Export: replacements from
mentions × entities × policy → document worker `exportDocument` → self-check for leaks → zip.

### Area redaction (PDF)

For what text marking cannot reach (signatures, stamps, photos, handwriting, parts of scanned pages) the user draws
boxes on PDF pages ("Draw box" in the viewer toolbar, key B, Original layout only). Boxes are
`DocumentRecord.areaRedactions` (`AreaRedaction`: page + rect in PDF user space, the space of `PdfPageInfo.box`): no
table of their own, kept when the document is reprocessed, deleted with it; services `addAreaRedaction` /
`updateAreaRedaction` / `removeAreaRedactions` normalize, clamp to the page box and refuse boxes under 2 pt per side.
The viewer maps them through `pageTransform` (rotation in 90° steps keeps them axis-aligned).

- Export: `ExportRequest.pdf.areas` → `pdfAreaItems` (`src/core/ingest/export.ts`) → one `RedactionItem` per box with
  `area: true`, quad = the box, black box in every PDF style; a replacement drawn under a box loses its label
  (`dropLabelsUnderAreas`). The engine applies area items after the replacement items, with no removal padding and no
  label, and removes the glyphs, picture pixels and drawings under the box: a path or shading at least half under it
  is removed, a form XObject only when the box covers it entirely, otherwise the rule recurses into the form's objects
  (`removeCoveredDrawings`, `src/core/pdf/pdfium/redact.ts`).
- Text: characters whose box touches an area (`charsInRect(…, "touch")`, `src/core/pdf/areas.ts`) are masked as `███`
  in the plain-text copy (a replacement overlapping them is absorbed) and shown black in the text layout's Preview.
- Self-check: each box counts once in `verify.checked`; a re-extracted non-whitespace character whose centre lies in a
  box (`checkAreaLeaks`, compared through the visible page so a rebuilt output page may have another origin) counts in
  `verify.leaked` with the sample "page N, area box" and a warning.
- A box covers what the user chose, not the page: scanned pages that are not blacked out stay flagged.

## Conventions

- TypeScript 7 strict, ES modules, React 19 function components, Tailwind 4 utility classes with tokens from
  `src/styles.css`, Radix primitives, lucide icons. No `any` in public APIs.
- Workers via Comlink (`Comlink.expose` / `Comlink.wrap`); transfer ArrayBuffers/typed arrays.
- Never log document text or PII to the console: logs end up in bug reports.
- All IndexedDB / localStorage access wrapped in try/catch where failure is possible; the app must work in a
  private window (storage may be ephemeral).
- Tests: Vitest for `src/core` + services (fake-indexeddb), Playwright for e2e (`tests/e2e`).
- Formatting and lint: Biome (`biome.jsonc`; `pnpm run lint`, `pnpm run format`), checked in CI. Rules switched off
  there carry their reason. ESLint is not used: its TypeScript plugin does not support TypeScript 7 yet.
- Dependencies: pnpm, version pinned in `package.json`. `pnpm-workspace.yaml` sets the install policy: no dependency
  runs install scripts, a version must have been public for a day, and a release published with weaker guarantees
  than earlier ones is refused. Import only packages that `package.json` declares; pnpm does not expose the others.
- `pseudoano` is the project's original codename. It survives in identifiers (database names, storage keys, the
  key-file format, environment variables); the product name lives in `src/config/brand.ts`.
