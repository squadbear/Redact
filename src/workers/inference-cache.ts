// Inference result cache (IndexedDB "pseudoano-cache", separate from the app DB so it can be dropped freely).
//
// Stores the MODEL's spans of one segment text, keyed by sha256(MODEL_OUTPUT_VERSION, variant, text). Rules, merge
// and keyword suggestions are recomputed on every hit (cheap), so changing them never invalidates the cache.
// Spans are packed into a Float64Array [start, end, labelIndex, score] x n (~32 bytes per span, no strings).
// Eviction: least recently used rows are deleted when the row count exceeds `maxEntries`.
//
// Ownership (v2, added for cleanup): every row lists the documents that produced or reused it (`owners`, a multiEntry
// index). Deleting a document removes it from its rows; rows left without owners are deleted. Rows written before v2
// (or without an owner) carry `legacy: 1` instead and are deleted by their recomputed keys when a document with that
// text is deleted (src/services/detection-cache.ts). Invariant: a row has non-empty `owners` or `legacy: 1`.
//
// The inference worker owns lookups and writes; the main thread opens the same schema (CacheDB) for storage stats and
// cleanup, so neither needs the model. An incognito session never opens it at all.
//
// Every worker-side operation is best-effort: IndexedDB can be missing or fail (private windows, quota). On the first
// failure the cache disables itself for the lifetime of the worker; detection still works, just without reuse.

import Dexie, { type DexieOptions, type Table } from "dexie";
import { PII_LABELS, type PiiLabel, type Span } from "../core/types";

export const CACHE_DB_NAME = "pseudoano-cache";

export interface CacheRow {
  key: string;
  spans: Float64Array;
  createdAt: number;
  usedAt: number;
  /** Documents whose segments produced or reused this row (v2). // added for cleanup */
  owners?: string[];
  /** 1 = no known owner (written before v2, or by a caller that passed none). // added for cleanup */
  legacy?: 1;
}

export class CacheDB extends Dexie {
  results!: Table<CacheRow, string>;
  constructor(name = CACHE_DB_NAME, options?: DexieOptions) {
    super(name, options);
    this.version(1).stores({ results: "key, usedAt" });
    // v2 (added for cleanup): owner documents per row. Existing rows stay valid cache entries and are flagged legacy.
    this.version(2)
      .stores({ results: "key, usedAt, *owners, legacy" })
      .upgrade((tx) =>
        tx
          .table<CacheRow, string>("results")
          .toCollection()
          .modify((r) => {
            if (!r.owners?.length) r.legacy = 1;
          }),
      );
  }
}

const LABEL_INDEX = new Map<PiiLabel, number>(PII_LABELS.map((l, i) => [l, i] as const));
/** Rough bytes per row besides the span array (key, timestamps, owners, index entries). cacheStats() only. */
const ROW_OVERHEAD = 160;
/** Rows sampled to estimate the average row size (a full scan of 50,000 rows takes ~1 s). */
const STATS_SAMPLE = 200;

export function encodeSpans(spans: ReadonlyArray<Span>): Float64Array {
  const out = new Float64Array(spans.length * 4);
  spans.forEach((s, i) => {
    out[4 * i] = s.start;
    out[4 * i + 1] = s.end;
    out[4 * i + 2] = LABEL_INDEX.get(s.label) ?? -1;
    out[4 * i + 3] = s.score ?? Number.NaN;
  });
  return out;
}

/** Inverse of encodeSpans; span text is re-sliced from the segment text. Returns null for a corrupt row. */
export function decodeSpans(text: string, packed: Float64Array): Span[] | null {
  if (!(packed instanceof Float64Array) || packed.length % 4 !== 0) return null;
  const out: Span[] = [];
  for (let i = 0; i < packed.length; i += 4) {
    const start = packed[i],
      end = packed[i + 1],
      li = packed[i + 2],
      score = packed[i + 3];
    const label = PII_LABELS[li];
    if (!label || !(start >= 0 && end > start && end <= text.length)) return null;
    const s: Span = { start, end, label, text: text.slice(start, end) };
    if (!Number.isNaN(score)) s.score = score;
    out.push(s);
  }
  return out;
}

export async function sha256Hex(input: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const buf = await crypto.subtle.digest(
    "SHA-256",
    typeof input === "string" ? new TextEncoder().encode(input) : input,
  );
  const b = new Uint8Array(buf);
  let hex = "";
  for (let i = 0; i < b.length; i++) hex += b[i].toString(16).padStart(2, "0");
  return hex;
}

