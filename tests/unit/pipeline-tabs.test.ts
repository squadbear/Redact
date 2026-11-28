// Two tabs and one processing queue (added for cleanup): a tab holds a document's Web Lock from the moment it queues it
// until its job ends, and a second tab's startup resume() leaves such documents alone instead of processing them a
// second time (and loading its own model for them); it takes them over when that tab lets go without finishing them
// (closed mid-way). "Another tab" is a lock held outside the pipeline, as that tab's pipeline would hold it. Real
// pipeline and Dexie schema (fake-indexeddb), fake workers. Logs nothing.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearDb, fx, holdDetection, makeFile, resetFakes } from "./services-fakes";

vi.mock("@/services/documents", async () => (await import("./services-fakes")).documentsModule);
vi.mock("@/services/inference", async () => (await import("./services-fakes")).inferenceModule);

import { db } from "@/services/db";
import { __setDetectionCacheForTests } from "@/services/detection-cache";
import {
  __resetPipelineForTests,
  addFiles,
  cancelDocument,
  queueSnapshot,
  removeDocument,
  reprocessDocument,
  resume,
  whenIdle,
} from "@/services/pipeline";
import { createProject } from "@/services/project";
import { __setIncognitoForTests } from "@/services/workspace";

const lockName = (docId: string) => `pseudoano.doc:${docId}`;

/** Names of the document locks held right now (any "tab" of this process). */
async function heldDocLocks(): Promise<string[]> {
  const q = await navigator.locks.query();
  return (q.held ?? []).flatMap((l) => (l.name?.startsWith("pseudoano.doc:") ? [l.name] : []));
}

/** The held document locks settle on `names` (a released lock goes back a moment after its holder lets go). */
async function expectHeld(names: string[]): Promise<void> {
  await vi.waitFor(async () => expect((await heldDocLocks()).sort()).toEqual([...names].sort()), { timeout: 2000 });
}

/** Holds `docId`'s lock as another tab's pipeline would; resolves once held. */
async function holdInOtherTab(docId: string): Promise<() => void> {
  let release!: () => void;
  const held = new Promise<void>((r) => {
    void navigator.locks.request(lockName(docId), () => {
      r();
      return new Promise<void>((done) => {
        release = done;
      });
    });
  });
  await held;
  return release;
}

