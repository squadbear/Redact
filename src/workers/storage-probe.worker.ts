// Short-lived worker that lists the cached model files and is terminated by the caller right after it answers
// (added for storage breakdown). See model-cache.ts for why this does not run on the main thread.
import { listModelCacheFiles } from "./model-cache";

self.onmessage = () => {
  void listModelCacheFiles().then(
    (files) => self.postMessage({ ok: true, files }),
    (e: unknown) => self.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) }),
  );
};
