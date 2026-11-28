// Cached model files (Cache Storage) for the storage breakdown (added for storage breakdown).
//
// Only caches that exist are opened (caches.open on a listed name never creates one). Sizes come from the
// Content-Length header; the body is only read when the header is missing, and otherwise cancelled.
//
// Holding a Cache object (even after caches.delete) keeps Chrome counting its files until that object is garbage
// collected (measured: 620 MB stayed in navigator.storage.estimate() for 10-60 s). The app therefore runs this in a
// short-lived worker (storage-probe.worker.ts) that is terminated right after, so nothing in the page holds one.
import { MODEL_CACHE_NAME } from "./inference-plan";

export interface CachedFile {
  url: string;
  bytes: number;
}

async function responseBytes(res: Response): Promise<number> {
  const h = res.headers.get("content-length");
  const n = h === null ? Number.NaN : Number(h);
  if (Number.isFinite(n) && n >= 0) {
    try {
      await res.body?.cancel();
    } catch {
      /* already consumed / not cancellable */
    }
    return n;
  }
  try {
    return (await res.blob()).size;
  } catch {
    return 0;
  }
}

/** Files of the model cache with their sizes ([] without Cache Storage or when the cache does not exist). */
export async function listModelCacheFiles(names: readonly string[] = [MODEL_CACHE_NAME]): Promise<CachedFile[]> {
  if (typeof caches === "undefined") return [];
  const out: CachedFile[] = [];
  let existing: string[];
  try {
    existing = (await caches.keys()).filter((n) => names.includes(n));
  } catch {
    return [];
  }
  for (const name of existing) {
    try {
      const cache = await caches.open(name);
      for (const req of await cache.keys()) {
        const res = await cache.match(req);
        if (res) out.push({ url: req.url, bytes: await responseBytes(res) });
      }
    } catch {
      /* cache deleted meanwhile */
    }
  }
  return out;
}
