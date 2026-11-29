import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { fx, holdDetection, makeFile } from "./services-fakes";

vi.mock("@/services/documents", async () => (await import("./services-fakes")).documentsModule);
vi.mock("@/services/inference", async () => (await import("./services-fakes")).inferenceModule);
vi.mock("@/services/entities", async () => (await import("./services-fakes")).entitiesModule);

import { db } from "@/services/db";
import { DEFAULT_PROJECT_NAME, services, whenIdle } from "@/services/index";

const API_METHODS = [
  "createProject",
  "renameProject",
  "deleteProject",
  "updateProjectSettings",
  "addFiles",
  "removeDocument",
  "reprocessDocument",
  "cancelDocument",
  "setRedactFullPages",
  "getFileBytes",
  "getContent",
  "getPages",
  "loadModel",
  "unloadModel",
  "markText",
  "markMany",
  "setMentionStatus",
  "setMentionLabel",
  "rejectEverywhere",
  "assignMention",
  "splitMention",
  "mergeEntities",
  "setEntityIgnored",
  "setPseudonym",
  "search",
  "findMore",
  "previewReplacements",
  "exportDocuments",
  "restoreAgentReply",
  "restoreReplyWithKey",
  "exportKey",
  "importKey",
  "storageEstimate",
  "requestPersistence",
  "clearInferenceCache",
] as const;

async function eventually(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("condition not met");
}

describe("services index", () => {
  it("creates the default collection on first import and implements every ServicesApi method", async () => {
    await eventually(async () => (await db.projects.count()) === 1);
    expect((await db.projects.toArray())[0].name).toBe(DEFAULT_PROJECT_NAME);
    for (const m of API_METHODS) expect(typeof services[m]).toBe("function");
  });

  it("round-trips a document through the API", async () => {
    const p = await services.createProject("Case");
    const {
      accepted: [docId],
    } = await services.addFiles(p.id, [makeFile("a.pdf", "Jan Kowalski\fKrakowie")]);
    await whenIdle();
    expect(new TextDecoder().decode(await services.getFileBytes(docId))).toContain("Jan Kowalski");
    expect((await services.getContent(docId))?.text).toBe("Jan Kowalski\fKrakowie");
    expect((await services.previewReplacements(docId)).map((r) => r.replacement)).toEqual([
      "[PERSON_NAME]",
      "[LOCATION]",
    ]);
    expect((await db.documents.get(docId))?.stats).toMatchObject({
      mentions: 2,
      byLabel: { PERSON_NAME: 1, LOCATION: 1 },
    });
    expect((await services.markText({ docId, start: 0, end: 3, label: "PERSON_NAME" })).source).toBe("manual");
  });

  it("deleteProject stops the project's running document before deleting", async () => {
    const p = await services.createProject("To delete");
    const hold = holdDetection();
    const {
      accepted: [docId],
    } = await services.addFiles(p.id, [makeFile("a.pdf", "Jan Kowalski")]);
    await hold.started;
    await services.deleteProject(p.id);
    await whenIdle();
    expect(fx.cancelCalls).toHaveLength(1);
    expect(fx.droppedProjects).toEqual([p.id]);
    expect(await db.projects.get(p.id)).toBeUndefined();
    expect(await db.documents.get(docId)).toBeUndefined();
    expect(await db.files.get(docId)).toBeUndefined();
  });

  it("storage helpers degrade gracefully without navigator.storage", async () => {
    const est = await services.storageEstimate();
    expect(est).toEqual(
      expect.objectContaining({ usage: expect.any(Number), quota: expect.any(Number), persisted: expect.any(Boolean) }),
    );
    expect(typeof (await services.requestPersistence())).toBe("boolean");
  });
});
