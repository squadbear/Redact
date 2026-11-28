// Incognito sessions (services side) and the indexed-by-default migration:
//   workspace flag, in-memory PseudoanoDB (blobs, compound indexes, liveQuery, nothing in the real IndexedDB, no
//   cross-tab change feed), DB v3 migration of untouched default output settings, the incognito project bootstrap,
//   the pipeline's cache bypass, storage guards and single-file exports (bundle "auto").
import "fake-indexeddb/auto";
import Dexie, { liveQuery } from "dexie";
import { unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearDb, fx, inferenceApi, makeFile, resetFakes } from "./services-fakes";

vi.mock("@/services/documents", async () => (await import("./services-fakes")).documentsModule);
vi.mock("@/services/inference", async () => (await import("./services-fakes")).inferenceModule);
vi.mock("@/services/entities", async () => (await import("./services-fakes")).entitiesModule);

import { DEFAULT_SETTINGS, makeSettings, type PseudoSettings } from "@/core/pseudo/policy";
import type { DocumentRecord, ExportOptions, PageRecord, ProjectRecord } from "@/services/contracts";
import {
  __unmuteBroadcastChannelsForTests,
  createMemoryDB,
  DB_NAME,
  db,
  deepEqual,
  INCOGNITO_DB_NAME,
  isLegacyDefaultOutput,
  LEGACY_DEFAULT_OUTPUT_V2,
  PseudoanoDB,
  type PseudoSettingsV2,
} from "@/services/db";
import { exportDocuments, fileSuffixOf, isSingleFileExport } from "@/services/export";
import {
  __resetPipelineForTests,
  addFiles,
  reprocessDocument,
  setRedactFullPages,
  whenIdle,
} from "@/services/pipeline";
import {
  createProject,
  defaultProjectSettings,
  ensureIncognitoProject,
  INCOGNITO_PROJECT_NAME,
  incognitoProjectSettings,
  updateProjectSettings,
} from "@/services/project";
import { clearInferenceCache, requestPersistence } from "@/services/storage";
import { __setIncognitoForTests, detectIncognito, isIncognito } from "@/services/workspace";
import { CacheDB } from "@/workers/inference-cache";

const realDbNames = async (): Promise<string[]> => (await indexedDB.databases()).map((d) => d.name ?? "");
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  __setIncognitoForTests(undefined);
  await whenIdle();
  __resetPipelineForTests();
  resetFakes();
  await clearDb();
});

afterEach(() => {
  __setIncognitoForTests(undefined);
  vi.restoreAllMocks();
});

// ------------------------------------------------------------------------------------------------ workspace

describe("workspace flag", () => {
  it("is false outside a browser page and can be overridden by tests", () => {
    expect(isIncognito()).toBe(false);
    __setIncognitoForTests(true);
    expect(isIncognito()).toBe(true);
    __setIncognitoForTests(undefined);
    expect(isIncognito()).toBe(false);
  });

  it("recognises ?incognito in any letter case and #incognito; near misses never count", () => {
    const d = (search: string, hash = "") => detectIncognito({ search, hash });
    for (const search of [
      "?incognito",
      "?incognito=0",
      "?incognito=false",
      "?x=1&incognito",
      "?Incognito",
      "?INCOGNITO=1",
    ]) {
      expect(d(search), search).toBe(true);
    }
    expect(d("", "#incognito")).toBe(true);
    expect(d("", "#Incognito")).toBe(true);
    expect(d("?x=1", "#incognito")).toBe(true);
    for (const [search, hash] of [
      ["", ""],
      ["?incognitoX", ""],
      ["?x=incognito", ""],
      ["", "#incognito-x"],
      ["", "#x"],
    ]) {
      expect(d(search, hash), `${search}${hash}`).toBe(false);
    }
  });
});

// ------------------------------------------------------------------------------------------------ memory db

function doc(id: string, projectId: string, addedAt: number): DocumentRecord {
  return { id, projectId, name: `${id}.pdf`, format: "pdf", size: 10, sha256: `sha-${id}`, addedAt, status: "ready" };
}

function page(docId: string, index: number): PageRecord {
  return {
    docId,
    index,
    start: index * 10,
    end: index * 10 + 9,
    box: [0, 0, 595, 842],
    rotate: 0,
    needsOcr: false,
    imageCoverage: 0,
    geom: { charLine: new Int32Array(9), charU: new Float32Array(18), lines: new Float32Array(6) },
  };
}

