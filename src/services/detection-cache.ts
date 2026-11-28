// Main-thread access to the detection cache (IndexedDB "pseudoano-cache", schema and row ownership in
// src/workers/inference-cache.ts), added for storage breakdown / cleanup:
//
//   detectionCacheStats()        number of entries for Settings → Storage
//   clearDetectionCache()        Settings → Storage → Clear
//   releaseDetectionCache(ids)   before documents are deleted: drop them as owners (rows left without owners go) and
//                                delete ownerless legacy rows whose keys match their segment texts
//   adoptLegacyCache(id, text)   before a document's text is dropped for re-processing: its ownerless rows become its
//                                own, so a later delete still finds them without the text
//   sweepDetectionCache()        safety net: release owners that are no longer documents (crash mid-delete, other tab)
//
// The main thread opens the same Dexie schema as the worker, so none of this needs the model or starts the inference
// worker. It only opens a database that already exists (never creates one). An incognito session never touches it.
// Everything is best-effort: a failure here never blocks deleting a document or a collection.
import { MODEL_OUTPUT_VERSION } from "../core/detect/pipeline";
import {
  adoptLegacyKeys,
  CACHE_DB_NAME,
  CacheDB,
  cacheKey,
  deleteLegacyKeys,
  ownerIds,
  releaseOwners,
} from "../workers/inference-cache";
import type { DocContentRecord, ModelVariant } from "./contracts";
import { db } from "./db";
import { isIncognito } from "./workspace";

/**
 * Every variant that can have written cache rows (the key includes the variant). fp32 is no longer offered, but rows
 * an earlier version wrote for it must still be found when their document is deleted.
 */
export const CACHE_VARIANTS: readonly (ModelVariant | "fp32")[] = ["fp16", "q4f16", "q8", "fp32"];

export interface DetectionSegment {
  index: number;
  start: number;
  end: number;
  text: string;
}

/**
 * The detection units of a document exactly as the pipeline sends them to the model: non-empty segments that are not
 * whitespace only. Shared with pipeline.detect() so cache keys recomputed at delete time match the written ones.
 */
export function detectionSegments(text: string, segments: DocContentRecord["segments"]): DetectionSegment[] {
  const out: DetectionSegment[] = [];
  for (const s of segments) {
    if (s.end <= s.start) continue;
    const segText = text.slice(s.start, s.end);
    if (!/\S/.test(segText)) continue;
    out.push({ index: s.index, start: s.start, end: s.end, text: segText });
  }
  return out;
}

/** Cache keys of a document's segment texts for every variant at the current MODEL_OUTPUT_VERSION. */
export async function documentCacheKeys(content: Pick<DocContentRecord, "text" | "segments">): Promise<string[]> {
  const texts = [...new Set(detectionSegments(content.text, content.segments).map((s) => s.text))];
  return Promise.all(texts.flatMap((t) => CACHE_VARIANTS.map((v) => cacheKey(MODEL_OUTPUT_VERSION, v, t))));
}

// ------------------------------------------------------------------------------------------------ connection

let dbName = CACHE_DB_NAME;
let conn: CacheDB | undefined;
/** Test hook: make every operation fail (simulates a broken / blocked IndexedDB). */
let broken = false;

async function exists(): Promise<boolean> {
  try {
    const list = await indexedDB.databases?.();
    return list ? list.some((d) => d.name === dbName) : true;
  } catch {
    return true;
  }
}

/** The cache database when it exists, else null (also in incognito and without IndexedDB). */
async function open(): Promise<CacheDB | null> {
  if (broken) throw new Error("detection cache unavailable");
  if (isIncognito() || typeof indexedDB === "undefined") return null;
  if (conn) return conn;
  if (!(await exists())) return null;
  conn = new CacheDB(dbName);
  return conn;
}

const errName = (e: unknown): string => (e instanceof Error ? e.name || "Error" : "Error");

// ------------------------------------------------------------------------------------------------ operations

/** Number of cached rows. null in an incognito session or without IndexedDB; 0 when the cache was never created. */
export async function detectionCacheStats(): Promise<{ entries: number } | null> {
  if (isIncognito() || typeof indexedDB === "undefined") return null;
  try {
    const c = await open();
    return { entries: c ? await c.results.count() : 0 };
  } catch {
    return null;
  }
}

export async function clearDetectionCache(): Promise<void> {
  const c = await open();
  await c?.results.clear();
}

/**
 * Releases the cache rows of documents about to be deleted. Must run while their contents rows still exist (legacy
 * rows are found by recomputing keys from the segment texts). Never throws.
 */
export async function releaseDetectionCache(docIds: ReadonlyArray<string>): Promise<void> {
  if (!docIds.length) return;
  try {
    const c = await open();
    if (!c) return;
    // Every row without owners counts, not only the ones flagged legacy: a tab still running pre-v2 code writes rows
    // with neither owners nor the flag. One bulkGet per document.
    for (const id of docIds) {
      const content = await db.contents.get(id);
      if (content) await deleteLegacyKeys(c, await documentCacheKeys(content));
    }
    await releaseOwners(c, docIds);
  } catch (e) {
    // Counts / ids only: never document text.
    console.warn(`pseudoano: could not release detection cache rows of ${docIds.length} document(s): ${errName(e)}`);
  }
}

/**
 * Before a document's text is deleted for re-processing: rows without owners whose keys match its segment texts become
 * owned by it, so deleting the document later releases them even if it is never extracted again. Never throws.
 * // added for cleanup
 */
export async function adoptLegacyCache(
  docId: string,
  content: Pick<DocContentRecord, "text" | "segments"> | undefined,
): Promise<void> {
  if (!content) return;
  try {
    const c = await open();
    if (!c) return;
    await adoptLegacyKeys(c, await documentCacheKeys(content), docId);
  } catch (e) {
    console.warn(`pseudoano: could not adopt detection cache rows of 1 document: ${errName(e)}`);
  }
}

/**
 * Releases rows owned by ids that are no longer documents (a delete interrupted by a crash, or done while the cache
 * was unavailable). Owner ids are read before the document ids, so a document added meanwhile is never released.
 * Returns the number of released owner ids. Never throws.
 */
export async function sweepDetectionCache(): Promise<number> {
  if (isIncognito()) return 0;
  try {
    const c = await open();
    if (!c) return 0;
    const owners = await ownerIds(c);
    if (!owners.length) return 0;
    const present = new Set((await db.documents.toCollection().primaryKeys()).map(String));
    const gone = owners.filter((o) => !present.has(o));
    if (gone.length) await releaseOwners(c, gone);
    return gone.length;
  } catch {
    return 0;
  }
}

/** Test hooks: use another database name (closes the current connection) / simulate an unavailable cache. */
export function __setDetectionCacheForTests(opts: { name?: string; broken?: boolean }): void {
  conn?.close();
  conn = undefined;
  dbName = opts.name ?? CACHE_DB_NAME;
  broken = opts.broken ?? false;
}