/** Cache key of a segment text for one model output version + variant. */
export function cacheKey(modelVersion: string, variant: string, text: string): Promise<string> {
  return sha256Hex(`${modelVersion}\u0000${variant}\u0000${text}`);
}

/** Approximate stored bytes of one row. */
function rowBytes(r: CacheRow): number {
  let n = (r.spans?.byteLength ?? 0) + ROW_OVERHEAD;
  for (const o of r.owners ?? []) n += o.length;
  return n;
}

// ------------------------------------------------------------------------------------------- shared operations
// Used by the worker (InferenceCache) and by the main thread (src/services/detection-cache.ts). They throw on
// IndexedDB errors; callers decide how best-effort they are.

/** Row count and approximate size (count + a sample of rows, not a full scan). */
export async function statsOf(db: CacheDB): Promise<{ entries: number; approxBytes: number }> {
  const entries = await db.results.count();
  if (!entries) return { entries: 0, approxBytes: 0 };
  let n = 0,
    bytes = 0;
  await db.results.limit(STATS_SAMPLE).each((r) => {
    n++;
    bytes += rowBytes(r);
  });
  return { entries, approxBytes: n ? Math.round((bytes / n) * entries) : entries * ROW_OVERHEAD };
}

/**
 * Removes `docIds` from the owners of their rows; rows left without owners are deleted. One transaction, so a
 * concurrent hit that adds an owner either lands before (and is removed here) or after (and keeps the row).
 */
export async function releaseOwners(
  db: CacheDB,
  docIds: ReadonlyArray<string>,
): Promise<{ updated: number; deleted: number }> {
  if (!docIds.length) return { updated: 0, deleted: 0 };
  const gone = new Set(docIds);
  return db.transaction("rw", db.results, async () => {
    const keys = [
      ...new Set(
        await db.results
          .where("owners")
          .anyOf([...gone])
          .primaryKeys(),
      ),
    ];
    if (!keys.length) return { updated: 0, deleted: 0 };
    const rows = await db.results.bulkGet(keys);
    const puts: CacheRow[] = [];
    const dels: string[] = [];
    for (const r of rows) {
      if (!r) continue;
      const owners = (r.owners ?? []).filter((o) => !gone.has(o));
      if (owners.length) puts.push({ ...r, owners });
      else dels.push(r.key);
    }
    if (puts.length) await db.results.bulkPut(puts);
    if (dels.length) await db.results.bulkDelete(dels);
    return { updated: puts.length, deleted: dels.length };
  });
}

/** Number of rows without a known owner. */
export function legacyCount(db: CacheDB): Promise<number> {
  return db.results.where("legacy").equals(1).count();
}

/** Deletes the rows among `keys` that have no known owner (rows owned by documents are left to releaseOwners). */
export async function deleteLegacyKeys(db: CacheDB, keys: ReadonlyArray<string>): Promise<number> {
  if (!keys.length) return 0;
  return db.transaction("rw", db.results, async () => {
    const rows = await db.results.bulkGet([...new Set(keys)]);
    const dels = rows.filter((r): r is CacheRow => !!r && !r.owners?.length).map((r) => r.key);
    if (dels.length) await db.results.bulkDelete(dels);
    return dels.length;
  });
}

/** Rows among `keys` without owners get `owner` as their only owner (and lose the legacy flag). // added for cleanup */
export async function adoptLegacyKeys(db: CacheDB, keys: ReadonlyArray<string>, owner: string): Promise<number> {
  if (!keys.length) return 0;
  return db.transaction("rw", db.results, async () => {
    const rows = await db.results.bulkGet([...new Set(keys)]);
    const puts: CacheRow[] = [];
    for (const r of rows) {
      if (!r || r.owners?.length) continue;
      const { legacy: _legacy, ...rest } = r;
      puts.push({ ...rest, owners: [owner] });
    }
    if (puts.length) await db.results.bulkPut(puts);
    return puts.length;
  });
}

/** Distinct document ids that own at least one row. */
export async function ownerIds(db: CacheDB): Promise<string[]> {
  return (await db.results.orderBy("owners").uniqueKeys()).map(String);
}

// ------------------------------------------------------------------------------------------- worker-side cache

export class InferenceCache {
  private db: CacheDB | null;
  private readonly maxEntries: number;
  private writesSinceEvict = 0;
  /** Writes started but not finished (detect() waits for them before it resolves). */
  private readonly pending = new Set<Promise<unknown>>();