describe("in-memory database (incognito)", () => {
  it("runs the full schema in memory: blobs, typed arrays, compound indexes", async () => {
    const mem = await createMemoryDB("pseudoano-incognito-test-a");
    const p = { ...(await createProject("tmp")), id: "p1" };
    await mem.projects.add(p);
    await mem.documents.bulkAdd([doc("d2", "p1", 2), doc("d1", "p1", 1), doc("x", "p2", 0)]);
    await mem.files.add({ docId: "d1", blob: new Blob(["%PDF-1.7 secret bytes"], { type: "application/pdf" }) });
    await mem.pages.bulkAdd([page("d1", 0), page("d1", 1), page("d1", 2), page("d2", 0)]);

    const ordered = await mem.documents
      .where("[projectId+addedAt]")
      .between(["p1", Dexie.minKey], ["p1", Dexie.maxKey])
      .toArray();
    expect(ordered.map((d) => d.id)).toEqual(["d1", "d2"]);
    expect(await mem.documents.where("[projectId+sha256]").equals(["p1", "sha-d2"]).count()).toBe(1);
    const pages = await mem.pages.where("[docId+index]").between(["d1", 1], ["d1", 2], true, true).toArray();
    expect(pages.map((x) => x.index)).toEqual([1, 2]);
    expect(pages[0].geom.charU).toBeInstanceOf(Float32Array);
    const file = await mem.files.get("d1");
    expect(await file!.blob.text()).toBe("%PDF-1.7 secret bytes");
    expect(file!.blob.type).toBe("application/pdf");
    // Nothing of it is in the (here: fake, in a browser: real) global IndexedDB.
    expect(await realDbNames()).not.toContain("pseudoano-incognito-test-a");
    mem.close();
  });

  it("keeps liveQuery reactive", async () => {
    const mem = await createMemoryDB("pseudoano-incognito-test-b");
    const seen: number[] = [];
    const sub = liveQuery(() => mem.documents.where("projectId").equals("p1").count()).subscribe((n) => seen.push(n));
    // Waits for each result instead of a fixed delay: under heavy load the first one can take longer than 20 ms.
    const until = (ok: () => boolean, message: string) => vi.waitUntil(ok, { timeout: 2000, interval: 5, message });
    try {
      await until(() => seen.length > 0, "the first liveQuery result");
      await mem.documents.add(doc("d1", "p1", 1));
      await until(() => seen.at(-1) === 1, "liveQuery to see the first document");
      await mem.documents.update("d1", { status: "error" });
      await mem.documents.add(doc("d2", "p1", 2));
      await until(() => seen.at(-1) === 2, "liveQuery to see the second document");
    } finally {
      sub.unsubscribe();
      mem.close();
    }
    expect(seen[0]).toBe(0);
    expect(seen.at(-1)).toBe(2);
  });

  it("keeps Dexie's real cross-tab change feed (whatever its channel is called) and every other post in the tab", async () => {
    __unmuteBroadcastChannelsForTests();
    const proto = BroadcastChannel.prototype;
    const original = proto.postMessage;
    const posts: Array<{ channel: string; keys: string[] }> = [];
    proto.postMessage = function spy(this: BroadcastChannel, message: unknown) {
      posts.push({ channel: this.name, keys: message && typeof message === "object" ? Object.keys(message) : [] });
      original.call(this, message);
    };
    const open: BroadcastChannel[] = [];
    try {
      // Control: a persistent database announces its writes to the other tabs over a BroadcastChannel.
      const normal = new PseudoanoDB("pseudoano-bc-control");
      await normal.projects.add({ ...(await createProject("x")), id: "control" });
      await tick(50);
      const feed = posts.filter((p) => p.keys.some((k) => k.includes("pseudoano-bc-control")));
      expect(feed.length, "Dexie posts its change feed (if not, re-check how it reaches other tabs)").toBeGreaterThan(
        0,
      );
      const channels = [...new Set(feed.map((p) => p.channel))];
      normal.close();

      // Incognito: writes to the memory database reach no listener on those channels, and nothing else is posted.
      const received: unknown[] = [];
      for (const name of [...channels, "other"]) {
        const c = new BroadcastChannel(name);
        c.onmessage = (e: MessageEvent) => received.push(e.data);
        open.push(c);
      }
      posts.length = 0;
      const mem = await createMemoryDB("pseudoano-incognito-test-c");
      await mem.projects.add({ ...(await createProject("y")), id: "secret-project" });
      await mem.documents.add(doc("secret-doc", "secret-project", 1));
      const sender = new BroadcastChannel("other");
      open.push(sender);
      sender.postMessage("hello");
      await tick(50);
      expect(posts, "nothing reached postMessage").toEqual([]);
      expect(received).toEqual([]);
      mem.close();
    } finally {
      for (const c of open) c.close();
      __unmuteBroadcastChannelsForTests();
      proto.postMessage = original;
    }
  });

  it("is the app's db singleton in an incognito page", async () => {
    vi.resetModules();
    const ws = await import("@/services/workspace");
    ws.__setIncognitoForTests(true);
    const fresh = await import("@/services/db");
    expect(fresh.db.name).toBe(INCOGNITO_DB_NAME);
    await fresh.db.projects.add({ ...(await createProject("x")), id: "only-in-memory" });
    expect(await fresh.db.projects.count()).toBe(1);
    expect(await realDbNames()).not.toContain(INCOGNITO_DB_NAME);
    ws.__setIncognitoForTests(undefined);
    fresh.db.close();
  });

  it("uses the browser database otherwise", () => {
    expect(db.name).toBe(DB_NAME);
  });
});

