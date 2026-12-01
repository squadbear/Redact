// The "Polish label names" output option was removed. Collections saved by older builds may still store
// settings.output.labelNames ({ PERSON_NAME: "OSOBA", ... }): every reader ignores it (exported documents, key file,
// report, previews, mode hints) and the next settings write drops it. Real entity service; only the workers are faked.
import "fake-indexeddb/auto";
import { strFromU8, unzipSync } from "fflate";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearDb, makeFile, resetFakes } from "./services-fakes";

vi.mock("@/services/documents", async () => (await import("./services-fakes")).documentsModule);
vi.mock("@/services/inference", async () => (await import("./services-fakes")).inferenceModule);

import { replacementPreview } from "@/app/features/entities/model";
import { modeHint, samplePreview } from "@/app/features/settings/output-preview";
import { makeSettings, type PseudoSettings } from "@/core/pseudo/policy";
import type { ExportOptions, ProjectRecord } from "@/services/contracts";
import { db } from "@/services/db";
import { exportDocuments } from "@/services/export";
import { __resetPipelineForTests, addFiles, whenIdle } from "@/services/pipeline";
import { createProject, mergeSettings, updateProjectSettings } from "@/services/project";

beforeEach(async () => {
  await whenIdle();
  __resetPipelineForTests();
  resetFakes();
  await clearDb();
});

/** Part of the removed LABEL_NAMES_PL map, as older builds stored it. */
const POLISH = { PERSON_NAME: "OSOBA", LOCATION: "MIEJSCOWOŚĆ", POSTAL_ADDRESS: "ADRES", PERSON_IDENTIFIER: "PESEL" };
const POLISH_TOKEN = /OSOBA|MIEJSCOWO|ADRES|PESEL/;

/** Rewrites the collection the way an older build stored it with "Polish label names" on. */
async function storeLegacy(id: string, output: Partial<PseudoSettings> = {}): Promise<ProjectRecord> {
  const p = (await db.projects.get(id))!;
  const legacy = { ...p, settings: { ...p.settings, output: { ...p.settings.output, ...output, labelNames: POLISH } } };
  await db.projects.put(legacy);
  return legacy;
}

const OPTS: Omit<ExportOptions, "docIds"> = {
  pdfStyle: "replacement",
  docxAcceptRevisions: true,
  docxRemoveComments: true,
  includeText: false,
  includeKey: false,
  includeReport: false,
};

async function exportZip(projectId: string, opts: Partial<ExportOptions> & Pick<ExportOptions, "docIds">) {
  const s = await exportDocuments(projectId, { ...OPTS, ...opts });
  const zip = unzipSync(new Uint8Array(await s.blob.arrayBuffer()));
  return Object.fromEntries(Object.entries(zip).map(([k, v]) => [k, strFromU8(v)]));
}

