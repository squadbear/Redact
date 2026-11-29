# SquadBear Redact

[![CI](https://github.com/squadbear/Redact/actions/workflows/ci.yml/badge.svg)](https://github.com/squadbear/Redact/actions/workflows/ci.yml)

**Anonymize PDF, Word and Markdown documents before you give them to ChatGPT, Claude, Codex or any other LLM.** SquadBear
Redact finds names, IDs, addresses and contact details and replaces them with consistent placeholders. It runs
entirely in your browser: nothing is uploaded.

**Try it at <https://redact.squadbear.com>.** Open source by [SquadBear](https://squadbear.com); detection model by
[bards.ai](https://bards.ai).

![A sample invoice shows highlighted sender details on the left and masked recipient details on the right.](docs/images/detection-and-masking.png)

## Why anonymize documents before using an LLM

Whatever you paste or upload to an AI assistant leaves your machine. Contracts, invoices, HR files, court and
medical documents carry other people's personal data, and under GDPR you stay responsible for it.

The model rarely needs to know who the people are. To summarize, translate, review or extract data it needs the
text and a way to tell one person from another. So remove the personal data first and send the rest.

## How to use it with ChatGPT, Claude, Codex or Claude Code

1. Open the [Redact workspace](https://redact.squadbear.com/app/) (or [run it locally](#run-locally)) and drop in your PDF, DOCX, text or
   Markdown files. Detection runs in the browser.
2. Review the highlights and mark anything that was missed: select text, search, or draw a box over a signature
   or stamp.
3. Export. Tick *Plain-text copies* if you want to paste text into a chat instead of attaching a file.
4. Give the reviewed copies to your agent and ask it to keep placeholders or pseudonyms exactly as written.
5. Open *Restore agent reply* and paste the agent’s text or Markdown. Choose *Current collection* and the replacement
   setting used for export, or choose *Key file* and select the CSV or JSON saved with those documents.
   Review the restored details before copying the internal version.

To restore a reply on another device or after closing an incognito session, include a key when exporting the
documents. Extract only the reviewed copies for the agent. Keep the key separately and open it in Redact when the reply is ready.
Black boxes and shared labels carry no unique identity to restore.

It works the same for Gemini, Copilot and local models, and before documents enter anything an AI tool reads
from: a repository a coding agent (Codex, Claude Code, Cursor) works in, a RAG index or vector store, a
fine-tuning or evaluation set. Placeholders are consistent across a whole collection, so questions that span
several documents still work.

## Anonymization or pseudonymization: which output to choose

| Output | Looks like | Use it when |
|---|---|---|
| Indexed placeholders (default) | `[PERSON_NAME_1]` | You give documents to an LLM: it can tell people apart, and you can map the answer back. |
| Realistic pseudonyms | `Maria Zielińska` | The text has to read naturally: translation, demos, test data. |
| Labels | `[PERSON_NAME]` | It does not matter who is who. |
| Black boxes | `██████` | You publish or disclose the document. This cannot be reversed. |

Placeholders and pseudonyms are pseudonymization: the key file restores the originals. Labels and black boxes
cannot be mapped back.

## What it does

- **Detects** personal data (PII) in the 24 official EU languages (Polish first), with a model plus rules for
  identifiers such as PESEL, NIP and IBAN.
- **Replaces it consistently:** the same person, company or ID gets the same placeholder in every document of a
  collection.
- **Lets you review:** a PDF and DOCX viewer where you can search, mark more text, draw boxes over pictures, and
  merge or reject entities.
- **Exports** PDFs with true redaction (the text is removed, not covered), rewritten DOCX files, and text and
  Markdown files with their layout kept.
  Every exported file is read back and checked for leaked originals.
- **Incognito tab** for a one-off redaction: nothing is stored.

## Run locally

Needs Node 22+, [pnpm](https://pnpm.io/installation) 12 and a Chromium-based browser for WebGPU; other browsers
fall back to WASM.

```bash
pnpm install
pnpm run fetch-model    # downloads the model (309 MB) into models/
pnpm run dev            # http://localhost:5173
```

Open `/app/` for the workspace or `/guides/` for the redaction guides. The homepage and guides are static HTML.

## Deploy

`pnpm run build` writes a static site to `dist/`. The server has to send cross-origin isolation headers and serve
the model files under `/models/`. [`docs/deployment.md`](docs/deployment.md) has the requirements and nginx,
Caddy and Cloudflare Workers examples. Each `v*` tag gets a GitHub release with the built site attached.

## Before you share an export

- **Review first.** No detector finds everything, and context can identify a person even without the name.
- Scanned pages have no text layer and are not analysed. The viewer flags them and export can black them out.
- Health and criminal-record phrases are only suggested; accept them in the Review tab to mask them.
- The key file maps pseudonyms back to the originals. Give it a passphrase and store it apart from the export.

Details are in [`docs/privacy.md`](docs/privacy.md).

## Development

The public pages are rendered at build time by [the site templates](site/pages.mjs). Add an English article to [the guide collection](site/guides.mjs) to generate its page, directory entry and sitemap URL. The workspace has a separate Vite entry at `/app/`.

```bash
pnpm run lint           # formatting and lint
pnpm run typecheck
pnpm test               # unit tests
pnpm run test:e2e       # needs the model files and `pnpm run corpus`
```

[`ARCHITECTURE.md`](ARCHITECTURE.md) explains the design and the measurements behind it.
[`CONTRIBUTING.md`](CONTRIBUTING.md) covers pull requests and tests, [`SECURITY.md`](SECURITY.md) how to report a
privacy or security problem. Never attach real documents to an issue.

## Credits and licence

- **Model:** [`bardsai/eu-pii-anonimization-multilang-v3`](https://huggingface.co/bardsai/eu-pii-anonimization-multilang-v3)
  by **[bards.ai](https://bards.ai)**, Apache-2.0. It is downloaded by `pnpm run fetch-model`, not stored here. The
  decoder in `src/core/detect/decoder.ts` is a port of their reference decoder.
- **Code:** Apache-2.0 ([`LICENSE`](LICENSE), [`NOTICE`](NOTICE)).
- **PDF engine:** [PDFium](https://pdfium.googlesource.com/pdfium/) (BSD-3-Clause and Apache-2.0) in the WebAssembly
  build [`@embedpdf/pdfium`](https://github.com/embedpdf/embed-pdf-viewer) (MIT), for text extraction, redaction
  and export. Replacement texts and non-embedded fonts use the bundled
  [Liberation Sans](https://github.com/liberationfonts/liberation-fonts) (SIL OFL 1.1). The viewer draws pages with
  [pdf.js](https://mozilla.github.io/pdf.js/) (Apache-2.0).
- *Settings → About* links to the source of the build when `repository` in `package.json` or `VITE_SOURCE_URL` is
  set.
- Every build includes `THIRD-PARTY-LICENSES.txt` with the licences of all bundled dependencies.
