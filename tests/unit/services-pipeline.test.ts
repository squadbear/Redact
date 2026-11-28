import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearDb, fx, holdDetection, makeFile, resetFakes } from "./services-fakes";

vi.mock("@/services/documents", async () => (await import("./services-fakes")).documentsModule);
vi.mock("@/services/inference", async () => (await import("./services-fakes")).inferenceModule);
vi.mock("@/services/entities", async () => (await import("./services-fakes")).entitiesModule);

import { LIMITS } from "@/config/limits";
import type { DocStatus, JobProgress } from "@/services/contracts";
import { db } from "@/services/db";
import { useJobsStore } from "@/services/jobs";
import {
  __resetPipelineForTests,
  addFiles,
  cancelDocument,
  getPages,
  removeDocument,
  reprocessDocument,
  resume,
  setRedactFullPages,
  whenIdle,
} from "@/services/pipeline";
import { createProject, updateProjectSettings } from "@/services/project";

const TEXT_A = "Umowa z dnia 2024-01-15.\fJan Kowalski mieszka w Krakowie.\fKontakt: jan@example.com";

/** Records every status a document's job goes through (jobs store). */
function trackStatuses(): { seen: Map<string, DocStatus[]>; jobs: JobProgress[]; stop: () => void } {
  const seen = new Map<string, DocStatus[]>();
  const jobs: JobProgress[] = [];
  const stop = useJobsStore.subscribe((s) => {
    for (const j of Object.values(s.jobs)) {
      jobs.push(j);
      const list = seen.get(j.docId) ?? [];
      if (list[list.length - 1] !== j.status) list.push(j.status);
      seen.set(j.docId, list);
    }
  });
  return { seen, jobs, stop };
}

beforeEach(async () => {
  await whenIdle();
  __resetPipelineForTests();
  resetFakes();
  useJobsStore.setState({ jobs: {} });
  await clearDb();
});

afterEach(async () => {
  resetFakes();
  await whenIdle();
});

describe("addFiles validation", () => {
  it("accepts PDF and DOCX and rejects unsupported, empty, oversized and duplicate files", async () => {
    const p = await createProject("Case");
    const big = makeFile("big.pdf", "x");
    Object.defineProperty(big, "size", { value: LIMITS.maxPdfBytes + 1 });
    const bigDocx = makeFile("big.docx", "x");
    Object.defineProperty(bigDocx, "size", { value: LIMITS.maxDocxBytes + 1 });
    const res = await addFiles(p.id, [
      makeFile("a.pdf", TEXT_A),
      makeFile("b.docx", "Jan Kowalski\nKrakowie"),
      new File(["MZ..."], "tool.exe"),
      new File([], "empty.pdf"),
      big,
      bigDocx,
      makeFile("copy-of-a.pdf", TEXT_A),
    ]);
    expect(res.accepted).toHaveLength(2);
    const reasons = Object.fromEntries(res.rejected.map((r) => [r.name, r.reason]));
    expect(Object.keys(reasons).sort()).toEqual(["big.docx", "big.pdf", "copy-of-a.pdf", "empty.pdf", "tool.exe"]);
    // Reasons come from documents.checkFile (format sniffing + LIMITS size caps) unchanged.
    expect(reasons["tool.exe"]).toMatch(/Unsupported file type/);
    expect(reasons["empty.pdf"]).toBe("The file is empty.");
    expect(reasons["big.pdf"]).toMatch(/too large.*PDF/);
    expect(reasons["big.docx"]).toMatch(/too large.*DOCX/);
    expect(reasons["copy-of-a.pdf"]).toBe('This file is already in the collection as "a.pdf".');
    await whenIdle();

    const docs = await db.documents.where("projectId").equals(p.id).toArray();
    expect(docs.map((d) => d.format).sort()).toEqual(["docx", "pdf"]);
    expect(docs.every((d) => /^[0-9a-f]{64}$/.test(d.sha256))).toBe(true);
    expect(await db.files.count()).toBe(2);
  });

  it("allows the same file in another collection and rejects unknown projects", async () => {
    const p1 = await createProject("One");
    const p2 = await createProject("Two");
    expect((await addFiles(p1.id, [makeFile("a.pdf", TEXT_A)])).accepted).toHaveLength(1);
    expect((await addFiles(p2.id, [makeFile("a.pdf", TEXT_A)])).accepted).toHaveLength(1);
    await expect(addFiles("nope", [makeFile("a.pdf", TEXT_A)])).rejects.toThrow(/no longer exists/);
    await whenIdle();
  });
});

