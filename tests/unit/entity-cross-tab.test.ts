// Two tabs on one collection (added for cleanup): each tab's entity service keeps the collection's state in memory.
// A tab whose copy is older than the database (another tab processed a document, set a pseudonym) must reload it
// instead of writing it back: before, removing a document or editing a pseudonym from the older copy deleted the other
// tab's entities and custom pseudonyms. Two services on two connections to one fake IndexedDB stand for the two tabs.
// Uses the real entity service on synthetic text. Assertions only, nothing logged.
import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DetectedSpan, ProjectRecord } from "@/services/contracts";
import { PseudoanoDB } from "@/services/db";
import { createEntityService, type EntityService } from "@/services/entities";
import { EntityStore, newBatch } from "@/services/entity-store";
import { defaultProjectSettings } from "@/services/project";

const TEXT = {
  a: "Jan Kowalski mieszka w Krakowie. Umowę podpisała Anna Wiśniewska.",
  b: "Pan Jan Kowalski wezwał Piotra Zielińskiego do zapłaty.",
  c: "Fakturę dla Marii Dąbrowskiej z Gdańska wystawił Tomasz Lewandowski.",
} as const;
type Doc = keyof typeof TEXT;

const SPANS: Record<Doc, Array<[string, DetectedSpan["label"]]>> = {
  a: [
    ["Jan Kowalski", "PERSON_NAME"],
    ["Krakowie", "LOCATION"],
    ["Anna Wiśniewska", "PERSON_NAME"],
  ],
  b: [
    ["Jan Kowalski", "PERSON_NAME"],
    ["Piotra Zielińskiego", "PERSON_NAME"],
  ],
  c: [
    ["Marii Dąbrowskiej", "PERSON_NAME"],
    ["Gdańska", "LOCATION"],
    ["Tomasz Lewandowski", "PERSON_NAME"],
  ],
};

const spans = (d: Doc): DetectedSpan[] =>
  SPANS[d].map(([t, label]) => {
    const start = TEXT[d].indexOf(t);
    return { start, end: start + t.length, label, text: t, score: 0.95, source: "model" as const };
  });

const CUSTOM = "Qzorrin Vexhal";

/** Two "tabs": two connections to one database, each with its own entity service. */
async function twoTabs() {
  const name = `xtab-${Math.random().toString(36).slice(2)}`;
  const dbA = new PseudoanoDB(name);
  const dbB = new PseudoanoDB(name);
  const tabA = createEntityService(dbA);
  const tabB = createEntityService(dbB);
  const project: ProjectRecord = {
    id: "p",
    name: "P",
    createdAt: 1,
    updatedAt: 1,
    settings: defaultProjectSettings(),
    secret: "s".repeat(64),
    allowList: [],
  };
  project.settings.output.mode = "pseudonym";
  await dbA.projects.put(project);
  return { name, dbA, dbB, tabA, tabB };
}

async function addDoc(db: PseudoanoDB, d: Doc, addedAt: number): Promise<void> {
  await db.documents.put({
    id: d,
    projectId: "p",
    name: `${d}.pdf`,
    format: "pdf",
    size: 1,
    sha256: d,
    addedAt,
    status: "ready",
  });
  await db.contents.put({ docId: d, text: TEXT[d], segments: [{ index: 0, start: 0, end: TEXT[d].length }] });
}

async function deleteDoc(db: PseudoanoDB, d: Doc): Promise<void> {
  await db.documents.delete(d);
  await db.contents.delete(d);
}

/** Entity records by canonical name, and the live mentions pointing at a missing record. */
async function snapshot(db: PseudoanoDB) {
  const ents = await db.entities.where("projectId").equals("p").toArray();
  const ids = new Set(ents.map((e) => e.id));
  const ms = await db.mentions.where("projectId").equals("p").toArray();
  return {
    byName: new Map(ents.map((e) => [e.canonical, e])),
    dangling: ms.filter((m) => m.status !== "rejected" && m.entityId && !ids.has(m.entityId)).length,
  };
}

/** The entity whose canonical form or one of its variants is `name` (canonical forms may be inflected back). */
const named = (snap: Awaited<ReturnType<typeof snapshot>>, name: string) =>
  [...snap.byName.values()].find((e) => e.canonical === name || e.variants.includes(name));

const preview = async (svc: EntityService, d: Doc) =>
  (await svc.computeReplacements(d)).map((r) => `${r.start}-${r.end}=${r.replacement}`);

/**
 * Tab A processes a and b and loads the state (as the open viewer does through a preview); tab B then processes c and
 * locks a custom pseudonym on an entity found only in c.
 */
