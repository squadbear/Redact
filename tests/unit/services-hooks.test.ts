// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearDb } from "./services-fakes";

vi.mock("@/services/documents", async () => (await import("./services-fakes")).documentsModule);
vi.mock("@/services/inference", async () => (await import("./services-fakes")).inferenceModule);
vi.mock("@/services/entities", async () => (await import("./services-fakes")).entitiesModule);

import type { MentionRecord } from "@/services/contracts";
import { db } from "@/services/db";
import {
  useDocuments,
  useEntities,
  useJobs,
  useMentions,
  useModelState,
  useProjectMentions,
  useProjects,
  useReplacements,
} from "@/services/hooks";
import { setJob, useJobsStore } from "@/services/jobs";
import { createProject } from "@/services/project";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;

/** Renders `use()` in a component and returns a getter for its latest value. */
async function renderHook<T>(use: () => T): Promise<() => T> {
  let value!: T;
  const C = () => {
    value = use();
    return null;
  };
  const el = document.createElement("div");
  root = createRoot(el);
  await act(async () => {
    root!.render(createElement(C));
  });
  return () => value;
}

/** Waits until liveQuery has delivered a value matching `ok`. */
async function until<T>(get: () => T, ok: (v: T) => boolean): Promise<T> {
  for (let i = 0; i < 500; i++) {
    if (ok(get())) return get();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  throw new Error(`condition not met; last value: ${JSON.stringify(get())}`);
}

function mention(id: string, docId: string, start: number, status: MentionRecord["status"] = "auto"): MentionRecord {
  return {
    id,
    projectId: "p",
    docId,
    start,
    end: start + 3,
    label: "PERSON_NAME",
    text: "Jan",
    source: "model",
    status,
    entityId: "e1",
    createdAt: 1,
  };
}

beforeEach(clearDb);
afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = undefined;
});

describe("hooks", () => {
  it("useProjects / useDocuments react to database changes", async () => {
    const getProjects = await renderHook(() => useProjects());
    await until(getProjects, (v) => Array.isArray(v) && v.length === 0);
    const p = await createProject("A");
    expect((await until(getProjects, (v) => v?.length === 1))?.[0].id).toBe(p.id);
    await act(async () => {
      root!.unmount();
    });

    const getDocs = await renderHook(() => useDocuments(p.id));
    await until(getDocs, (v) => v?.length === 0);
    await db.documents.bulkAdd([
      { id: "d2", projectId: p.id, name: "2.pdf", format: "pdf", size: 1, sha256: "2", addedAt: 2, status: "queued" },
      { id: "d1", projectId: p.id, name: "1.pdf", format: "pdf", size: 1, sha256: "1", addedAt: 1, status: "ready" },
      { id: "x", projectId: "other", name: "x.pdf", format: "pdf", size: 1, sha256: "x", addedAt: 0, status: "ready" },
    ]);
    expect((await until(getDocs, (v) => v?.length === 2))?.map((d) => d.id)).toEqual(["d1", "d2"]);
  });

  it("useMentions is ordered by offset and scoped to the document", async () => {
    await db.mentions.bulkAdd([mention("b", "d1", 10), mention("a", "d1", 2), mention("c", "d2", 0)]);
    const get = await renderHook(() => useMentions("d1"));
    expect((await until(get, (v) => v?.length === 2))?.map((m) => m.id)).toEqual(["a", "b"]);
    await db.mentions.add(mention("z", "d1", 0));
    expect((await until(get, (v) => v?.length === 3))?.map((m) => m.id)).toEqual(["z", "a", "b"]);
  });

  it("useProjectMentions filters by entity, useEntities sorts by label then index", async () => {
    await db.mentions.bulkAdd([
      mention("a", "d2", 5),
      mention("b", "d1", 9),
      { ...mention("c", "d1", 1), entityId: "e2" },
    ]);
    const base = { projectId: "p", canonical: "x", variants: [], pseudonym: "y", mentionCount: 1, docCount: 1 };
    await db.entities.bulkAdd([
      { ...base, id: "e3", label: "PERSON_NAME", index: 2 },
      { ...base, id: "e1", label: "PERSON_NAME", index: 1 },
      { ...base, id: "e2", label: "LOCATION", index: 1 },
    ]);
    const getM = await renderHook(() => useProjectMentions("p", "e1"));
    expect((await until(getM, (v) => v?.length === 2))?.map((m) => m.id)).toEqual(["b", "a"]);
    await act(async () => {
      root!.unmount();
    });
    const getE = await renderHook(() => useEntities("p"));
    expect((await until(getE, (v) => v?.length === 3))?.map((e) => e.id)).toEqual(["e2", "e1", "e3"]);
  });

  it("useReplacements recomputes when mentions change", async () => {
    const p = await createProject("A");
    await db.documents.add({
      id: "d1",
      projectId: p.id,
      name: "1.pdf",
      format: "pdf",
      size: 1,
      sha256: "1",
      addedAt: 1,
      status: "ready",
    });
    await db.mentions.add({ ...mention("a", "d1", 0), projectId: p.id });
    const get = await renderHook(() => useReplacements("d1"));
    expect((await until(get, (v) => v?.length === 1))?.[0]).toMatchObject({
      mentionId: "a",
      replacement: "[PERSON_NAME]",
    });
    await db.mentions.update("a", { status: "rejected" });
    await until(get, (v) => v?.length === 0);
  });

  it("useJobs and useModelState", async () => {
    useJobsStore.setState({ jobs: {} });
    const get = await renderHook(() => ({ jobs: useJobs(), model: useModelState() }));
    expect(get().model.status).toBe("ready");
    await act(async () => {
      setJob({ docId: "d1", status: "detecting", done: 1, total: 4 });
    });
    expect(get().jobs.d1).toEqual({ docId: "d1", status: "detecting", done: 1, total: 4 });
  });
});
