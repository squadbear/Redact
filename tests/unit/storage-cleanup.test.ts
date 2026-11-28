// Storage breakdown + cleanup on delete (added for storage breakdown / cleanup):
//   detection-cache ownership (owners on put and on hit, shared rows, legacy rows by recomputed keys, v1 → v2 upgrade),
//   deleteProject / removeDocument releasing cache rows (and never failing because of the cache), the orphan sweep,
//   model-file classification, the breakdown's known parts (model files, the browser's IndexedDB figure, cache rows),
//   model-file removal and incognito no-ops. Logs nothing but counts.
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearDb, fx, holdDetection, makeFile, resetFakes } from "./services-fakes";

vi.mock("@/services/documents", async () => (await import("./services-fakes")).documentsModule);
vi.mock("@/services/inference", async () => (await import("./services-fakes")).inferenceModule);
vi.mock("@/services/entities", async () => (await import("./services-fakes")).entitiesModule);

import { MODEL_OUTPUT_VERSION } from "@/core/detect/pipeline";
import type { Span } from "@/core/types";
import { db } from "@/services/db";
import {
  __setDetectionCacheForTests,
  CACHE_VARIANTS,
  detectionCacheStats,
  detectionSegments,
  documentCacheKeys,
  releaseDetectionCache,
  sweepDetectionCache,
} from "@/services/detection-cache";
import {
  __resetPipelineForTests,
  addFiles,
  cancelDocument,
  removeDocument,
  reprocessDocument,
  whenIdle,
} from "@/services/pipeline";
import { createProject, deleteProject } from "@/services/project";
import {
  documentsBytes,
  modelFilesBreakdown,
  releasedBytes,
  removeModelFiles,
  storageBreakdown,
} from "@/services/storage";
import { type DeletedData, onDataDeleted } from "@/services/storage-events";
import { __setIncognitoForTests } from "@/services/workspace";
import { CacheDB, cacheKey, encodeSpans, InferenceCache, legacyCount, releaseOwners } from "@/workers/inference-cache";
import { MODEL_FILES_LOCK, modelFileKind } from "@/workers/inference-plan";

const TEXT = "Jan Kowalski, PESEL 44051401359, mieszka w Warszawie.";
const SPANS: Span[] = [{ start: 0, end: 12, label: "PERSON_NAME", text: "Jan Kowalski", score: 0.9 }];
const row = (key: string, owners?: string[]) => ({
  key,
  spans: encodeSpans([]),
  createdAt: 1,
  usedAt: 1,
  ...(owners ? { owners } : { legacy: 1 as const }),
});
const uniq = () => `cache-${Math.random().toString(36).slice(2)}`;

let cacheName = "";
let cache: CacheDB;

beforeEach(async () => {
  __setIncognitoForTests(undefined);
  await whenIdle();
  __resetPipelineForTests();
  resetFakes();
  await clearDb();
  cacheName = uniq();
  __setDetectionCacheForTests({ name: cacheName });
  cache = new CacheDB(cacheName);
  await cache.open();
});