async function olderCopyInTabA() {
  const t = await twoTabs();
  await addDoc(t.dbA, "a", 1);
  await addDoc(t.dbA, "b", 2);
  await t.tabA.ingestDetections("p", "a", TEXT.a, spans("a"));
  await t.tabA.ingestDetections("p", "b", TEXT.b, spans("b"));
  await preview(t.tabA, "a");
  await addDoc(t.dbB, "c", 3);
  await t.tabB.ingestDetections("p", "c", TEXT.c, spans("c"));
  const tomasz = named(await snapshot(t.dbB), "Tomasz Lewandowski")!;
  await t.tabB.setPseudonym(tomasz.id, CUSTOM);
  const before = await snapshot(t.dbB);
  const previewC = await preview(t.tabB, "c");
  return { ...t, before, previewC };
}

/** c's entities keep their records, ids, numbers and pseudonyms; the custom one stays locked. */
async function expectCIntact(t: Awaited<ReturnType<typeof olderCopyInTabA>>) {
  const after = await snapshot(t.dbA);
  expect(after.dangling).toBe(0);
  for (const name of ["Marii Dąbrowskiej", "Gdańska", "Tomasz Lewandowski"]) {
    const was = named(t.before, name)!;
    const now = after.byName.get(was.canonical);
    expect(now, name).toBeDefined();
    expect(now!.id).toBe(was.id);
    expect(now!.index).toBe(was.index);
    expect(now!.pseudonym).toBe(was.pseudonym);
  }
  expect(after.byName.get("Tomasz Lewandowski")).toMatchObject({ pseudonym: CUSTOM, pseudonymLocked: true });
  // A third tab that loads from the database renders c exactly as tab B did.
  const tabC = createEntityService(new PseudoanoDB(t.name));
  expect(await preview(tabC, "c")).toEqual(t.previewC);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("two tabs, one collection", () => {
  it("removing a document from the tab with the older copy keeps the other tab's entities and pseudonym", async () => {
    const t = await olderCopyInTabA();
    await t.tabA.removeDocumentFromProject("p", "b", { forget: true });
    await deleteDoc(t.dbA, "b");
    await expectCIntact(t);
    // b's own entity went with it; the shared one stayed.
    const after = await snapshot(t.dbA);
    expect(named(after, "Piotra Zielińskiego")).toBeUndefined();
    expect(after.byName.has("Jan Kowalski")).toBe(true);
  });

  it("setting a pseudonym from the tab with the older copy keeps them too", async () => {
    const t = await olderCopyInTabA();
    const anna = t.before.byName.get("Anna Wiśniewska")!;
    await t.tabA.setPseudonym(anna.id, "Xavrin Oddel");
    await expectCIntact(t);
    expect((await snapshot(t.dbA)).byName.get("Anna Wiśniewska")).toMatchObject({
      pseudonym: "Xavrin Oddel",
      pseudonymLocked: true,
    });
  });

  it("without Web Locks, a write that meets another tab's newer data is refused and runs again on a fresh copy", async () => {
    // Browsers without Web Locks: the other tab's write can land between this tab's load and its commit.
    vi.spyOn(Object.getPrototypeOf(navigator), "locks", "get").mockReturnValue(undefined);
    const t = await olderCopyInTabA();
    const store = new EntityStore(t.dbA);
    const anna = t.before.byName.get("Anna Wiśniewska")!;
    const marii = named(t.before, "Marii Dąbrowskiej")!;
    let runs = 0;
    await store.exclusive("p", async () => {
      runs++;
      const project = await store.project("p");
      const st = await store.state(project);
      // Tab B writes between this tab's load and its commit.
      if (runs === 1) await t.tabB.setPseudonym(marii.id, "Brennoc Ulfard");
      st.registry.lock(store.rid("p", anna.id), "Xavrin Oddel");
      await store.commit(st, project, newBatch());
    });
    expect(runs).toBe(2);
    const after = await snapshot(t.dbA);
    expect(after.byName.get("Anna Wiśniewska")?.pseudonym).toBe("Xavrin Oddel");
    expect(named(after, "Marii Dąbrowskiej")?.pseudonym).toBe("Brennoc Ulfard");
    expect(after.byName.get("Tomasz Lewandowski")?.pseudonym).toBe(CUSTOM);
    expect(after.dangling).toBe(0);
  });

  it("with Web Locks, another tab's operation on the collection waits for this one's (nothing refused or repeated)", async () => {
    const t = await olderCopyInTabA();
    const store = new EntityStore(t.dbA);
    const anna = t.before.byName.get("Anna Wiśniewska")!;
    const marii = named(t.before, "Marii Dąbrowskiej")!;
    let runs = 0;
    let bDone = false;
    let bWrite: Promise<void> | undefined;
    await store.exclusive("p", async () => {
      runs++;
      const project = await store.project("p");
      const st = await store.state(project);
      // Tab B starts a write while this operation runs: it has to wait for this one.
      bWrite = t.tabB.setPseudonym(marii.id, "Brennoc Ulfard").then(() => {
        bDone = true;
      });
      await new Promise((r) => setTimeout(r, 30));
      expect(bDone).toBe(false);
      st.registry.lock(store.rid("p", anna.id), "Xavrin Oddel");
      await store.commit(st, project, newBatch());
    });
    await bWrite;
    expect(runs).toBe(1);
    const after = await snapshot(t.dbA);
    expect(after.byName.get("Anna Wiśniewska")?.pseudonym).toBe("Xavrin Oddel");
    expect(named(after, "Marii Dąbrowskiej")?.pseudonym).toBe("Brennoc Ulfard");
    expect(after.byName.get("Tomasz Lewandowski")?.pseudonym).toBe(CUSTOM);
    expect(after.dangling).toBe(0);
  });

  it("a debounced save from the older copy is dropped, not written over the other tab's row", async () => {
    const t = await olderCopyInTabA();
    const rowBefore = JSON.stringify(await t.dbA.resolvers.get("p"));
    const store = new EntityStore(t.dbA);
    const st = await store.exclusive("p", async () => store.state(await store.project("p")));
    await t.tabB.setPseudonym(named(t.before, "Marii Dąbrowskiej")!.id, "Brennoc Ulfard");
    const rowB = JSON.stringify(await t.dbA.resolvers.get("p"));
    expect(rowB).not.toBe(rowBefore);
    st.dirty = true;
    await store.exclusive("p", () => store.save(st));
    expect(JSON.stringify(await t.dbA.resolvers.get("p"))).toBe(rowB);
  });

  it("loading while another tab processes reads its saved state as is (no rebuild, nothing written)", async () => {
    const t = await twoTabs();
    await addDoc(t.dbA, "a", 1);
    await t.tabA.ingestDetections("p", "a", TEXT.a, spans("a"));
    await addDoc(t.dbB, "c", 2);
    // The pipeline path: no flush after the ingest; the row is written with the mentions.
    await t.tabB.ingestDetections("p", "c", TEXT.c, spans("c"));
    const gen = (await t.dbA.projects.get("p"))?.entityGen;
    const row = JSON.stringify(await t.dbA.resolvers.get("p"));
    expect(row).toContain('"c"');
    const tabC = createEntityService(new PseudoanoDB(t.name));
    await preview(tabC, "c");
    expect((await t.dbA.projects.get("p"))?.entityGen).toBe(gen);
    expect(JSON.stringify(await t.dbA.resolvers.get("p"))).toBe(row);
  });

  it("safety net: a commit from a copy that missed some mentions never deletes the entities they point at", async () => {
    const t = await olderCopyInTabA();
    const store = new EntityStore(t.dbA);
    // A copy that misses c's mentions but claims to be current: what an older version of the app (no entityGen)
    // would write from a state loaded before c was processed.
    const st = await store.exclusive("p", async () => store.state(await store.project("p")));
    st.resolver.removeDocument("c");
    await store.exclusive("p", async () => {
      const project = await store.project("p");
      st.gen = project.entityGen ?? 0;
      await store.commit(st, project, newBatch());
    });
    const after = await snapshot(t.dbA);
    expect(after.dangling).toBe(0);
    expect(after.byName.get("Tomasz Lewandowski")).toMatchObject({ pseudonym: CUSTOM, pseudonymLocked: true });
    // The next load sees the row disagree with the mentions and rebuilds: c's entities and the pseudonym are back.
    const tabC = createEntityService(new PseudoanoDB(t.name));
    expect(await preview(tabC, "c")).toEqual(t.previewC);
  });

  it("processing a document in the tab with the older copy links into the other tab's entities", async () => {
    const t = await olderCopyInTabA();
    // Tab A processes another document mentioning c's person, from its older copy.
    const d = "Tomasz Lewandowski zapłacił.";
    await t.dbA.documents.put({
      id: "e",
      projectId: "p",
      name: "e.pdf",
      format: "pdf",
      size: 1,
      sha256: "e",
      addedAt: 4,
      status: "ready",
    });
    await t.dbA.contents.put({ docId: "e", text: d, segments: [{ index: 0, start: 0, end: d.length }] });
    await t.tabA.ingestDetections("p", "e", d, [
      { start: 0, end: 18, label: "PERSON_NAME", text: "Tomasz Lewandowski", score: 0.95, source: "model" },
    ]);
    const tomasz = t.before.byName.get("Tomasz Lewandowski")!;
    const m = (await t.dbA.mentions.where("docId").equals("e").toArray())[0];
    expect(m.entityId).toBe(tomasz.id);
    await expectCIntact(t);
  });
});
