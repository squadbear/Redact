# Contributing

Thanks for helping. Setup is in the [README](README.md#run-locally); the design, the measurements behind it and the
code conventions are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Ground rules

- **No real personal data, anywhere.** Do not commit, attach or paste real documents, names or identifiers: not in
  issues, pull requests, fixtures or screenshots. Reproduce problems with the synthetic corpus (`pnpm run corpus`) or
  with a made-up snippet.
- **Keep documents on the device.** The hosted workspace processes documents inside the browser and loads code and models from its own origin. The localhost package serves assets and explicit inputs through its paired loopback connection. The launcher provisions the pinned model before opening inputs.
- **Decisions come with measurements.** If you change a backend, an engine or a limit, re-run the relevant benchmark
  in `bench/` and put the numbers in the pull request.

## Before you open a pull request

```bash
pnpm run lint            # formatting and lint (Biome); `pnpm run format` fixes what it can
pnpm run typecheck
pnpm test                # unit tests; corpus-based suites are skipped when tests/corpus/out is missing
pnpm run test:e2e        # when you touch the pipeline, export or UI; needs the model files and the corpus
```

`pnpm install` also enables a pre-commit hook (`.githooks/pre-commit`) that runs the lint on the files you commit.

Tests that select UI text live in `tests/e2e`. If you change a label, update them in the same pull request.

## Test suite

```bash
pnpm run typecheck                # tsc, strict, whole repo incl. tests
pnpm test                         # vitest: tests/unit (core, workers' logic, services on fake-indexeddb, UI models)
pnpm run test:e2e                 # Playwright: both projects (chromium-webgpu, chromium-wasm) against the Vite dev server
pnpm run test:e2e:webgpu          # one project; test:e2e:wasm likewise
node scripts/with-lock.mjs pnpm exec playwright test  # serialize with other GPU/CPU-heavy runs
PSEUDOANO_E2E_SHOTS=/tmp/shots pnpm run test:e2e  # also save step screenshots there (always attached to the report)
pnpm run corpus                   # regenerate the synthetic corpus in tests/corpus/out (needs Playwright Chromium)
pnpm run corpus:verify            # corpus self-check: GT integrity and extraction coverage
pnpm run bench:scale              # ingest/export timings 1–500 pages (Node, PDFium)
```

The e2e suite needs the model files in `models/` and the corpus in `tests/corpus/out`. It runs the Vite dev server on
port 5410 (`PSEUDOANO_E2E_PORT`). The WebGPU project uses `--enable-unsafe-webgpu --use-angle=metal` (macOS); on
Linux, adjust the flags in `playwright.config.ts`. What the suite covers:

- **`tests/e2e/smoke.spec.ts`:** the whole workflow on 3 case-kowalski documents with the real model: upload and
  processing; the main party as one entity across all documents; highlights in the PDF viewer; marking a selection
  as PERSON_NAME; inflected search; marking every hit of a missed mention from search; export. It then unzips the
  export in Node and re-extracts each file (PDFium for PDF, the OOXML extractor for DOCX) to check three things:
  - every ground-truth mention the app replaced is gone,
  - the expected indexed placeholders are present,
  - the key file restores the placeholders.
- **`tests/e2e/incognito.spec.ts`:** incognito sessions: from the main app's *Incognito* button to a new tab, quick
  redaction of a PDF (the suggested sensitive phrases are asked about and applied; re-extracted with PDFium: no applied
  GT mention left, black boxes only) and of Word files (bare `.redacted.docx`, then *Download all (.zip)*, comments
  and revisions removed), a scanned PDF (blacked out by default; switched off, the button asks; checked per page with
  PDFium), then proof that nothing was persisted (IndexedDB databases and rows, detection cache, local / session
  storage) and that a reload starts empty.
- **`tests/e2e/inference.spec.ts`:** the inference worker alone: WebGPU, the WASM fallback, cache, cancel and unload.

Benchmarks and research harnesses live in `bench/*`; each `run.mjs` documents its usage in its header. Results are in
`research/`.

### Last e2e runs (Apple M1 Max, 32 GB, other workloads running; 3–5 runs per backend)

| Backend | Model ready after upload | 3 documents ready (8 pages, 18 k chars) | Export (3 docs) | GT check |
|---|---|---|---|---|
| WebGPU fp16, batch 8 | 5.8–6.9 s (worker load 4.8–5.8 s, fresh profile) | 8.9–9.7 s | 0.3 s | 0 leaks; 93.5–100% of core GT occurrences replaced |
| WASM q8, 8 threads | 4.4–4.6 s (worker load 3.3–3.7 s) | 26.1–30.7 s | 0.3 s | 0 leaks; same coverage |

Ground-truth mentions the app does not replace are health and criminal-record phrases (suggestions by design), one
of three occurrences of an address, a bar-registration number and a partnership name.

## Licensing

Contributions are accepted under the [Apache License 2.0](LICENSE), the same licence as the rest of the code in
this repository. There is no separate contributor agreement.

Bundled dependencies are under permissive licences (`THIRD-PARTY-LICENSES.txt` in every build lists them). The one
copyleft file in a build is an asset, not code: the Liberation Sans fonts pdf.js ships in its `standard_fonts`
(GPL-2.0 with the font exception), which the viewer uses for fonts a PDF does not embed. Please raise an issue before
adding a dependency under a copyleft or non-commercial licence.