afterEach(() => {
  cache.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ------------------------------------------------------------------------------------------------ cache ownership

describe("detection cache ownership", () => {
  it("adds the owner on put and on a hit; rows without an owner are legacy", async () => {
    const c = new InferenceCache(cacheName);
    const k = await c.key(MODEL_OUTPUT_VERSION, "fp16", TEXT);
    await c.putMany([{ key: k, spans: SPANS }], "docA");
    await c.flush();
    expect((await cache.results.get(k))?.owners).toEqual(["docA"]);
    expect((await cache.results.get(k))?.legacy).toBeUndefined();

    expect(await c.getMany([k], [TEXT], "docB")).toEqual([SPANS]);
    await c.flush();
    expect((await cache.results.get(k))?.owners).toEqual(["docA", "docB"]);
    await c.getMany([k], [TEXT], "docB"); // a second hit does not duplicate the owner
    await c.flush();
    expect((await cache.results.get(k))?.owners).toEqual(["docA", "docB"]);

    await c.putMany([{ key: "k2", spans: [] }]);
    await c.flush();
    expect(await cache.results.get("k2")).toMatchObject({ legacy: 1 });
    expect((await cache.results.get("k2"))?.owners).toBeUndefined();
    await c.getMany(["k2"], [""], "docC"); // a hit with an owner adopts a legacy row
    await c.flush();
    const adopted = await cache.results.get("k2");
    expect(adopted?.owners).toEqual(["docC"]);
    expect(adopted?.legacy).toBeUndefined();

    // a put for an existing row keeps its owners and adds the new one
    await c.putMany([{ key: k, spans: SPANS }], "docD");
    await c.flush();
    expect((await cache.results.get(k))?.owners).toEqual(["docA", "docB", "docD"]);
    c.close();
  });

  it("a shared row survives releasing one owner and goes with the last one", async () => {
    await cache.results.bulkPut([row("shared", ["a", "b"]), row("onlyA", ["a"]), row("onlyB", ["b"])]);
    expect(await releaseOwners(cache, ["a"])).toEqual({ updated: 1, deleted: 1 });
    expect((await cache.results.get("shared"))?.owners).toEqual(["b"]);
    expect(await cache.results.get("onlyA")).toBeUndefined();
    await releaseOwners(cache, ["b"]);
    expect(await cache.results.count()).toBe(0);
  });

  it("upgrades a v1 cache: existing rows stay usable and are flagged legacy", async () => {
    const name = uniq();
    const v1 = new Dexie(name);
    v1.version(1).stores({ results: "key, usedAt" });
    await v1.open();
    const k = await cacheKey(MODEL_OUTPUT_VERSION, "q8", TEXT);
    await v1.table("results").bulkPut([
      { key: k, spans: encodeSpans(SPANS), createdAt: 1, usedAt: 1 },
      { key: "x", spans: encodeSpans([]), createdAt: 1, usedAt: 2 },
    ]);
    v1.close();

    const c = new InferenceCache(name);
    expect(await c.getMany([k], [TEXT])).toEqual([SPANS]);
    await c.flush();
    const up = new CacheDB(name);
    expect(up.verno).toBe(2);
    expect(await legacyCount(up)).toBe(2);
    expect((await up.results.get(k))?.spans).toBeInstanceOf(Float64Array);
    up.close();
    c.close();
  });

  it("detect units match the pipeline's (empty and whitespace-only segments skipped)", () => {
    const text = "Jan\f   \fAnna";
    const segs = [
      { index: 0, start: 0, end: 3 },
      { index: 1, start: 4, end: 7 },
      { index: 2, start: 8, end: 12 },
      { index: 3, start: 12, end: 12 },
    ];
    expect(detectionSegments(text, segs).map((s) => s.text)).toEqual(["Jan", "Anna"]);
  });
});

// ------------------------------------------------------------------------------------------------ delete cleanup

const DOC_A1 = "Jan Kowalski\fWspólna strona sądu.";
const DOC_A2 = "Anna Nowak\fKrakowie";
const DOC_B1 = "Inna sprawa\fWspólna strona sądu.";

async function seedCollections() {
  const a = await createProject("A");
  const b = await createProject("B");
  const {
    accepted: [a1, a2],
  } = await addFiles(a.id, [makeFile("a1.pdf", DOC_A1), makeFile("a2.pdf", DOC_A2)]);
  const {
    accepted: [b1],
  } = await addFiles(b.id, [makeFile("b1.pdf", DOC_B1)]);
  await whenIdle();
  return { a, b, a1, a2, b1 };
}

describe("cleanup on delete", () => {
  it("removeDocument and deleteProject release cache rows; rows another document uses stay", async () => {
    const { a, b, a1, a2, b1 } = await seedCollections();
    const shared = await cacheKey(MODEL_OUTPUT_VERSION, "fp16", "Wspólna strona sądu.");
    const a1Legacy = await Promise.all(CACHE_VARIANTS.map((v) => cacheKey(MODEL_OUTPUT_VERSION, v, "Jan Kowalski")));
    await cache.results.bulkPut([
      row("a1-only", [a1]),
      row(shared, [a1, b1]),
      row("b1-only", [b1]),
      row("a2-only", [a2]),
      ...a1Legacy.map((k) => row(k)),
      row("unrelated-legacy"),
    ]);
    const events: DeletedData[] = [];
    const off = onDataDeleted((e) => events.push(e));

    await removeDocument(a2);
    expect(await cache.results.get("a2-only")).toBeUndefined();
    expect(fx.forgotDocs).toEqual([a2]);

    await deleteProject(a.id);
    off();
    expect(await cache.results.get("a1-only")).toBeUndefined();
    expect((await cache.results.get(shared))?.owners).toEqual([b1]);
    for (const k of a1Legacy) expect(await cache.results.get(k)).toBeUndefined(); // every variant
    expect(await cache.results.get("b1-only")).toBeDefined();
    expect(await cache.results.get("unrelated-legacy")).toBeDefined();
    expect(await cache.results.where("owners").anyOf([a1, a2]).count()).toBe(0);
    // the app database has nothing of A; B is intact
    expect(await db.documents.where("projectId").equals(a.id).count()).toBe(0);
    expect(await db.contents.bulkGet([a1, a2])).toEqual([undefined, undefined]);
    expect(await db.documents.where("projectId").equals(b.id).count()).toBe(1);
    expect(events).toEqual([
      { docIds: [a2], fromProject: a.id },
      { projectId: a.id, docIds: [a1] },
    ]);
  });

  it("recomputes legacy keys from the stored segment texts, only while the contents exist", async () => {
    const { a1 } = await seedCollections();
    const content = (await db.contents.get(a1))!;
    const keys = await documentCacheKeys(content);
    expect(keys).toHaveLength(2 * CACHE_VARIANTS.length);
    await cache.results.bulkPut(keys.map((k) => row(k)));
    await releaseDetectionCache([a1]);
    expect(await cache.results.count()).toBe(0);
  });

  it("a broken cache never blocks deleting; the sweep releases the orphans later", async () => {
    const { a, a1, a2 } = await seedCollections();
    await cache.results.bulkPut([row("a1", [a1]), row("a2", [a2])]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    __setDetectionCacheForTests({ name: cacheName, broken: true });
    await removeDocument(a2);
    await deleteProject(a.id);
    expect(await db.projects.get(a.id)).toBeUndefined();
    expect(await cache.results.count()).toBe(2);
    // only a count is logged, never text
    for (const call of warn.mock.calls)
      expect(String(call[0])).toMatch(/^pseudoano: could not release detection cache rows of \d+ document\(s\): \w+$/);
    __setDetectionCacheForTests({ name: cacheName });
    expect(await sweepDetectionCache()).toBe(2);
    expect(await cache.results.count()).toBe(0);
  });

  it("the sweep keeps rows of documents that exist", async () => {
    const { a1, b1 } = await seedCollections();
    await cache.results.bulkPut([row("live", [a1, "gone"]), row("b", [b1])]);
    expect(await sweepDetectionCache()).toBe(1);
    expect((await cache.results.get("live"))?.owners).toEqual([a1]);
    expect(await cache.results.count()).toBe(2);
  });

  it("ownerless rows without the legacy flag (written by a tab still on pre-v2 code) go with the document", async () => {
    const { a1 } = await seedCollections();
    const keys = await documentCacheKeys((await db.contents.get(a1))!);
    await cache.results.bulkPut(keys.map((key) => ({ key, spans: encodeSpans([]), createdAt: 1, usedAt: 1 })));
    expect(await legacyCount(cache)).toBe(0);
    await removeDocument(a1);
    expect(await cache.results.bulkGet(keys)).toEqual(keys.map(() => undefined));
  });

  it("re-processing adopts the document's ownerless rows, so deleting it before it is extracted again still finds them", async () => {
    for (const how of ["queued", "cancelled"] as const) {
      const { a, a1, b } = await seedCollections();
      const keys = await documentCacheKeys((await db.contents.get(a1))!);
      await cache.results.bulkPut(keys.map((k) => row(k)));
      const hold = holdDetection();
      await addFiles(b.id, [makeFile(`busy-${how}.pdf`, "Zajęty dokument.")]); // holds the queue in detection
      await hold.started;
      await reprocessDocument(a1); // its text is gone now; it waits in the queue
      expect(await db.contents.get(a1)).toBeUndefined();
      expect((await cache.results.get(keys[0]))?.owners).toEqual([a1]);
      if (how === "cancelled") await cancelDocument(a1);
      await deleteProject(a.id);
      hold.release();
      await whenIdle();
      expect(await cache.results.bulkGet(keys)).toEqual(keys.map(() => undefined));
      await clearDb();
      await cache.results.clear();
    }
  });

  it("does not create the cache database when it does not exist", async () => {
    const fresh = uniq();
    __setDetectionCacheForTests({ name: fresh });
    await releaseDetectionCache(["x"]);
    expect(await sweepDetectionCache()).toBe(0);
    expect(await detectionCacheStats()).toEqual({ entries: 0 });
    const names = (await indexedDB.databases()).map((d) => d.name);
    expect(names).not.toContain(fresh);
    expect(names).toContain(cacheName);
  });
});

// ------------------------------------------------------------------------------------------------ breakdown

describe("storage breakdown", () => {
  it("classifies cached model files by name", () => {
    expect(modelFileKind("http://localhost/models/x/onnx/model_ext_fp16.onnx_data")).toBe("fp16");
    expect(modelFileKind("/models/x/onnx/model_ext_fp16.onnx")).toBe("fp16");
    expect(modelFileKind("/models/x/onnx/model_fp16.onnx")).toBe("fp16");
    expect(modelFileKind("/models/x/onnx/model_ext_quantized.onnx_data")).toBe("q8");
    expect(modelFileKind("/models/x/onnx/model_quantized.onnx")).toBe("q8");
    expect(modelFileKind("/models/x/onnx/model_q4f16.onnx")).toBe("q4f16");
    // the full-precision model is not a variant of the app: a copy cached by an earlier version is "other"
    expect(modelFileKind("/models/x/onnx/model.onnx")).toBe("other");
    expect(modelFileKind("/models/x/tokenizer.json?download=1")).toBe("tokenizer");
    expect(modelFileKind("/models/x/config.json")).toBe("tokenizer");
    expect(modelFileKind("/models/x/tokenizer_config.json")).toBe("tokenizer");
    expect(modelFileKind("/models/x/sentencepiece.bpe.model")).toBe("tokenizer");
    expect(modelFileKind("/ort/ort-wasm-simd-threaded.jsep.wasm")).toBe("other");
  });

  it("sizes model files from Cache Storage headers (body only as a fallback) and marks the variant in use", async () => {
    const files: Record<string, Response> = {
      "http://x/models/m/onnx/model_ext_fp16.onnx_data": new Response(null, {
        headers: { "content-length": "586700000" },
      }),
      "http://x/models/m/onnx/model_ext_fp16.onnx": new Response(null, { headers: { "content-length": "700000" } }),
      "http://x/models/m/onnx/model_ext_quantized.onnx_data": new Response(null, {
        headers: { "content-length": "294000000" },
      }),
      "http://x/models/m/tokenizer.json": new Response(null, { headers: { "content-length": "32800000" } }),
      "http://x/models/m/config.json": new Response('{"a":1}'), // no header: read the body
    };
    const opened: string[] = [];
    vi.stubGlobal("caches", {
      keys: () => Promise.resolve(["transformers-cache", "some-other-cache"]),
      open: (n: string) => {
        opened.push(n);
        return Promise.resolve({
          keys: () => Promise.resolve(Object.keys(files).map((url) => ({ url }))),
          match: (r: { url: string }) => Promise.resolve(files[r.url]),
        });
      },
    });
    const m = await modelFilesBreakdown();
    expect(opened).toEqual(["transformers-cache"]);
    expect(m.groups.map((g) => [g.kind, g.bytes, g.current])).toEqual([
      ["fp16", 587_400_000, true],
      ["q8", 294_000_000, false],
      ["tokenizer", 32_800_007, false],
    ]);
    expect(m.bytes).toBe(587_400_000 + 294_000_000 + 32_800_007);
  });

  it("documents and results: the browser's IndexedDB figure when it reports one, else the total minus model files", () => {
    expect(documentsBytes(1_000, { indexedDB: 300, caches: 600 }, 600)).toEqual({ bytes: 300, reported: true });
    // Chrome lists only storage types that hold data
    expect(documentsBytes(600, { caches: 600 }, 600)).toEqual({ bytes: 0, reported: true });
    expect(documentsBytes(1_000, undefined, 600)).toEqual({ bytes: 400, reported: false });
    // never negative, even when the browser reports less than the model files alone
    expect(documentsBytes(10, undefined, 600)).toEqual({ bytes: 0, reported: false });
  });

  it("removed model files the browser still counts: Chrome's cache figure when no cache exists, from 1 MB", () => {
    const MB = 1024 * 1024;
    // another tab still holds the deleted cache: 620 MB counted, no cache left
    expect(releasedBytes({ caches: 620 * MB, indexedDB: 4 * MB }, 0)).toBe(620 * MB);
    // a cache exists (e.g. a download in progress): its bytes are not "removed"
    expect(releasedBytes({ caches: 620 * MB }, 1)).toBeUndefined();
    // bookkeeping only, or a browser without usageDetails
    expect(releasedBytes({ caches: 4_096 }, 0)).toBeUndefined();
    expect(releasedBytes({ indexedDB: 4 * MB }, 0)).toBeUndefined();
    expect(releasedBytes(undefined, 0)).toBeUndefined();
  });

  it("reports only known parts: usage, model files, the documents figure and the number of cache rows", async () => {
    await seedCollections();
    await cache.results.bulkPut([row("r1", ["x"]), row("r2", ["y"]), row("r3")]);
    vi.stubGlobal("caches", {
      keys: () => Promise.resolve(["transformers-cache"]),
      open: () =>
        Promise.resolve({
          keys: () => Promise.resolve([{ url: "http://x/models/m/tokenizer.json" }]),
          match: () => Promise.resolve(new Response(null, { headers: { "content-length": "1000" } })),
        }),
    });
    vi.stubGlobal("navigator", {
      storage: {
        estimate: () =>
          Promise.resolve({ usage: 5_000, quota: 1e9, usageDetails: { indexedDB: 3_500, caches: 1_000 } }),
        persisted: () => Promise.resolve(true),
      },
    });
    expect(await storageBreakdown()).toEqual({
      usage: 5_000,
      quota: 1e9,
      persisted: true,
      model: { bytes: 1_000, groups: [expect.objectContaining({ kind: "tokenizer", bytes: 1_000 })] },
      documents: { bytes: 3_500, reported: true },
      detectionCache: { entries: 3 },
    });
    // no per-collection sizes: nothing is read from the documents' tables
    const reads = [db.documents, db.files, db.contents, db.pages, db.mentions, db.entities, db.resolvers].map((t) =>
      vi.spyOn(t, "toCollection"),
    );
    const where = [db.documents, db.mentions, db.entities].map((t) => vi.spyOn(t, "where"));
    vi.stubGlobal("navigator", {
      storage: {
        estimate: () => Promise.resolve({ usage: 5_000, quota: 1e9 }),
        persisted: () => Promise.resolve(false),
      },
    });
    const b = await storageBreakdown();
    expect(b.documents).toEqual({ bytes: 4_000, reported: false });
    expect(b.persisted).toBe(false);
    for (const spy of [...reads, ...where]) expect(spy).not.toHaveBeenCalled();
  });

  it("an older document row with a stored size from an earlier build is read and processed as usual", async () => {
    const p = await createProject("Old");
    const {
      accepted: [d],
    } = await addFiles(p.id, [makeFile("old.pdf", "Jan Kowalski")]);
    await whenIdle();
    await db.documents.update(d, { storedBytes: { v: 1, original: 1, text: 2, geometry: 3 } } as never);
    await reprocessDocument(d);
    await whenIdle();
    expect((await db.documents.get(d))?.status).toBe("ready");
  });

  it("refuses to remove the model files while another tab loads the model (shared Web Lock)", async () => {
    const deleted: string[] = [];
    vi.stubGlobal("caches", {
      keys: () => Promise.resolve(["transformers-cache"]),
      delete: (n: string) => {
        deleted.push(n);
        return Promise.resolve(true);
      },
    });
    let done!: () => void;
    const loading = new Promise<void>((r) => {
      done = r;
    });
    let held!: () => void;
    const holding = new Promise<void>((r) => {
      held = r;
    });
    const other = navigator.locks.request(MODEL_FILES_LOCK, { mode: "shared" }, () => {
      held();
      return loading;
    });
    await holding;
    await expect(removeModelFiles()).rejects.toThrow(/another tab/);
    expect(deleted).toEqual([]);
    done();
    await other;
    await removeModelFiles();
    expect(deleted).toEqual(["transformers-cache"]);
  });

  it("removes model files only when idle: unloads, stops the worker, deletes the model cache", async () => {
    const deleted: string[] = [];
    vi.stubGlobal("caches", {
      keys: () => Promise.resolve(["transformers-cache", "x"]),
      delete: (n: string) => {
        deleted.push(n);
        return Promise.resolve(true);
      },
    });
    fx.modelState = { status: "loading" };
    await expect(removeModelFiles()).rejects.toThrow(/loaded/);
    fx.modelState = { status: "ready" };
    const p = await createProject("Busy");
    const hold = holdDetection();
    await addFiles(p.id, [makeFile("busy.pdf", "Jan Kowalski")]);
    await hold.started;
    await expect(removeModelFiles()).rejects.toThrow(/processing/);
    hold.release();
    await whenIdle();
    expect(deleted).toEqual([]);
    await removeModelFiles();
    expect(fx.unloads).toBe(1);
    expect(fx.terminatedInference).toBe(1);
    expect(deleted).toEqual(["transformers-cache"]);
  });
});

// ------------------------------------------------------------------------------------------------ incognito

describe("incognito", () => {
  it("never reads, releases, sweeps or removes persistent storage", async () => {
    const { a1 } = await seedCollections();
    await cache.results.bulkPut([row("a1", [a1]), row("gone", ["not-a-document"])]);
    const deleted: string[] = [];
    vi.stubGlobal("caches", {
      keys: () => Promise.resolve(["transformers-cache"]),
      open: () => Promise.resolve({ keys: () => Promise.resolve([]), match: () => Promise.resolve(undefined) }),
      delete: (n: string) => {
        deleted.push(n);
        return Promise.resolve(true);
      },
    });
    __setIncognitoForTests(true);
    await releaseDetectionCache([a1]);
    expect(await sweepDetectionCache()).toBe(0);
    expect(await detectionCacheStats()).toBeNull();
    const b = await storageBreakdown();
    expect(b.detectionCache).toBeNull();
    await expect(removeModelFiles()).rejects.toThrow(/incognito/);
    expect(deleted).toEqual([]);
    expect(await cache.results.count()).toBe(2);
    __setIncognitoForTests(false);
  });
});