beforeEach(async () => {
  __setIncognitoForTests(undefined);
  __setDetectionCacheForTests({ name: `tabs-${Math.random().toString(36).slice(2)}` });
  await whenIdle();
  __resetPipelineForTests();
  resetFakes();
  await clearDb();
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Two stored documents left mid-processing (a detecting, b queued) by a tab whose queue and locks are gone. */
async function leftUnfinished(): Promise<[string, string]> {
  const p = await createProject("Case");
  const hold = holdDetection();
  const {
    accepted: [a, b],
  } = await addFiles(p.id, [makeFile("a.pdf", "Jan Kowalski mieszka w Krakowie."), makeFile("b.pdf", "Anna Nowak.")]);
  await hold.started;
  __resetPipelineForTests();
  hold.release();
  await whenIdle();
  await db.documents.update(a, { status: "detecting" });
  await db.documents.update(b, { status: "queued" });
  resetFakes();
  return [a, b];
}

const statuses = async (ids: string[]) => (await db.documents.bulkGet(ids)).map((d) => d?.status);

describe("one document, one tab", () => {
  it("a tab holds the lock of every document it has queued or is processing, and lets go when done", async () => {
    const p = await createProject("Case");
    const hold = holdDetection();
    const { accepted } = await addFiles(p.id, [
      makeFile("a.pdf", "Jan Kowalski mieszka w Krakowie."),
      makeFile("b.pdf", "Anna Nowak, tel. 600 100 200."),
    ]);
    await hold.started;
    await expectHeld(accepted.map(lockName));
    hold.release();
    await whenIdle();
    await expectHeld([]);
  });

  it("resume() leaves documents another tab is processing or has queued, and takes them over when it closes", async () => {
    const [a, b] = await leftUnfinished();
    // Another tab still runs a and has b queued.
    const releaseA = await holdInOtherTab(a);
    const releaseB = await holdInOtherTab(b);
    await resume();
    expect(queueSnapshot()).toEqual({ active: undefined, queued: [] });
    expect(await statuses([a, b])).toEqual(["detecting", "queued"]);
    await new Promise((r) => setTimeout(r, 50));
    expect(fx.detectCalls).toHaveLength(0);
    // That tab is closed before finishing them: this tab takes both over, without a reload.
    releaseA();
    releaseB();
    await vi.waitFor(async () => expect(await statuses([a, b])).toEqual(["ready", "ready"]), { timeout: 3000 });
    await whenIdle();
    expect(fx.detectCalls.map((c) => c.jobId.split(":")[0]).sort()).toEqual([a, b].sort());
    await expectHeld([]);
  });

  it("documents the other tab finished or cancelled are left alone when it lets go", async () => {
    const [a, b] = await leftUnfinished();
    const releaseA = await holdInOtherTab(a);
    const releaseB = await holdInOtherTab(b);
    await resume();
    // The other tab finishes a and cancels b, then lets go.
    await db.documents.update(a, { status: "ready" });
    await db.documents.update(b, { status: "cancelled" });
    releaseA();
    releaseB();
    await new Promise((r) => setTimeout(r, 100));
    await whenIdle();
    expect(queueSnapshot()).toEqual({ active: undefined, queued: [] });
    expect(await statuses([a, b])).toEqual(["ready", "cancelled"]);
    expect(fx.detectCalls).toHaveLength(0);
    await expectHeld([]);
  });

  it("a queued document another tab claimed first is skipped by this tab's queue", async () => {
    const p = await createProject("Case");
    const hold = holdDetection();
    const {
      accepted: [a],
    } = await addFiles(p.id, [makeFile("a.pdf", "Jan Kowalski.")]);
    await hold.started;
    // b is stored as queued and another tab holds it: this tab's resume must not take it, and if b reaches this tab's
    // queue anyway (e.g. queued before the other tab claimed it), processing skips it.
    const {
      accepted: [b],
    } = await addFiles(p.id, [makeFile("b.pdf", "Anna Nowak.")]);
    // Hand b to "another tab": this tab gives it up, the other takes the lock.
    await cancelDocument(b);
    await db.documents.update(b, { status: "queued" });
    const releaseB = await holdInOtherTab(b);
    await resume();
    hold.release();
    await whenIdle();
    expect((await db.documents.get(a))?.status).toBe("ready");
    expect((await db.documents.get(b))?.status).toBe("queued");
    expect(await db.mentions.where("docId").equals(b).count()).toBe(0);
    releaseB();
  });

  it("cancelling or removing a queued document releases its lock", async () => {
    const p = await createProject("Case");
    const hold = holdDetection();
    const {
      accepted: [a, b, c],
    } = await addFiles(p.id, [makeFile("a.pdf", "Jan."), makeFile("b.pdf", "Anna."), makeFile("c.pdf", "Ewa.")]);
    await hold.started;
    await cancelDocument(b);
    await removeDocument(c);
    await expectHeld([lockName(a)]);
    hold.release();
    await whenIdle();
    await expectHeld([]);
  });

  it("a document given up before its lock was granted does not keep the lock", async () => {
    // Browsers grant a lock in a later task (Node at once): delay document-lock grants so a claim is still pending.
    const request = navigator.locks.request.bind(navigator.locks) as (...a: unknown[]) => Promise<unknown>;
    vi.spyOn(navigator.locks, "request").mockImplementation(((name: string, ...rest: unknown[]) => {
      const cb = rest.pop() as (l: Lock | null) => unknown;
      if (!name.startsWith("pseudoano.doc:")) return request(name, ...rest, cb);
      return request(name, ...rest, async (l: Lock | null) => {
        await new Promise((r) => setTimeout(r, 50));
        return cb(l);
      });
    }) as unknown as LockManager["request"]);
    const p = await createProject("Case");
    const hold = holdDetection();
    const {
      accepted: [a],
    } = await addFiles(p.id, [makeFile("a.pdf", "Jan Kowalski.")]);
    await hold.started;
    const {
      accepted: [b],
    } = await addFiles(p.id, [makeFile("b.pdf", "Anna Nowak.")]);
    // Given up while its lock request is still pending.
    expect(queueSnapshot().queued).toEqual([b]);
    await cancelDocument(b);
    await new Promise((r) => setTimeout(r, 100));
    await expectHeld([lockName(a)]);
    hold.release();
    await whenIdle();
    await expectHeld([]);
    // It can still be processed afterwards.
    await reprocessDocument(b);
    await vi.waitFor(async () => expect((await db.documents.get(b))?.status).toBe("ready"), { timeout: 3000 });
    await expectHeld([]);
  });
});