// ------------------------------------------------------------------------------------------------ v3 migration

const V1 = {
  projects: "id, updatedAt",
  documents: "id, projectId, [projectId+addedAt], status",
  files: "docId",
  contents: "docId",
  pages: "[docId+index], docId",
  mentions: "id, projectId, docId, entityId, [docId+start], [projectId+status]",
  entities: "id, projectId, [projectId+label]",
  resolvers: "projectId",
};

async function seedV2(name: string, projects: ProjectRecord[]): Promise<void> {
  const old = new Dexie(name);
  old.version(1).stores(V1);
  old.version(2).stores({ documents: "id, projectId, [projectId+addedAt], status, [projectId+sha256]" });
  await old.open();
  await old.table("projects").bulkAdd(projects);
  old.close();
}

function project(id: string, output: PseudoSettings): ProjectRecord {
  return {
    id,
    name: id,
    createdAt: 1,
    updatedAt: 1,
    secret: "s",
    allowList: [],
    settings: { ...defaultProjectSettings(), output },
  };
}

/** The pre-v3 default as stored by older builds (same values, different key order). */
function storedLegacyDefault(): PseudoSettingsV2 {
  const s = structuredClone(LEGACY_DEFAULT_OUTPUT_V2) as PseudoSettingsV2;
  const { mode, ...rest } = s;
  return { ...rest, mode };
}

/** The removed "Polish label names" option as older builds stored it (part of the map). */
const STORED_POLISH_NAMES = { PERSON_NAME: "OSOBA", POSTAL_ADDRESS: "ADRES", PERSON_IDENTIFIER: "PESEL" };

