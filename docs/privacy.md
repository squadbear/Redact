# Privacy

- **Nothing leaves the browser.** Remote model loading is disabled (`allowRemoteModels = false`) and the ONNX
  runtime is served from `/ort/`. By default transformers.js would fetch it from jsDelivr, so `/ort/` matters. A
  production-build check confirmed the page contacts no host other than its own origin.
- **Storage:** originals, extracted text, mentions, entities and each collection's pseudonym secret are kept in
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
- **The key file contains the original personal data.** It maps every original to its pseudonym (under the export's
  output mode, so an Indexed collection exported as Pseudonym gets the realistic stand-ins). Give it a
  passphrase: it is then encrypted with PBKDF2-SHA256 (600,000 iterations) and AES-GCM-256. Store it separately from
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
