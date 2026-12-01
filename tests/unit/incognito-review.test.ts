// Migration, exported restoration keys and incognito scan handling.
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { strFromU8, unzipSync } from "fflate";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearDb, makeFile, resetFakes } from "./services-fakes";

// Real entity service (tokens and restoration key); only the workers are faked.
vi.mock("@/services/documents", async () => (await import("./services-fakes")).documentsModule);
vi.mock("@/services/inference", async () => (await import("./services-fakes")).inferenceModule);

import { quickDownloadPlan } from "@/app/features/incognito/quick-export";
import type { DocumentRecord, ExportOptions } from "@/services/contracts";
import { PseudoanoDB } from "@/services/db";
import { exportDocuments } from "@/services/export";
import { __resetPipelineForTests, addFiles, whenIdle } from "@/services/pipeline";
import { createProject, defaultProjectSettings } from "@/services/project";

beforeEach(async () => {
  await whenIdle();
  __resetPipelineForTests();
  resetFakes();
  await clearDb();
});

// ------------------------------------------------------------------------------------------------ 1. migration

const V2 = {
  projects: "id, updatedAt",
  documents: "id, projectId, [projectId+addedAt], status, [projectId+sha256]",
  files: "docId",
  contents: "docId",
  pages: "[docId+index], docId",
  mentions: "id, projectId, docId, entityId, [docId+start], [projectId+status]",
  entities: "id, projectId, [projectId+label]",
  resolvers: "projectId",
};

describe("migration of saved output settings", () => {
  it("converts custom replacements to numbered tokens and keeps existing entity indices and other overrides", async () => {
    const name = "pseudoano-review-migration-" + Math.random().toString(36).slice(2);
    const old = new Dexie(name);
    old.version(1).stores({ ...V2, documents: "id, projectId, [projectId+addedAt], status" });
    old.version(2).stores({ documents: V2.documents });
    await old.open();
    const project = {
      id: "edited",
      name: "Sprawa",
      createdAt: 1,
      updatedAt: 1,
      secret: "s",
      allowList: [],
      settings: {
        ...defaultProjectSettings(),
        pseudonymLocale: "pl",
        output: {
          ...defaultProjectSettings().output,
          mode: "pseudonym",
          dates: { shift: true },
          perLabel: { PERSON_NAME: "pseudonym", EMAIL_ADDRESS: "redact" },
        },
      },
    };
    // Earlier builds also stored manually assigned substitutes with the entity.
    const entity = {
      id: "e1",
      projectId: "edited",
      label: "PERSON_NAME",
      canonical: "Jan Kowalski",
      variants: ["jan kowalski"],
      pseudonym: "Adam Nowak",
      pseudonymLocked: true,
      index: 1,
      mentionCount: 3,
      docCount: 1,
    };
    await old.table("projects").add(project);
    await old.table("entities").add(entity);
    await old
      .table("resolvers")
      .add({ projectId: project.id, resolver: {}, registry: { weak: ["example"] }, updatedAt: 1 });
    old.close();

    const upgraded = new PseudoanoDB(name);
    await upgraded.open();
    const p = await upgraded.projects.get("edited");
    expect(p!.settings.output.mode).toBe("indexed");
    expect(p!.settings.output.perLabel).toMatchObject({
      DATE_TIME: "label",
      HEALTH_DATA: "label",
      PERSON_NAME: "indexed",
      EMAIL_ADDRESS: "redact",
    });
    expect(p!.settings).not.toHaveProperty("pseudonymLocale");
    expect((await upgraded.entities.get("e1"))?.index).toBe(1);
    expect((await upgraded.resolvers.get(project.id))?.weak).toEqual(["example"]);
    await upgraded.delete();
  });
});

// ------------------------------------------------------------------------------------------------ 2. key file

const OPTS: Omit<ExportOptions, "docIds"> = {
  pdfStyle: "replacement",
  docxAcceptRevisions: true,
  docxRemoveComments: true,
  includeText: false,
  includeKey: false,
  includeReport: false,
};