describe("processing queue", () => {
  it("runs extracting -> detecting -> resolving -> ready and stores content, pages, mentions and stats", async () => {
    const p = await createProject("Case");
    const t = trackStatuses();
    const {
      accepted: [docId],
    } = await addFiles(p.id, [makeFile("a.pdf", TEXT_A)]);
    await whenIdle();
    t.stop();

    expect(t.seen.get(docId)).toEqual(["queued", "extracting", "detecting", "resolving"]);
    const detecting = t.jobs.filter((j) => j.status === "detecting" && j.etaSeconds !== undefined);
    expect(detecting.length).toBeGreaterThan(0);
    expect(detecting[0].pagesPerSecond).toBeGreaterThan(0);
    expect(useJobsStore.getState().jobs[docId]).toBeUndefined();

    const doc = await db.documents.get(docId);
    expect(doc?.status).toBe("ready");
    expect(doc?.progress).toBeUndefined();
    expect(doc?.pageCount).toBe(3);
    expect(doc?.chars).toBe(TEXT_A.length);
    expect(doc?.metadata?.length).toBe(1);
    expect((await db.contents.get(docId))?.text).toBe(TEXT_A);
    expect(await db.pages.where("docId").equals(docId).count()).toBe(3);

    // DATE_TIME is disabled by default: the fake model finds it, the pipeline drops it.
    const mentions = await db.mentions.where("docId").equals(docId).toArray();
    expect(mentions.map((m) => m.label).sort()).toEqual(["EMAIL_ADDRESS", "LOCATION", "PERSON_NAME"]);
    for (const m of mentions) expect(TEXT_A.slice(m.start, m.end)).toBe(m.text);
    expect(doc?.stats).toMatchObject({
      mentions: 3,
      suggested: 0,
      byLabel: { PERSON_NAME: 1, LOCATION: 1, EMAIL_ADDRESS: 1 },
    });

    expect(fx.detectCalls).toHaveLength(1);
    expect(fx.detectCalls[0].segments.map((s) => s.id)).toEqual([`${docId}:0`, `${docId}:1`, `${docId}:2`]);
    // owner: the document's cache rows are released when it is deleted (added for cleanup)
    expect(fx.detectCalls[0].opts).toEqual({
      rules: true,
      suppressNonPersonal: true,
      sensitiveKeywords: true,
      useCache: true,
      owner: docId,
    });
    expect(fx.propagateCalls).toEqual([docId]);
  });

  it("respects detection settings (labels, propagation)", async () => {
    const p = await createProject("Case");
    await updateProjectSettings(p.id, {
      detection: { ...p.settings.detection, enabledLabels: ["DATE_TIME"], propagate: false },
    });
    const {
      accepted: [docId],
    } = await addFiles(p.id, [makeFile("a.pdf", TEXT_A)]);
    await whenIdle();
    const mentions = await db.mentions.where("docId").equals(docId).toArray();
    expect(mentions.map((m) => m.label)).toEqual(["DATE_TIME"]);
    expect(fx.propagateCalls).toEqual([]);
  });

  it("processes documents one at a time, in order", async () => {
    const p = await createProject("Case");
    await addFiles(p.id, [makeFile("1.pdf", "Jan Kowalski"), makeFile("2.docx", "Krakowie"), makeFile("3.pdf", "nic")]);
    await whenIdle();
    expect(fx.ingestCalls).toEqual(["1.pdf", "2.docx", "3.pdf"]);
    const statuses = (await db.documents.toArray()).map((d) => d.status);
    expect(statuses).toEqual(["ready", "ready", "ready"]);
  });

  it("marks a failing document as error with a readable message and continues", async () => {
    const p = await createProject("Case");
    const { accepted } = await addFiles(p.id, [makeFile("bad.pdf", "#BROKEN#"), makeFile("ok.pdf", "Jan Kowalski")]);
    await whenIdle();
    const [bad, ok] = await db.documents.bulkGet(accepted);
    expect(bad?.status).toBe("error");
    expect(bad?.error).toBe("The file is damaged and can't be read.");
    expect(ok?.status).toBe("ready");
  });

  it("skips the model for documents without text", async () => {
    const p = await createProject("Case");
    const {
      accepted: [docId],
    } = await addFiles(p.id, [makeFile("scan.pdf", "   \f  ")]);
    await whenIdle();
    expect((await db.documents.get(docId))?.status).toBe("ready");
    expect(fx.ensureModelCalls).toBe(0);
    expect(fx.detectCalls).toHaveLength(0);
  });
});