describe("DB v3: default output mode pseudonym -> indexed", () => {
  it("the legacy snapshot is today's default with the old mode", () => {
    expect(DEFAULT_SETTINGS.mode).toBe("indexed");
    // Plus the empty `labelNames` every build up to v2 stored (the option has since been removed).
    expect(deepEqual({ ...DEFAULT_SETTINGS, mode: "pseudonym", labelNames: {} }, LEGACY_DEFAULT_OUTPUT_V2)).toBe(true);
    expect(isLegacyDefaultOutput(storedLegacyDefault())).toBe(true);
    expect(isLegacyDefaultOutput({ ...storedLegacyDefault(), labelNames: STORED_POLISH_NAMES })).toBe(false);
    expect(isLegacyDefaultOutput({ ...storedLegacyDefault(), mode: "indexed" })).toBe(false);
    expect(isLegacyDefaultOutput({ ...storedLegacyDefault(), perLabel: {} })).toBe(false);
    expect(isLegacyDefaultOutput(undefined)).toBe(false);
  });

  it("migrates untouched collections and keeps customized ones", async () => {
    const name = "pseudoano-migration-test";
    const custom = {
      polish: { ...storedLegacyDefault(), labelNames: { ...STORED_POLISH_NAMES } },
      redact: { ...storedLegacyDefault(), mode: "redact" as const },
      dates: { ...storedLegacyDefault(), dates: { ...LEGACY_DEFAULT_OUTPUT_V2.dates, shift: true } },
      perLabel: {
        ...storedLegacyDefault(),
        perLabel: { ...LEGACY_DEFAULT_OUTPUT_V2.perLabel, HEALTH_DATA: "redact" as const },
      },
    };
    await seedV2(name, [
      project("untouched", storedLegacyDefault()),
      project("polish", custom.polish),
      project("redact", custom.redact),
      project("dates", custom.dates),
      project("perLabel", custom.perLabel),
    ]);

    const upgraded = new PseudoanoDB(name);
    await upgraded.open();
    expect(upgraded.verno).toBe(3);
    const byId = Object.fromEntries((await upgraded.projects.toArray()).map((p) => [p.id, p]));
    expect(byId.untouched.settings.output).toEqual({ ...LEGACY_DEFAULT_OUTPUT_V2, mode: "indexed" });
    expect(byId.untouched.settings.detection).toEqual(defaultProjectSettings().detection);
    expect(byId.untouched.updatedAt).toBe(1);
    expect(byId.polish.settings.output).toEqual(custom.polish); // Polish names counted as customized
    expect(byId.polish.settings.output.mode).toBe("pseudonym");
    expect(byId.redact.settings.output).toEqual(custom.redact);
    expect(byId.dates.settings.output).toEqual(custom.dates);
    expect(byId.perLabel.settings.output).toEqual(custom.perLabel);
    // The v2 index survives the version bump.
    expect(await upgraded.documents.where("[projectId+sha256]").equals(["untouched", "x"]).count()).toBe(0);
    upgraded.close();
  });

  it("keeps 'pseudonym' for collections that rely on realistic pseudonyms (locked or imported)", async () => {
    const name = "pseudoano-migration-pseudonyms-test";
    const old = new Dexie(name);
    old.version(1).stores(V1);
    old.version(2).stores({ documents: "id, projectId, [projectId+addedAt], status, [projectId+sha256]" });
    await old.open();
    await old
      .table("projects")
      .bulkAdd([
        project("locked", storedLegacyDefault()),
        project("imported", storedLegacyDefault()),
        project("plain", storedLegacyDefault()),
      ]);
    const entity = (id: string, projectId: string, locked: boolean) => ({
      id,
      projectId,
      label: "PERSON_NAME",
      canonical: "Jan Kowalski",
      variants: [],
      pseudonym: "Adam Nowak",
      index: 1,
      mentionCount: 1,
      docCount: 1,
      ...(locked ? { pseudonymLocked: true } : {}),
    });
    await old
      .table("entities")
      .bulkAdd([entity("e1", "locked", true), entity("e2", "plain", false), entity("e3", "imported", false)]);
    await old.table("resolvers").bulkAdd([
      {
        projectId: "imported",
        resolver: {},
        registry: {
          v: 1,
          state: {},
          imported: [{ label: "PERSON_NAME", pseudonym: "Adam Nowak" }],
          applied: [],
          weak: [],
        },
        updatedAt: 1,
      },
      {
        projectId: "plain",
        resolver: {},
        registry: { v: 1, state: {}, imported: [], applied: [], weak: [] },
        updatedAt: 1,
      },
    ]);
    old.close();

    const upgraded = new PseudoanoDB(name);
    await upgraded.open();
    const mode = async (id: string) => (await upgraded.projects.get(id))!.settings.output.mode;
    expect(await mode("locked")).toBe("pseudonym");
    expect(await mode("imported")).toBe("pseudonym");
    expect(await mode("plain")).toBe("indexed");
    upgraded.close();
  });

  it("new collections start on indexed", async () => {
    const p = await createProject("Nowa sprawa");
    expect(p.settings.output.mode).toBe("indexed");
    expect(p.settings.output).toEqual(makeSettings());
  });
});

// ------------------------------------------------------------------------------------------------ bootstrap