describe("export key file vs. the export's mode override", () => {
  it("maps originals to the replacements actually written into the exported documents", async () => {
    const p = await createProject("Smith v. Jones");
    expect(p.settings.output.mode).toBe("indexed"); // new default
    const { accepted } = await addFiles(p.id, [
      makeFile("umowa.pdf", "Jan Kowalski mieszka w Krakowie. Jan Kowalski podpisał."),
    ]);
    await whenIdle();

    // Override the collection’s numbered tokens for this export.
    const s = await exportDocuments(p.id, {
      ...OPTS,
      docIds: accepted,
      mode: "label",
      includeKey: { format: "json" },
    });
    const zip = unzipSync(new Uint8Array(await s.blob.arrayBuffer()));
    const exported = strFromU8(zip["umowa.anon.pdf"]);
    const key = JSON.parse(strFromU8(zip["restoration-key.json"])) as {
      data: { mappings: Array<{ original: string; replacement: string }> };
    };
    const jan = key.data.mappings.find((m) => m.original === "Jan Kowalski");
    expect(jan).toBeTruthy();
    expect(exported).not.toContain("Jan Kowalski");
    expect(exported).toContain(jan!.replacement);
    expect(key.data).toMatchObject({ mode: "label" });
  });

  it("CSV key too, and without an override the collection's own mode", async () => {
    const p = await createProject("Sprawa Nowak");
    const { accepted } = await addFiles(p.id, [
      makeFile("pismo.pdf", "Jan Kowalski mieszka w Krakowie. Jan Kowalski podpisał."),
    ]);
    await whenIdle();
    const csvRow = (csv: string) =>
      csv
        .split("\r\n")
        .find((l) => l.startsWith("Jan Kowalski,"))!
        .split(",");

    const s = await exportDocuments(p.id, {
      ...OPTS,
      docIds: accepted,
      mode: "label",
      includeKey: { format: "csv" },
    });
    const zip = unzipSync(new Uint8Array(await s.blob.arrayBuffer()));
    const exported = strFromU8(zip["pismo.anon.pdf"]);
    const [, replacement] = csvRow(strFromU8(zip["restoration-key.csv"]).replace(/^\uFEFF/, ""));
    expect(replacement).toBe("[PERSON_NAME]");
    expect(exported).toContain(replacement);

    const own = await exportDocuments(p.id, { ...OPTS, docIds: accepted, includeKey: { format: "csv" } });
    const ownZip = unzipSync(new Uint8Array(await own.blob.arrayBuffer()));
    const [, indexed] = csvRow(strFromU8(ownZip["restoration-key.csv"]).replace(/^\uFEFF/, ""));
    expect(indexed).toBe("[PERSON_NAME_1]");
    expect(strFromU8(ownZip["pismo.anon.pdf"])).toContain("[PERSON_NAME_1]");
  });
});

// ------------------------------------------------------------------------------------------------ 3. scanned pages

describe("incognito quick download vs. scanned PDF pages", () => {
  it("does not offer a silent one-click 'Download redacted' while a scanned page is neither blacked out nor flagged", () => {
    const doc: DocumentRecord = {
      id: "d1",
      projectId: "p1",
      name: "skan.pdf",
      format: "pdf",
      size: 1,
      sha256: "x",
      addedAt: 1,
      status: "ready",
      pageCount: 3,
      needsOcrPages: [1],
    };
    const plan = quickDownloadPlan([doc], "redact");
    // Was: { state: "ready", hint: "Text removed for good, black boxes, metadata scrubbed" } — page 2 (an image with
    // personal data) was exported untouched. Now the plan asks first ("attention") and names the scanned page.
    const blackedOut = (doc.redactFullPages ?? []).includes(1);
    expect(blackedOut || plan.state !== "ready" || /scann|text layer|image/i.test(plan.hint)).toBe(true);
    expect(plan).toMatchObject({ state: "attention", issues: [{ kind: "scanned", pages: [1] }] });
    expect(plan.hint).toMatch(/scanned page 2/i);
  });
});