describe("cancel / reprocess / remove / resume", () => {
  it("cancels a document while detecting", async () => {
    const p = await createProject("Case");
    const hold = holdDetection();
    const {
      accepted: [docId],
    } = await addFiles(p.id, [makeFile("a.pdf", TEXT_A)]);
    await hold.started;
    expect((await db.documents.get(docId))?.status).toBe("detecting");
    await cancelDocument(docId);
    await whenIdle();
    const doc = await db.documents.get(docId);
    expect(doc?.status).toBe("cancelled");
    expect(fx.cancelCalls).toEqual([fx.detectCalls[0].jobId]);
    expect(await db.mentions.where("docId").equals(docId).count()).toBe(0);
    expect(useJobsStore.getState().jobs[docId]).toBeUndefined();
  });

  it("cancels a queued document without processing it", async () => {
    const p = await createProject("Case");
    const hold = holdDetection();
    const {
      accepted: [first, second],
    } = await addFiles(p.id, [makeFile("1.pdf", "Jan Kowalski"), makeFile("2.pdf", "Krakowie")]);
    await hold.started;
    await cancelDocument(second);
    hold.release();
    await whenIdle();
    expect((await db.documents.get(first))?.status).toBe("ready");
    expect((await db.documents.get(second))?.status).toBe("cancelled");
    expect(fx.ingestCalls).toEqual(["1.pdf"]);
  });

  it("reprocesses a document: clears its mentions and runs it again", async () => {
    const p = await createProject("Case");
    const {
      accepted: [docId],
    } = await addFiles(p.id, [makeFile("a.pdf", TEXT_A)]);
    await whenIdle();
    await reprocessDocument(docId);
    expect(fx.removedDocs).toEqual([docId]);
    await whenIdle();
    expect(fx.ingestCalls).toEqual(["a.pdf", "a.pdf"]);
    expect((await db.documents.get(docId))?.status).toBe("ready");
    expect(await db.mentions.where("docId").equals(docId).count()).toBe(3);
  });

  it("removes a running document and all its data", async () => {
    const p = await createProject("Case");
    const hold = holdDetection();
    const {
      accepted: [docId],
    } = await addFiles(p.id, [makeFile("a.pdf", TEXT_A)]);
    await hold.started;
    await removeDocument(docId);
    await whenIdle();
    expect(await db.documents.get(docId)).toBeUndefined();
    expect(await db.files.get(docId)).toBeUndefined();
    expect(await db.contents.get(docId)).toBeUndefined();
    expect(await db.pages.where("docId").equals(docId).count()).toBe(0);
    expect(await db.mentions.where("docId").equals(docId).count()).toBe(0);
    expect(fx.removedDocs).toContain(docId);
  });

  it("resumes documents interrupted by a reload", async () => {
    const p = await createProject("Case");
    const file = makeFile("a.pdf", TEXT_A);
    for (const [id, status] of [
      ["d1", "detecting"],
      ["d2", "queued"],
      ["d3", "ready"],
    ] as const) {
      await db.documents.add({
        id,
        projectId: p.id,
        name: `${id}.pdf`,
        format: "pdf",
        size: file.size,
        sha256: id,
        addedAt: id === "d1" ? 2 : 1,
        status,
      });
      await db.files.add({ docId: id, blob: file });
    }
    await resume();
    await whenIdle();
    expect(fx.ingestCalls).toEqual(["d2.pdf", "d1.pdf"]);
    expect((await db.documents.get("d1"))?.status).toBe("ready");
    expect((await db.documents.get("d2"))?.status).toBe("ready");
  });
});

describe("document data", () => {
  it("getPages returns an inclusive range, setRedactFullPages normalizes", async () => {
    const p = await createProject("Case");
    const {
      accepted: [docId],
    } = await addFiles(p.id, [makeFile("a.pdf", TEXT_A)]);
    await whenIdle();
    expect((await getPages(docId, 1, 2)).map((x) => x.index)).toEqual([1, 2]);
    expect((await getPages(docId, 0, 0)).map((x) => x.index)).toEqual([0]);
    expect(await getPages(docId, 2, 1)).toEqual([]);
    const page = (await getPages(docId, 1, 1))[0];
    expect(page.geom.charLine).toBeInstanceOf(Int32Array);
    await setRedactFullPages(docId, [2, 0, 2, -1, 1.5]);
    expect((await db.documents.get(docId))?.redactFullPages).toEqual([0, 2]);
  });
});