describe("stored Polish label names (removed option)", () => {
  it("exports, key file and report use the label ids", async () => {
    const p = await createProject("Smith v. Jones");
    const { accepted } = await addFiles(p.id, [makeFile("umowa.pdf", "Jan Kowalski mieszka w Krakowie.")]);
    await whenIdle();
    await storeLegacy(p.id);
    const jan = (await db.entities.where("projectId").equals(p.id).toArray()).find((e) => e.label === "PERSON_NAME")!;
    const city = (await db.entities.where("projectId").equals(p.id).toArray()).find((e) => e.label === "LOCATION")!;

    const files = await exportZip(p.id, {
      docIds: accepted,
      includeText: true,
      includeReport: true,
      includeKey: { format: "json" },
    });
    expect(files["umowa.anon.pdf"]).toContain(`[PERSON_NAME_${jan.index}] mieszka w [LOCATION_${city.index}].`);
    expect(files["umowa.anon.txt"]).toContain(`[PERSON_NAME_${jan.index}]`);
    const key = JSON.parse(files["restoration-key.json"]) as {
      data: { mappings: Array<{ label: string; replacement: string }> };
    };
    expect(key.data.mappings.map((m) => m.replacement).sort()).toEqual(
      [`[LOCATION_${city.index}]`, `[PERSON_NAME_${jan.index}]`].sort(),
    );
    const report = JSON.parse(files["report.json"]) as { settings: { output: Record<string, unknown> } };
    expect(report.settings.output).not.toHaveProperty("labelNames");
    expect(report.settings.output).toMatchObject({ mode: "indexed", labelTemplate: "[{label}]" });
    for (const text of Object.values(files)) expect(text).not.toMatch(POLISH_TOKEN);

    // Label mode (export override, then the collection's own mode).
    const label = await exportZip(p.id, { docIds: accepted, mode: "label", includeKey: { format: "csv" } });
    expect(label["umowa.anon.pdf"]).toContain("[PERSON_NAME] mieszka w [LOCATION].");
    await storeLegacy(p.id, { mode: "label" });
    const own = await exportZip(p.id, { docIds: accepted, includeReport: true });
    expect(own["umowa.anon.pdf"]).toContain("[PERSON_NAME] mieszka w [LOCATION].");
    for (const text of [...Object.values(label), ...Object.values(own)]) expect(text).not.toMatch(POLISH_TOKEN);

    // Reading never rewrote the stored record: only a settings write drops the key.
    expect((await db.projects.get(p.id))!.settings.output).toHaveProperty("labelNames");
  });

  it("previews and mode hints show the label ids", async () => {
    const p = await createProject("Smith v. Jones");
    await addFiles(p.id, [makeFile("umowa.pdf", "Jan Kowalski mieszka w Krakowie.")]);
    await whenIdle();
    const stored = (await storeLegacy(p.id)).settings.output;
    const jan = (await db.entities.where("projectId").equals(p.id).toArray()).find((e) => e.label === "PERSON_NAME")!;
    // Entities tab: makeSettings(project.settings.output); settings dialog: the stored object as is.
    expect(makeSettings(stored)).not.toHaveProperty("labelNames");
    expect(replacementPreview(jan, makeSettings(stored))).toBe(`[PERSON_NAME_${jan.index}]`);
    expect(replacementPreview(jan, makeSettings({ ...stored, mode: "label" }))).toBe("[PERSON_NAME]");
    expect(modeHint("indexed", stored)).toMatch(/^\[PERSON_NAME_1\] — /);
    expect(modeHint("label", stored)).toBe("[PERSON_NAME] — type only");
    expect(samplePreview("indexed", stored)).toBe("[PERSON_NAME_1]");
    expect(samplePreview("label", stored)).toBe("[PERSON_NAME]");
  });

  it("the next settings write drops them", async () => {
    const a = await createProject("A");
    const clean = a.settings.output;
    const legacyA = await storeLegacy(a.id);

    // Pure merge: from the current settings and from a full output object as the settings dialog sends it.
    expect(mergeSettings(legacyA.settings, {}).output).toEqual(clean);
    const fromUi = mergeSettings(legacyA.settings, { output: { ...legacyA.settings.output, mode: "label" } });
    expect(fromUi.output).toEqual({ ...clean, mode: "label" });
    expect(legacyA.settings.output).toHaveProperty("labelNames"); // never mutates `cur`

    // Any settings write, output or not.
    await updateProjectSettings(a.id, { detection: { ...a.settings.detection, rules: false } });
    const afterA = (await db.projects.get(a.id))!.settings;
    expect(afterA.output).toEqual(clean);
    expect(afterA.output).not.toHaveProperty("labelNames");
    expect(afterA.detection.rules).toBe(false);

    const b = await createProject("B");
    const legacyB = await storeLegacy(b.id);
    await updateProjectSettings(b.id, { output: { ...legacyB.settings.output, mode: "redact" } });
    const afterB = (await db.projects.get(b.id))!.settings.output;
    expect(afterB).toEqual({ ...clean, mode: "redact" });
    expect(afterB).not.toHaveProperty("labelNames");
  });
});