  /** `disabled` (added for incognito): never open the database at all (no reads, writes, stats or clears). */
  constructor(name = CACHE_DB_NAME, maxEntries = 50_000, disabled = false) {
    this.maxEntries = maxEntries;
    try {
      this.db = disabled || typeof indexedDB === "undefined" ? null : new CacheDB(name);
    } catch {
      this.db = null;
    }
  }

  get enabled(): boolean {
    return this.db !== null;
  }

  /** Cache key of a segment text for one model output version + variant. */
  key(modelVersion: string, variant: string, text: string): Promise<string> {
    return cacheKey(modelVersion, variant, text);
  }

  /**
   * Cached model spans per key (undefined = miss). Marks hits as recently used and, with `owner` (a document id),
   * records that document as an owner of each hit row.
   */
  async getMany(
    keys: ReadonlyArray<string>,
    texts: ReadonlyArray<string>,
    owner?: string,
  ): Promise<Array<Span[] | undefined>> {
    const db = this.db;
    if (!db || !keys.length) return keys.map(() => undefined);
    try {
      const rows = await db.results.bulkGet([...keys]);
      const hits: string[] = [];
      const out = rows.map((r, i) => {
        if (!r) return undefined;
        const spans = decodeSpans(texts[i], r.spans);
        if (spans) hits.push(r.key);
        return spans ?? undefined;
      });
      if (hits.length) {
        const usedAt = Date.now();
        this.track(
          db.results
            .where("key")
            .anyOf(hits)
            .modify((r) => {
              r.usedAt = usedAt;
              if (!owner) return;
              if (!r.owners?.includes(owner)) r.owners = [...(r.owners ?? []), owner];
              delete r.legacy;
            }),
        );
      }
      return out;
    } catch {
      this.disable();
      return keys.map(() => undefined);
    }
  }

  /** Stores model spans; `owner` (a document id) is added to the row's owners (merged with an existing row's). */
  putMany(entries: ReadonlyArray<{ key: string; spans: ReadonlyArray<Span> }>, owner?: string): Promise<void> {
    const db = this.db;
    if (!db || !entries.length) return Promise.resolve();
    const t = Date.now();
    return this.track(
      (async () => {
        try {
          await db.transaction("rw", db.results, async () => {
            const prev = await db.results.bulkGet(entries.map((e) => e.key));
            await db.results.bulkPut(
              entries.map((e, i): CacheRow => {
                const owners = new Set(prev[i]?.owners ?? []);
                if (owner) owners.add(owner);
                const row: CacheRow = {
                  key: e.key,
                  spans: encodeSpans(e.spans),
                  createdAt: prev[i]?.createdAt ?? t,
                  usedAt: t,
                };
                if (owners.size) row.owners = [...owners];
                else row.legacy = 1;
                return row;
              }),
            );
          });
          this.writesSinceEvict += entries.length;
          if (this.writesSinceEvict >= 256) await this.evict();
        } catch {
          this.disable();
        }
      })(),
    );
  }

  /** Resolves when every write started so far has finished (or failed). */
  async flush(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  /** Deletes least recently used rows down to 90% of maxEntries when over the cap. */
  async evict(): Promise<void> {
    const db = this.db;
    if (!db) return;
    this.writesSinceEvict = 0;
    try {
      const n = await db.results.count();
      if (n <= this.maxEntries) return;
      const drop = n - Math.floor(this.maxEntries * 0.9);
      const keys = await db.results.orderBy("usedAt").limit(drop).primaryKeys();
      await db.results.bulkDelete(keys);
    } catch {
      /* best-effort */
    }
  }

  async stats(): Promise<{ entries: number; approxBytes: number }> {
    const db = this.db;
    if (!db) return { entries: 0, approxBytes: 0 };
    try {
      return await statsOf(db);
    } catch {
      return { entries: 0, approxBytes: 0 };
    }
  }

  async clear(): Promise<void> {
    const db = this.db;
    if (!db) return;
    try {
      await db.results.clear();
    } catch {
      /* best-effort */
    }
  }

  close(): void {
    this.db?.close();
  }

  private track<T>(p: Promise<T>): Promise<T> {
    const q = p.catch(() => undefined);
    this.pending.add(q);
    void q.finally(() => this.pending.delete(q));
    return p;
  }

  private disable(): void {
    try {
      this.db?.close();
    } catch {
      /* ignore */
    }
    this.db = null;
  }
}
