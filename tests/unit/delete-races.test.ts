// Deletes that race with processing or with the entity service (storage fixer, added for cleanup): a document or a
// collection deleted by ANOTHER tab while this tab is still extracting / detecting it, entity-service calls that
// overlap services.deleteProject, the cross-tab delete channel, the startup sweep of orphaned rows, and removing one
// document while others are re-processed or have rejected mentions. Uses the real pipeline, entity service and Dexie
// schema (fake-indexeddb) with fake document / inference workers. Logs nothing.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearDb, holdDetection, holdIngest, makeFile, resetFakes } from "./services-fakes";

vi.mock("@/services/documents", async () => (await import("./services-fakes")).documentsModule);
vi.mock("@/services/inference", async () => (await import("./services-fakes")).inferenceModule);

import { db } from "@/services/db";
import { __setDetectionCacheForTests } from "@/services/detection-cache";
import {
  computeReplacements,
  dropProjectEntityState,
  flushEntityState,
  search,
  setMentionStatus,
  setPseudonym,
} from "@/services/entities";
import {
  __resetPipelineForTests,
  addFiles,
  cancelDocument,
  cancelProject,
  removeDocument,
  reprocessDocument,
  stopDeleted,
  whenIdle,
} from "@/services/pipeline";
import {
  createProject,
  deleteDocumentData,
  deleteProject,
  sweepOrphans,
  updateProjectSettings,
} from "@/services/project";
import {
  __disableCrossTabDeletesForTests,
  type DeletedData,
  enableCrossTabDeletes,
  onDataDeleted,
} from "@/services/storage-events";
import { __setIncognitoForTests } from "@/services/workspace";

beforeEach(async () => {
  __setIncognitoForTests(undefined);
  __setDetectionCacheForTests({ name: `races-${Math.random().toString(36).slice(2)}` });
  await whenIdle();
  __resetPipelineForTests();
  resetFakes();
  await clearDb();
});

