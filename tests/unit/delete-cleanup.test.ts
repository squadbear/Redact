// UI state that points at deleted collections / documents is cleared (added for cleanup): selection persisted in
// localStorage, focus, selected entity, Search tab results and the side panels' text cache.
import "fake-indexeddb/auto";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/services/documents", async () => (await import("./services-fakes")).documentsModule);
vi.mock("@/services/inference", async () => (await import("./services-fakes")).inferenceModule);
vi.mock("@/services/entities", async () => (await import("./services-fakes")).entitiesModule);

const store = new Map<string, string>();
const fakeStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => {
    store.set(k, v);
  },
  removeItem: (k: string) => {
    store.delete(k);
  },
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
};

type Mods = {
  ui: typeof import("@/app/state/ui");
  search: typeof import("@/app/features/search/store");
  cleanup: typeof import("@/app/shell/delete-cleanup");
  events: typeof import("@/services/storage-events");
};
let m: Mods;

beforeAll(async () => {
  vi.stubGlobal("localStorage", fakeStorage);
  m = {
    ui: await import("@/app/state/ui"),
    search: await import("@/app/features/search/store"),
    cleanup: await import("@/app/shell/delete-cleanup"),
    events: await import("@/services/storage-events"),
  };
});

const hit = (docId: string, start: number) => ({
  docId,
  start,
  end: start + 3,
  text: "abc",
  before: "",
  after: "",
  overlaps: [],
});

describe("forgetDeleted", () => {
  it("clears the selection, persisted ids, focus, entity and search hits of a deleted collection", () => {
    const { useUi, UI_STORAGE_KEY } = m.ui;
    const { useSearch } = m.search;
    useUi.getState().setProject("p1");
    useUi.getState().setDoc("d1");
    useUi.getState().focusRange("d1", 0, 3);
    useUi.getState().selectEntity("p1:E1");
    useSearch.getState().set({ hits: [hit("d1", 0), hit("d1", 9)], selected: new Set(["d1:0:3"]), entityId: "p1:E1" });
    expect(store.get(UI_STORAGE_KEY)).toMatch(/d1/);

    const off = m.cleanup.bindDeleteCleanup();
    m.events.notifyDataDeleted({ projectId: "p1", docIds: ["d1"] });
    off();

    const s = useUi.getState();
    expect([s.projectId, s.docId, s.focus, s.selectedEntityId]).toEqual([undefined, undefined, undefined, undefined]);
    expect(store.get(UI_STORAGE_KEY)).not.toMatch(/p1|d1/);
    const q = useSearch.getState();
    expect([q.hits, q.selected.size, q.entityId]).toEqual([null, 0, undefined]);
  });

  it("a removed document: only its references go", () => {
    const { useUi, UI_STORAGE_KEY } = m.ui;
    const { useSearch } = m.search;
    useUi.getState().setProject("p2");
    useUi.getState().setDoc("d2");
    useUi.getState().selectEntity("p2:E7");
    useSearch.getState().set({ hits: [hit("d2", 0), hit("d3", 4)], selected: new Set(["d2:0:3", "d3:4:7"]) });
    m.cleanup.forgetDeleted({ docIds: ["d2"] });
    const s = useUi.getState();
    expect([s.projectId, s.docId, s.selectedEntityId]).toEqual(["p2", undefined, "p2:E7"]);
    expect(JSON.parse(store.get(UI_STORAGE_KEY)!)).toMatchObject({ projectId: "p2" });
    expect(store.get(UI_STORAGE_KEY)).not.toMatch(/d2/);
    expect(useSearch.getState().hits?.map((h) => h.docId)).toEqual(["d3"]);
    expect([...useSearch.getState().selected]).toEqual(["d3:4:7"]);
  });

  it("the document shown through a search hit is what is stored; a deleted one never stays in localStorage", () => {
    const { useUi, UI_STORAGE_KEY } = m.ui;
    useUi.getState().setProject("p3");
    useUi.getState().setDoc("docX");
    useUi.getState().focusRange("docY", 0, 3); // search hit / review queue / entity occurrence in another document
    expect(JSON.parse(store.get(UI_STORAGE_KEY)!)).toMatchObject({ docId: "docY" });
    m.cleanup.forgetDeleted({ docIds: ["docY"] });
    expect(useUi.getState().docId).toBeUndefined();
    expect(store.get(UI_STORAGE_KEY)).not.toMatch(/docY|docX/);
    // a stored selection older than the shown one is rewritten too
    useUi.getState().setDoc("docZ");
    store.set(UI_STORAGE_KEY, JSON.stringify({ projectId: "p3", docId: "old-doc" }));
    m.cleanup.forgetDeleted({ docIds: ["old-doc"] });
    expect(JSON.parse(store.get(UI_STORAGE_KEY)!)).toMatchObject({ projectId: "p3", docId: "docZ" });
  });
});