describe("incognito project", () => {
  it("creates one 'Incognito session' project with redact output, once", async () => {
    const [a, b] = await Promise.all([ensureIncognitoProject(), ensureIncognitoProject()]);
    expect(b.id).toBe(a.id);
    expect(a.name).toBe(INCOGNITO_PROJECT_NAME);
    expect(a.settings.output.mode).toBe("redact");
    expect(a.settings.output).toEqual({ ...makeSettings(), mode: "redact" });
    expect(a.settings.detection.propagate).toBe(true);
    expect(a.settings).toEqual(incognitoProjectSettings());
    expect((await ensureIncognitoProject()).id).toBe(a.id);
    expect(await db.projects.count()).toBe(1);
  });
});

// ------------------------------------------------------------------------------------------------ pipeline & storage

describe("incognito pipeline and storage", () => {
  it("asks the worker to bypass the detection cache in incognito only", async () => {
    const p = await createProject("Case");
    await addFiles(p.id, [makeFile("a.pdf", "Jan Kowalski mieszka w Krakowie.")]);
    await whenIdle();
    __setIncognitoForTests(true);
    await addFiles(p.id, [makeFile("b.pdf", "Kontakt: jan@example.com")]);
    await whenIdle();
    expect(fx.detectCalls.map((c) => c.opts.useCache)).toEqual([true, false]);
  });

  it("blacks out scanned pages by default in an incognito redact session only; the user's choice wins", async () => {
    const SCAN = "Jan Kowalski mieszka w Krakowie.\f#SCAN#\fKoniec.";
    __setIncognitoForTests(true);
    const inc = await ensureIncognitoProject();
    const {
      accepted: [a],
    } = await addFiles(inc.id, [makeFile("skan.pdf", SCAN)]);
    await whenIdle();
    expect(await db.documents.get(a)).toMatchObject({ status: "ready", needsOcrPages: [1], redactFullPages: [1] });
    // Switched off in the viewer, then reprocessed: stays off.
    await setRedactFullPages(a, []);
    await reprocessDocument(a);
    await whenIdle();
    expect(await db.documents.get(a)).toMatchObject({ status: "ready", needsOcrPages: [1], redactFullPages: [] });
    // Another output mode in the session: the user decides.
    await updateProjectSettings(inc.id, { output: { ...inc.settings.output, mode: "indexed" } });
    const {
      accepted: [b],
    } = await addFiles(inc.id, [makeFile("skan2.pdf", SCAN.replace("Koniec", "Koniec 2"))]);
    await whenIdle();
    expect((await db.documents.get(b))?.redactFullPages).toBeUndefined();
    // Collections: the user decides (viewer notice / review queue).
    __setIncognitoForTests(false);
    const p = await createProject("Case");
    await updateProjectSettings(p.id, { output: { ...p.settings.output, mode: "redact" } });
    const {
      accepted: [c],
    } = await addFiles(p.id, [makeFile("skan3.pdf", SCAN)]);
    await whenIdle();
    expect(await db.documents.get(c)).toMatchObject({ needsOcrPages: [1] });
    expect((await db.documents.get(c))?.redactFullPages).toBeUndefined();
  });

  it("never requests persistent storage or touches the cache from incognito", async () => {
    // The cache is cleared from the main thread (no inference worker needed; added for storage breakdown).
    const clear = vi.spyOn(inferenceApi, "clearCache");
    const cache = new CacheDB();
    await cache.results.put({ key: "k", spans: new Float64Array(0), createdAt: 1, usedAt: 1, owners: ["d"] });
    const persist = vi.fn(() => Promise.resolve(true));
    vi.stubGlobal("navigator", {
      storage: {
        persist,
        persisted: () => Promise.resolve(false),
        estimate: () => Promise.resolve({ usage: 0, quota: 0 }),
      },
    });
    __setIncognitoForTests(true);
    expect(await requestPersistence()).toBe(false);
    await clearInferenceCache();
    expect(persist).not.toHaveBeenCalled();
    expect(await cache.results.count()).toBe(1);
    __setIncognitoForTests(false);
    expect(await requestPersistence()).toBe(true);
    await clearInferenceCache();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(await cache.results.count()).toBe(0);
    expect(clear).not.toHaveBeenCalled();
    cache.close();
    vi.unstubAllGlobals();
  });
});

