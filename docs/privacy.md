# Privacy

## Hosted browser workspace

- **Nothing leaves the browser.** Remote model loading is disabled (`allowRemoteModels = false`) and the ONNX
  runtime is served from `/ort/`. By default transformers.js would fetch it from jsDelivr, so `/ort/` matters. A
  production-build check confirmed the page contacts no host other than its own origin.
- **Storage:** originals, extracted text, mentions and collection entities are kept in
  IndexedDB in the user's browser profile. Inference results are cached by content hash in a second database, and
  model files in Cache Storage. Deleting a collection removes its data. *Settings → Storage* shows usage and can
  clear the inference cache. Treat the workstation profile as holding the original documents.
- **Incognito sessions** (`/app/?incognito`) keep everything in the tab's memory: the same schema on fake-indexeddb
  (loaded only there), no detection cache reads or writes, no localStorage writes (the tab only reads the main app's
  theme and model preferences), no persistence request, and no BroadcastChannel post leaves the tab (this mutes
  Dexie's cross-tab change feed whatever its channel is called). Only the model
  files stay in Cache Storage / the HTTP cache. `tests/e2e/incognito.spec.ts` checks this after a full session.
- **Restoring an agent reply happens in the browser.** The dialog can use the current collection or read a CSV or JSON
  key from the original export. File mode keeps the key and any passphrase in memory for the dialog and leaves
  the workspace unchanged. Closing the dialog clears the pasted text and its restored copy. If you copy the result,
  the clipboard contains the restored personal details.
- **The key file contains the original personal data.** It records the original details and their replacements. A
  passphrase encrypts it with PBKDF2-SHA256 (600,000 iterations) and AES-GCM-256. Store it separately from
  the exported documents.
- **Know the limits before sharing an export:**
  - Scanned pages have no text layer and are **not** analysed. The viewer flags them, and you can black them out on
    export (incognito *Redact* sessions do so by default).
  - Health and criminal-record phrases are only suggested; accept them in the Review tab to mask them.
  - Exported file names keep the original names.
  - Text the viewer does not show is still extracted, detected and redactable: text outside the visible page area
    (CropBox) and text in optional-content layers that are switched off. The box and replacement PDF styles do not
    keep layer settings, so a hidden layer becomes visible in the exported file.
  - Metadata attached to a picture or a drawing inside a page (an XMP packet a camera or a design program wrote into
    an embedded photo) stays in the box and replacement PDF styles unless that object is redacted: the PDF engine
    cannot remove it. The export reports it with a warning and its values are part of the leak self-check; the
    *Rasterized* style drops it.
  - Detection quality was measured on a synthetic corpus. **Review before you share.**
- The app never logs document text. Export reports contain counts and settings, not mention text or collection
  names.

## Localhost launcher

The launcher checks model files when starting a review. It downloads missing baseline files from Hugging Face and optional GPU weights from redact.squadbear.com when the user chooses to load that variant. Auto can reuse installed fp16 weights on compatible hardware. The launcher verifies pinned hashes and reuses files from its revision-specific disk cache. On macOS this is under `~/Library/Caches/SquadBear Redact/models/`. Set `REDACT_CACHE_DIR` to relocate the cache or `REDACT_MODEL_DIR` to use an existing model directory offline. The download requests contain model filenames. The browser reviews documents over loopback and runs detection locally.

Each run opens a private link. Its credential pairs the tab with this launcher. Keep the link private until the process exits. File paths supplied at launch authorize those files. The browser receives a snapshot and works in memory. The local inference worker skips browser database and model-cache writes.

With `files`, a reviewer can pick or drop private originals in the browser and approve writing the generated copies to a new folder: `.redact/<request ID>/` in the current directory, which ignores itself in Git, or a new `--out` folder. The command prints that folder path after successful approval and delivery. Source filenames, the restore map and the private browser link are excluded from that output. `open ID REPLY` shows a restored reply only in the browser and prints counts. Links in a restored reply are shown as text with their address, not as clickable links, so one click can't send restored details to a website. The `/redact` skill tells an agent to read only the approved copies, but it is guidance, not a barrier. An agent running with your account's full permissions can still open the originals and the restore database. For a hard boundary, run `redact files …` yourself, outside the agent's sandbox, and give the sandboxed agent only the printed `.redact/<id>/` folder. Keep the originals and Redact's data folder out of the agent's reach.

Approval writes the exact reviewed text or the list of exported files and issued placeholders, together with the reversible placeholder map and source references to `redact.sqlite3` in the current user's application data directory. On macOS the default directory is `~/Library/Application Support/SquadBear Redact`, on Windows it is `%LOCALAPPDATA%\SquadBear\Redact`, and on Linux it is `$XDG_DATA_HOME/squadbear-redact` (defaults to `~/.local/share/squadbear-redact`). `REDACT_DATA_DIR` selects a different private directory. The database contains readable personal data. A backup of it contains the same information.

A source reference records its order, format and content hash. File exports also record each generated copy’s neutral filename and SHA-256 digest. The ZIP contains the reviewed documents. The private mapping stays in the database. If the user opts in, Redact also records available CLI file paths and review decisions that it can replay against a matching version. Browser-picked files need to be selected again. Original file bytes and pasted replies stay out of the database. Collection identities are independent of documents. Forgetting a request removes its restore record. Remembered identities remain available for future requests. Forgetting an entire collection removes its identities and its associated requests after confirmation.
