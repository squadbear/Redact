import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearDb } from "./services-fakes";

vi.mock("@/services/documents", async () => (await import("./services-fakes")).documentsModule);
vi.mock("@/services/inference", async () => (await import("./services-fakes")).inferenceModule);
vi.mock("@/services/entities", async () => (await import("./services-fakes")).entitiesModule);

import { DEFAULT_SETTINGS } from "@/core/pseudo/policy";
import { PII_LABELS } from "@/core/types";
import type { ProjectSettings } from "@/services/contracts";
import { db } from "@/services/db";
import {
  createProject,
  DEFAULT_PROJECT_NAME,
  deleteProject,
  ensureDefaultProject,
  mergeSettings,
  renameProject,
  updateProjectSettings,
} from "@/services/project";

beforeEach(clearDb);

describe("projects", () => {
  it("creates a project with default settings and a random secret", async () => {
    const p = await createProject("  Sprawa   Kowalski ");
    expect(p.name).toBe("Sprawa Kowalski");
    expect(p.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(p.allowList).toEqual([]);
    const d = p.settings.detection;
    expect(d.enabledLabels).toHaveLength(PII_LABELS.length - 3);
    expect(d.enabledLabels).not.toContain("DATE_TIME");
    expect(d.enabledLabels).not.toContain("FINANCIAL_AMOUNT");
    expect(d.enabledLabels).not.toContain("PERSON_ROLE_OR_TITLE");
    expect(d.enabledLabels).toContain("HEALTH_DATA");
    expect([d.rules, d.suppressNonPersonal, d.propagate, d.inflectionAware, d.flagSensitiveKeywords]).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(p.settings.output).toEqual(DEFAULT_SETTINGS);
    expect(p.settings.output.mode).toBe("indexed"); // consistent "[PERSON_NAME_1]" tokens by default
    expect(p.settings.output.perLabel).not.toBe(DEFAULT_SETTINGS.perLabel);
    expect(p.settings.pseudonymLocale).toBe("pl");
    expect((await createProject("Other")).secret).not.toBe(p.secret);
    expect(await db.projects.get(p.id)).toEqual(p);
  });

  it("validates names and renames", async () => {
    await expect(createProject("   ")).rejects.toThrow(/empty/);
    const p = await createProject("A");
    await renameProject(p.id, " B ");
    expect((await db.projects.get(p.id))?.name).toBe("B");
    await expect(renameProject("missing", "C")).rejects.toThrow(/no longer exists/);
  });

  it("creates the default project only once, even when called concurrently", async () => {
    const [a, b] = await Promise.all([ensureDefaultProject(), ensureDefaultProject()]);
    expect(a?.name).toBe(DEFAULT_PROJECT_NAME);
    expect(b?.id).toBe(a?.id);
    expect(await ensureDefaultProject()).toBeUndefined();
    expect(await db.projects.count()).toBe(1);
  });
});

describe("settings merge", () => {
  it("deep-merges nested patches without mutating the current settings", async () => {
    const p = await createProject("A");
    const before = structuredClone(p.settings);
    const patch = {
      detection: { propagate: false },
      output: { mode: "redact", redact: { char: "#" }, dates: { shift: true } },
    } as unknown as Partial<ProjectSettings>;
    const merged = mergeSettings(p.settings, patch);
    expect(p.settings).toEqual(before);
    expect(merged.detection.propagate).toBe(false);
    expect(merged.detection.rules).toBe(true);
    expect(merged.detection.enabledLabels).toEqual(before.detection.enabledLabels);
    expect(merged.output.mode).toBe("redact");
    expect(merged.output.redact).toEqual({ ...before.output.redact, char: "#" });
    expect(merged.output.dates).toEqual({ ...before.output.dates, shift: true });
    expect(merged.output.perLabel).toEqual(before.output.perLabel);
  });

  it("replaces per-label maps so overrides can be removed, and drops unknown labels", () => {
    const base = mergeSettings(
      {
        detection: {
          enabledLabels: ["PERSON_NAME"],
          rules: true,
          suppressNonPersonal: true,
          propagate: true,
          inflectionAware: true,
          flagSensitiveKeywords: true,
        },
        output: structuredClone(DEFAULT_SETTINGS),
        pseudonymLocale: "pl",
      },
      {},
    );
    const merged = mergeSettings(base, {
      output: { ...base.output, perLabel: { FINANCIAL_AMOUNT: "keep" } },
      detection: { ...base.detection, enabledLabels: ["PERSON_NAME", "NOT_A_LABEL", "PERSON_NAME"] as never },
      pseudonymLocale: "de",
    });
    expect(merged.output.perLabel).toEqual({ FINANCIAL_AMOUNT: "keep" });
    expect(merged.detection.enabledLabels).toEqual(["PERSON_NAME"]);
    expect(merged.pseudonymLocale).toBe("de");
  });

  it("persists updates", async () => {
    const p = await createProject("A");
    await updateProjectSettings(p.id, { pseudonymLocale: "en" });
    const after = await db.projects.get(p.id);
    expect(after?.settings.pseudonymLocale).toBe("en");
    expect(after?.updatedAt).toBeGreaterThanOrEqual(p.updatedAt);
    await expect(updateProjectSettings("missing", {})).rejects.toThrow(/no longer exists/);
  });
});

describe("cascade delete", () => {
  async function seed(projectId: string, docId: string) {
    await db.documents.add({
      id: docId,
      projectId,
      name: `${docId}.pdf`,
      format: "pdf",
      size: 1,
      sha256: docId,
      addedAt: 1,
      status: "ready",
    });
    await db.files.add({ docId, blob: new Blob(["x"]) });
    await db.contents.add({ docId, text: "Jan Kowalski", segments: [{ index: 0, start: 0, end: 12 }] });
    await db.pages.bulkAdd(
      [0, 1].map((index) => ({
        docId,
        index,
        start: 0,
        end: 12,
        box: [0, 0, 1, 1] as [number, number, number, number],
        rotate: 0,
        needsOcr: false,
        imageCoverage: 0,
        geom: { charLine: new Int32Array(12), charU: new Float32Array(24), lines: new Float32Array(6) },
      })),
    );
    await db.mentions.add({
      id: `${docId}-m`,
      projectId,
      docId,
      start: 0,
      end: 12,
      label: "PERSON_NAME",
      text: "Jan Kowalski",
      source: "model",
      status: "auto",
      entityId: `${projectId}-e`,
      createdAt: 1,
    });
    await db.entities.put({
      id: `${projectId}-e`,
      projectId,
      label: "PERSON_NAME",
      canonical: "Jan Kowalski",
      variants: [],
      pseudonym: "Adam Nowak",
      index: 1,
      mentionCount: 1,
      docCount: 1,
    });
    await db.resolvers.put({ projectId, resolver: {}, registry: {}, updatedAt: 1 });
  }

  it("deletes the project with all documents, files, contents, pages, mentions, entities and resolver state", async () => {
    const a = await createProject("A");
    const b = await createProject("B");
    await seed(a.id, "a1");
    await seed(a.id, "a2");
    await seed(b.id, "b1");
    await deleteProject(a.id);
    expect(await db.projects.get(a.id)).toBeUndefined();
    expect(await db.documents.toCollection().primaryKeys()).toEqual(["b1"]);
    expect(await db.files.toCollection().primaryKeys()).toEqual(["b1"]);
    expect(await db.contents.toCollection().primaryKeys()).toEqual(["b1"]);
    expect((await db.pages.toArray()).map((p) => p.docId)).toEqual(["b1", "b1"]);
    expect((await db.mentions.toArray()).map((m) => m.docId)).toEqual(["b1"]);
    expect((await db.entities.toArray()).map((e) => e.projectId)).toEqual([b.id]);
    expect(await db.resolvers.toCollection().primaryKeys()).toEqual([b.id]);
  });
});