// ------------------------------------------------------------------------------------------------ export bundle

const QUICK: Omit<ExportOptions, "docIds"> = {
  pdfStyle: "box",
  docxAcceptRevisions: true,
  docxRemoveComments: true,
  includeText: false,
  includeKey: false,
  includeReport: false,
  bundle: "auto",
  fileSuffix: "redacted",
};

describe("export bundle 'auto'", () => {
  async function setup() {
    const p = await createProject("Sprawa");
    const { accepted } = await addFiles(p.id, [
      makeFile("umowa.pdf", "Jan Kowalski mieszka w Krakowie."),
      makeFile("pismo.docx", "Pan Jan Kowalski"),
    ]);
    await whenIdle();
    return { p, accepted };
  }

  it("returns one document without extras as the bare file", async () => {
    const { p, accepted } = await setup();
    const s = await exportDocuments(p.id, { ...QUICK, docIds: [accepted[0]] });
    expect(s.fileName).toBe("umowa.redacted.pdf");
    expect(s.blob.type).toBe("application/octet-stream"); // the worker's MIME type (fake worker)
    expect(await s.blob.text()).toBe("EXPORTED pdf\n[PERSON_NAME] mieszka w [LOCATION].");
    expect(s.documents).toEqual([expect.objectContaining({ docId: accepted[0], ok: true, leaked: 0 })]);
    expect(fx.exportRequests[0].pdf?.style).toBe("box");
    expect(fx.exportRequests[0].scrubMetadata).toBe(true);

    const docx = await exportDocuments(p.id, { ...QUICK, docIds: [accepted[1]] });
    expect(docx.fileName).toBe("pismo.redacted.docx");
    expect(fx.exportRequests[1].docx).toEqual({ acceptRevisions: true, removeComments: true });
  });

  it("zips several documents, extras, or when bundle is 'zip' / unset", async () => {
    const { p, accepted } = await setup();
    const both = await exportDocuments(p.id, { ...QUICK, docIds: accepted });
    expect(both.fileName).toMatch(/^redacted-\d{8}-\d{4}\.zip$/);
    expect(Object.keys(unzipSync(new Uint8Array(await both.blob.arrayBuffer()))).sort()).toEqual([
      "pismo.redacted.docx",
      "umowa.redacted.pdf",
    ]);

    const withReport = await exportDocuments(p.id, { ...QUICK, docIds: [accepted[0]], includeReport: true });
    expect(withReport.fileName).toMatch(/\.zip$/);
    expect(Object.keys(unzipSync(new Uint8Array(await withReport.blob.arrayBuffer()))).sort()).toEqual([
      "report.csv",
      "report.json",
      "umowa.redacted.pdf",
    ]);

    const legacy = await exportDocuments(p.id, {
      ...QUICK,
      docIds: [accepted[0]],
      bundle: undefined,
      fileSuffix: undefined,
    });
    expect(legacy.fileName).toMatch(/^anonymized-\d{8}-\d{4}\.zip$/);
    expect(Object.keys(unzipSync(new Uint8Array(await legacy.blob.arrayBuffer())))).toEqual(["umowa.anon.pdf"]);
  });

  it("decides single-file exports and sanitizes the suffix", () => {
    const base = { ...QUICK, docIds: ["a"] };
    expect(isSingleFileExport(base)).toBe(true);
    expect(isSingleFileExport({ ...base, docIds: ["a", "b"] })).toBe(false);
    expect(isSingleFileExport({ ...base, includeText: true })).toBe(false);
    expect(isSingleFileExport({ ...base, includeKey: { format: "csv" } })).toBe(false);
    expect(isSingleFileExport({ ...base, bundle: "zip" })).toBe(false);
    expect(fileSuffixOf({ fileSuffix: "../re dacted" })).toBe("redacted");
    expect(fileSuffixOf({ fileSuffix: "" })).toBe("anon");
    expect(fileSuffixOf({})).toBe("anon");
  });

  it("still fails loudly when the single document can't be exported", async () => {
    const { p, accepted } = await setup();
    fx.exportFail.add("Jan Kowalski mieszka");
    await expect(exportDocuments(p.id, { ...QUICK, docIds: [accepted[0]] })).rejects.toThrow(/Export failed/);
  });
});