afterEach(() => {
  __disableCrossTabDeletesForTests();
  vi.restoreAllMocks();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Everything stored for a document, by its id. */
async function docRows(docId: string) {
  const resolvers = await db.resolvers.toArray();
  return {
    document: (await db.documents.get(docId)) ? 1 : 0,
    file: (await db.files.get(docId)) ? 1 : 0,
    contents: (await db.contents.get(docId)) ? 1 : 0,
    pages: await db.pages.where("docId").equals(docId).count(),
    mentions: await db.mentions.where("docId").equals(docId).count(),
    inResolverState: resolvers.some((r) => JSON.stringify(r.resolver).includes(docId)) ? 1 : 0,
  };
}
const NOTHING = { document: 0, file: 0, contents: 0, pages: 0, mentions: 0, inResolverState: 0 };

async function projectRows(projectId: string) {
  return {
    project: (await db.projects.get(projectId)) ? 1 : 0,
    documents: await db.documents.where("projectId").equals(projectId).count(),
    mentions: await db.mentions.where("projectId").equals(projectId).count(),
    entities: await db.entities.where("projectId").equals(projectId).count(),
    resolvers: (await db.resolvers.get(projectId)) ? 1 : 0,
  };
}

/** What another tab's delete does to the shared database (this tab's queue and entity state know nothing of it). */
async function deleteInOtherTab(docId: string): Promise<void> {
  await db.mentions.where("docId").equals(docId).delete();
  await deleteDocumentData(docId);
}

/** A collection with one processed document (its own entities) and one document still to come. */
async function seed() {
  const p = await createProject("Case");
  const {
    accepted: [kept],
  } = await addFiles(p.id, [makeFile("kept.pdf", "Kontakt: jan@example.com.")]);
  await whenIdle();
  return { p, kept };
}

describe("a document deleted by another tab while this tab processes it", () => {
  it("during extraction: nothing of it is written", async () => {
    const { p, kept } = await seed();
    const hold = holdIngest();
    const {
      accepted: [x],
    } = await addFiles(p.id, [makeFile("x.pdf", "Jan Kowalski mieszka w Krakowie.\fStrona druga.")]);
    await hold.started;
    await deleteInOtherTab(x);
    hold.release();
    await whenIdle();
    expect(await docRows(x)).toEqual(NOTHING);
    expect((await docRows(kept)).contents).toBe(1);
  });

  it("during detection: no mentions, entities or resolver state of it remain in the surviving collection", async () => {
    const { p, kept } = await seed();
    const keptEntities = await db.entities.where("projectId").equals(p.id).count();
    const hold = holdDetection();
    const {
      accepted: [x],
    } = await addFiles(p.id, [makeFile("x.pdf", "Jan Kowalski mieszka w Krakowie.")]);
    await hold.started;
    await deleteInOtherTab(x);
    hold.release();
    await whenIdle();
    await sleep(400); // past the resolver save debounce
    expect(await docRows(x)).toEqual(NOTHING);
    expect(await db.entities.where("projectId").equals(p.id).count()).toBe(keptEntities);
    expect((await docRows(kept)).mentions).toBeGreaterThan(0);
  });

  it("the whole collection deleted by another tab during extraction: nothing of it is left", async () => {
    const { p } = await seed();
    const hold = holdIngest();
    const {
      accepted: [x],
    } = await addFiles(p.id, [makeFile("x.pdf", "Jan Kowalski mieszka w Krakowie.")]);
    await hold.started;
    await deleteProject(p.id); // the cascade alone: this tab's queue is not told
    hold.release();
    await whenIdle();
    await sleep(400);
    expect(await docRows(x)).toEqual(NOTHING);
    expect(await projectRows(p.id)).toEqual({ project: 0, documents: 0, mentions: 0, entities: 0, resolvers: 0 });
  });

  it("stopDeleted (another tab's delete, heard on the channel) stops the job, which cleans up after itself", async () => {
    const { p } = await seed();
    const hold = holdDetection();
    const {
      accepted: [x],
    } = await addFiles(p.id, [makeFile("x.pdf", "Jan Kowalski mieszka w Krakowie.")]);
    await hold.started;
    await deleteInOtherTab(x);
    await dropProjectEntityState(p.id);
    await stopDeleted([x]);
    await whenIdle();
    expect(await docRows(x)).toEqual(NOTHING);
  });
});

describe("cross-tab delete channel", () => {
  it("delivers another tab's deletes as remote events, and never echoes this tab's own", async () => {
    enableCrossTabDeletes();
    const got: DeletedData[] = [];
    const off = onDataDeleted((e) => got.push(e));
    const other = new BroadcastChannel("pseudoano.data-deleted");
    other.postMessage({ docIds: ["d1", 7], fromProject: "p1" });
    other.postMessage({ projectId: "p2", docIds: ["d2"] });
    await expect.poll(() => got.length).toBe(2);
    expect(got).toEqual([
      { docIds: ["d1"], fromProject: "p1", remote: true },
      { projectId: "p2", docIds: ["d2"], remote: true },
    ]);
    other.close();
    off();
  });
});

describe("entity-service calls that overlap services.deleteProject", () => {
  for (const mode of ["pseudonym", "indexed"] as const) {
    it(`write nothing back for the deleted collection (${mode})`, async () => {
      for (let run = 0; run < 5; run++) {
        const p = await createProject(`P${run}`);
        await updateProjectSettings(p.id, { output: { mode } as never });
        const files = Array.from({ length: 4 }, (_, i) =>
          makeFile(`d${i}.pdf`, `Jan Kowalski ${i} mieszka w Krakowie.\fjan@example.com strona ${i}.`),
        );
        const { accepted } = await addFiles(p.id, files);
        await whenIdle();
        await computeReplacements(accepted[0]); // warm the in-memory state, like an open viewer
        let stop = false;
        const pump = (async () => {
          while (!stop) {
            await Promise.all(accepted.map((d) => computeReplacements(d).catch(() => undefined)));
            await search(p.id, { text: "Jan", mode: "literal" } as never).catch(() => undefined);
            await sleep(0);
          }
        })();
        // services.deleteProject (src/services/index.ts) without importing the app entry (it starts timers)
        await cancelProject(p.id);
        await dropProjectEntityState(p.id);
        await deleteProject(p.id);
        await sleep(20);
        stop = true;
        await pump;
        await sleep(400); // past the resolver save debounce
        expect(await projectRows(p.id)).toEqual({ project: 0, documents: 0, mentions: 0, entities: 0, resolvers: 0 });
      }
    }, 60_000);
  }
});

describe("startup sweep of orphaned rows", () => {
  it("removes rows whose document or collection is gone and keeps everything else", async () => {
    const { p, kept } = await seed();
    const before = { kept: await docRows(kept), project: await projectRows(p.id) };
    // leftovers of an interrupted delete
    await db.contents.put({ docId: "gone-doc", text: "x", segments: [] });
    await db.pages.put({
      docId: "gone-doc",
      index: 0,
      start: 0,
      end: 1,
      box: [0, 0, 1, 1],
      rotate: 0,
      needsOcr: false,
      imageCoverage: 0,
      geom: { charLine: new Int32Array(1), charU: new Float32Array(2), lines: new Float32Array(6) },
    } as never);
    await db.files.put({ docId: "gone-doc", blob: new Blob(["x"]) });
    await db.mentions.put({
      id: "m-gone",
      projectId: p.id,
      docId: "gone-doc",
      start: 0,
      end: 1,
      label: "PERSON_NAME",
      text: "x",
      source: "model",
      status: "auto",
      createdAt: 1,
    });
    await db.documents.put({
      id: "orphan-doc",
      projectId: "gone-project",
      name: "o.pdf",
      format: "pdf",
      size: 1,
      sha256: "o",
      addedAt: 1,
      status: "ready",
    });
    await db.files.put({ docId: "orphan-doc", blob: new Blob(["o"]) });
    await db.entities.put({
      id: "gone-project:E1",
      projectId: "gone-project",
      label: "PERSON_NAME",
      canonical: "x",
      variants: ["x"],
      index: 1,
      pseudonym: "y",
      mentionCount: 1,
      docCount: 1,
    } as never);
    await db.resolvers.put({ projectId: "gone-project", resolver: {}, registry: {}, updatedAt: 1 });

    expect(await sweepOrphans()).toBe(3); // gone-doc, orphan-doc, gone-project (entities + resolver)
    expect(await docRows("gone-doc")).toEqual(NOTHING);
    expect(await docRows("orphan-doc")).toEqual(NOTHING);
    expect(await db.entities.where("projectId").equals("gone-project").count()).toBe(0);
    expect(await db.resolvers.get("gone-project")).toBeUndefined();
    expect({ kept: await docRows(kept), project: await projectRows(p.id) }).toEqual(before);
    expect(await sweepOrphans()).toBe(0);
  });

  it("is a no-op in an incognito session", async () => {
    await db.contents.put({ docId: "gone-doc", text: "x", segments: [] });
    __setIncognitoForTests(true);
    expect(await sweepOrphans()).toBe(0);
    __setIncognitoForTests(undefined);
    expect(await db.contents.get("gone-doc")).toBeDefined();
  });
});

// Regression (review finding): removing one document must drop only the entities that document emptied. Entities of
// documents being re-processed (all of them after "Reprocess all", or one whose re-processing was cancelled) and
// entities a rejected mention points at keep their ids, numbers and the pseudonyms the user typed.
describe("removing one document keeps the entities other documents still need", () => {
  async function twoDocs() {
    const p = await createProject("Case");
    const {
      accepted: [a, b],
    } = await addFiles(p.id, [
      makeFile("a.pdf", "Jan Kowalski mieszka w Krakowie."),
      makeFile("b.pdf", "Kontakt: jan@example.com"),
    ]);
    await whenIdle();
    const ents = await db.entities.where("projectId").equals(p.id).toArray();
    const loc = ents.find((e) => e.label === "LOCATION")!;
    const person = ents.find((e) => e.label === "PERSON_NAME")!;
    expect(ents.some((e) => e.label === "EMAIL_ADDRESS")).toBe(true);
    await setPseudonym(loc.id, "Gdańsku");
    return { p, a, b, loc, person };
  }

  async function expectKept(
    projectId: string,
    loc: { id: string; index: number },
    person: { id: string; index: number },
  ) {
    await flushEntityState();
    const after = await db.entities.where("projectId").equals(projectId).toArray();
    expect(after.find((e) => e.id === loc.id)).toMatchObject({ index: loc.index, pseudonym: "Gdańsku" });
    expect(after.find((e) => e.id === person.id)?.index).toBe(person.index);
    expect(after.some((e) => e.label === "EMAIL_ADDRESS")).toBe(false); // the removed document's own entity
    expect(after).toHaveLength(2);
  }

  it("'Reprocess all', then one document removed while the others wait to be detected again", async () => {
    const { p, a, b, loc, person } = await twoDocs();
    const hold = holdDetection();
    for (const d of [a, b]) await reprocessDocument(d);
    await hold.started;
    await removeDocument(b);
    hold.release();
    await whenIdle();
    expect((await db.documents.get(a))?.status).toBe("ready");
    await expectKept(p.id, loc, person);
  });

  it("a cancelled re-processing, then another document removed; the document comes back later", async () => {
    const { p, a, b, loc, person } = await twoDocs();
    const hold = holdDetection();
    await reprocessDocument(a);
    await hold.started;
    await cancelDocument(a);
    hold.release();
    await whenIdle();
    expect((await db.documents.get(a))?.status).toBe("cancelled");
    await removeDocument(b);
    await reprocessDocument(a);
    await whenIdle();
    await expectKept(p.id, loc, person);
  });

  it("a rejected mention, then another document removed: accepting it again restores the same entity", async () => {
    const { p, a, b, loc, person } = await twoDocs();
    const m = (await db.mentions.where("docId").equals(a).toArray()).find((x) => x.label === "LOCATION")!;
    await setMentionStatus(m.id, "rejected");
    await removeDocument(b);
    await setMentionStatus(m.id, "accepted");
    expect((await db.mentions.get(m.id))?.entityId).toBe(loc.id);
    await expectKept(p.id, loc, person);
  });
});
