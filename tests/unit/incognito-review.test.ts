// Regressions found in review of the "indexed by default" + incognito change:
//   1. DB v3 migration must keep "pseudonym" for collections whose users edited / locked realistic pseudonyms (only
//      settings.output used to be compared with the old default).
//   2. The export key file follows the export's mode override: "Export → Output mode: Pseudonym + key file" on an
//      Indexed collection must map originals to the pseudonyms written into the documents (JSON and CSV).
//   3. Incognito quick download of a PDF with a scanned page (no text layer, not blacked out) is not a silent
//      one-click "Download redacted" (repro in a real browser: edge-02-zeskanowana-strona-pl.pdf).
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { strFromU8, unzipSync } from "fflate";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearDb, makeFile, resetFakes } from "./services-fakes";

// Real entity service (pseudonyms, key file); only the workers are faked.
vi.mock("@/services/documents", async () => (await import("./services-fakes")).documentsModule);
vi.mock("@/services/inference", async () => (await import("./services-fakes")).inferenceModule);

import { quickDownloadPlan } from "@/app/features/incognito/quick-export";
import type { DocumentRecord, EntityRecord, ExportOptions, ProjectRecord } from "@/services/contracts";
import { LEGACY_DEFAULT_OUTPUT_V2, PseudoanoDB } from "@/services/db";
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

describe("DB v3 migration vs. collections that rely on realistic pseudonyms", () => {
  it("keeps 'pseudonym' for a collection whose user locked / edited an entity's pseudonym", async () => {
    const name = "pseudoano-review-migration-" + Math.random().toString(36).slice(2);
    const old = new Dexie(name);
    old.version(1).stores({ ...V2, documents: "id, projectId, [projectId+addedAt], status" });
    old.version(2).stores({ documents: V2.documents });
    await old.open();
    const project: ProjectRecord = {
      id: "edited",
      name: "Sprawa",
      createdAt: 1,
      updatedAt: 1,
      secret: "s",
      allowList: [],
      // Output settings never touched (still the pre-v3 default) ...
      settings: { ...defaultProjectSettings(), output: structuredClone(LEGACY_DEFAULT_OUTPUT_V2) },
    };
    // ... but the user typed and locked a pseudonym in the entity panel (only used in "pseudonym" mode).
    const entity: EntityRecord = {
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
    old.close();

    const upgraded = new PseudoanoDB(name);
    await upgraded.open();
    const p = await upgraded.projects.get("edited");
    upgraded.close();
    // Was "indexed": exports then showed "[PERSON_NAME_1]" instead of the locked "Adam Nowak", without notice.
    expect(p!.settings.output.mode).toBe("pseudonym");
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
    const p = await createProject("Sprawa Kowalski");
    expect(p.settings.output.mode).toBe("indexed"); // new default
    const { accepted } = await addFiles(p.id, [
      makeFile("umowa.pdf", "Jan Kowalski mieszka w Krakowie. Jan Kowalski podpisał."),
    ]);
    await whenIdle();

    // Export dialog: Output mode "Pseudonym" + JSON key file (the smoke test's path).
    const s = await exportDocuments(p.id, {
      ...OPTS,
      docIds: accepted,
      mode: "pseudonym",
      includeKey: { format: "json" },
    });
    const zip = unzipSync(new Uint8Array(await s.blob.arrayBuffer()));
    const exported = strFromU8(zip["umowa.anon.pdf"]);
    const key = JSON.parse(strFromU8(zip["pseudonymization-key.json"])) as {
      data: { mappings: Array<{ original: string; replacement: string }> };
    };
    const jan = key.data.mappings.find((m) => m.original === "Jan Kowalski");
    expect(jan).toBeTruthy();
    expect(exported).not.toContain("Jan Kowalski");
    // Was: the key said "[PERSON_NAME_1]" while the document contained the realistic pseudonym.
    expect(exported).toContain(jan!.replacement);
    expect(key.data).toMatchObject({ mode: "pseudonym" });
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
      mode: "pseudonym",
      includeKey: { format: "csv" },
    });
    const zip = unzipSync(new Uint8Array(await s.blob.arrayBuffer()));
    const exported = strFromU8(zip["pismo.anon.pdf"]);
    const [, replacement] = csvRow(strFromU8(zip["pseudonymization-key.csv"]).replace(/^\uFEFF/, ""));
    expect(replacement).not.toMatch(/^\[/);
    expect(exported).toContain(replacement);

    const own = await exportDocuments(p.id, { ...OPTS, docIds: accepted, includeKey: { format: "csv" } });
    const ownZip = unzipSync(new Uint8Array(await own.blob.arrayBuffer()));
    const [, indexed] = csvRow(strFromU8(ownZip["pseudonymization-key.csv"]).replace(/^\uFEFF/, ""));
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
