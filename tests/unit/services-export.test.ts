import "fake-indexeddb/auto";
import { strFromU8, unzipSync } from "fflate";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearDb, fx, makeFile, resetFakes } from "./services-fakes";

vi.mock("@/services/documents", async () => (await import("./services-fakes")).documentsModule);
vi.mock("@/services/inference", async () => (await import("./services-fakes")).inferenceModule);
vi.mock("@/services/entities", async () => (await import("./services-fakes")).entitiesModule);

import type { ExportOptions } from "@/services/contracts";
import { db } from "@/services/db";
import { applyToText, baseName, buildKeyCsv, csvField, exportDocuments, zipFileName } from "@/services/export";
import { __resetPipelineForTests, addFiles, whenIdle } from "@/services/pipeline";
import { createProject } from "@/services/project";
import { decrypt } from "@/services/vault";

const PDF_TEXT = "Umowa z dnia 2024-01-15.\fJan Kowalski mieszka w Krakowie.";
const DOCX_TEXT = "Pan Jan Kowalski\nE-mail: jan@example.com";

const OPTS: Omit<ExportOptions, "docIds"> = {
  pdfStyle: "replacement",
  docxAcceptRevisions: true,
  docxRemoveComments: true,
  includeText: false,
  includeKey: false,
  includeReport: false,
};

async function setup() {
  const p = await createProject("Smith v. Jones");
  const { accepted } = await addFiles(p.id, [makeFile("umowa.pdf", PDF_TEXT), makeFile("pismo.docx", DOCX_TEXT)]);
  await whenIdle();
  return { p, accepted };
}

function unzip(blob: Blob): Promise<Record<string, string>> {
  return blob.arrayBuffer().then((b) => {
    const files = unzipSync(new Uint8Array(b));
    return Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strFromU8(v)]));
  });
}

beforeEach(async () => {
  await whenIdle();
  __resetPipelineForTests();
  resetFakes();
  await clearDb();
});

describe("exportDocuments", () => {
  it("writes anonymized documents, text, report and key into one zip", async () => {
    const { p, accepted } = await setup();
    const progress: Array<[number, number]> = [];
    const summary = await exportDocuments(
      p.id,
      {
        ...OPTS,
        docIds: accepted,
        includeText: true,
        includeReport: true,
        includeKey: { format: "json" },
      },
      (d, t) => progress.push([d, t]),
    );

    expect(summary.fileName).toMatch(/^anonymized-\d{8}-\d{4}\.zip$/);
    expect(summary.documents.map((d) => [d.name, d.ok, d.leaked])).toEqual([
      ["umowa.pdf", true, 0],
      ["pismo.docx", true, 0],
    ]);
    expect(progress).toEqual([
      [0, 2],
      [1, 2],
      [2, 2],
    ]);

    const files = await unzip(summary.blob);
    expect(Object.keys(files).sort()).toEqual([
      "pismo.anon.docx",
      "pismo.anon.txt",
      "pseudonymization-key.json",
      "report.csv",
      "report.json",
      "umowa.anon.pdf",
      "umowa.anon.txt",
    ]);
    // DATE_TIME has mode "keep" in the fake replacements and must stay; the rest is replaced.
    expect(files["umowa.anon.pdf"]).toBe("EXPORTED pdf\nUmowa z dnia 2024-01-15.\f[PERSON_NAME] mieszka w [LOCATION].");
    expect(files["umowa.anon.txt"]).toBe("Umowa z dnia 2024-01-15.\n\n[PERSON_NAME] mieszka w [LOCATION].");
    expect(files["pismo.anon.docx"]).toBe("EXPORTED docx\nPan [PERSON_NAME]\nE-mail: [EMAIL_ADDRESS]");

    const [pdfReq, docxReq] = fx.exportRequests;
    expect(pdfReq.pdf?.style).toBe("replacement");
    expect(pdfReq.pdf?.pages.map((x) => x.index)).toEqual([0, 1]);
    expect(pdfReq.pdf?.pages[1].geom.charLine).toBeInstanceOf(Int32Array);
    expect(pdfReq.scrubMetadata).toBe(true);
    expect(pdfReq.replacements.map((r) => r.label)).toEqual(["PERSON_NAME", "LOCATION"]);
    expect(docxReq.docx).toEqual({ acceptRevisions: true, removeComments: true });

    const report = JSON.parse(files["report.json"]);
    expect(report.totals).toMatchObject({ documents: 2, ok: 2, failed: 0, replaced: 4, leaked: 0 });
    expect(report.totals.byLabel).toEqual({ PERSON_NAME: 2, LOCATION: 1, EMAIL_ADDRESS: 1 });
    expect(report.model).toMatchObject({ backend: "webgpu", variant: "fp16" });
    expect(report.settings.key).toEqual({ format: "json", encrypted: false });
    for (const name of ["report.json", "report.csv"]) {
      expect(files[name]).not.toContain("Kowalski");
      expect(files[name]).not.toContain("jan@example.com");
      expect(files[name]).not.toContain("Krakowie");
    }
    // (strFromU8 drops the UTF-8 BOM that Excel needs; it is checked on the raw bytes below.)
    expect(files["report.csv"].split("\r\n")[0]).toBe(
      "file,format,pages,status,error,replaced,areas,leaked,warnings,EMAIL_ADDRESS,LOCATION,PERSON_NAME",
    );
    const raw = unzipSync(new Uint8Array(await summary.blob.arrayBuffer()))["report.csv"];
    expect([...raw.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(JSON.parse(files["pseudonymization-key.json"]).data.secret).toBe(p.secret);
  });

  it("applies the mode override and reports per-document failures", async () => {
    const { p, accepted } = await setup();
    fx.exportFail.add("pismo");
    fx.exportFail.add("E-mail");
    const summary = await exportDocuments(p.id, { ...OPTS, docIds: [...accepted, "missing"], mode: "redact" });
    expect(summary.documents.map((d) => d.ok)).toEqual([true, false, false]);
    expect(summary.documents[1].error).toBe("Export engine failed");
    expect(summary.documents[2].error).toMatch(/not in this collection/);
    const files = await unzip(summary.blob);
    expect(Object.keys(files)).toEqual(["umowa.anon.pdf"]);
    expect(files["umowa.anon.pdf"]).toContain("████████████ mieszka w ████████.");
  });

  it("skips documents that are not ready and throws when nothing could be exported", async () => {
    const p = await createProject("A");
    await db.documents.add({
      id: "q",
      projectId: p.id,
      name: "q.pdf",
      format: "pdf",
      size: 1,
      sha256: "q",
      addedAt: 1,
      status: "queued",
    });
    await expect(exportDocuments(p.id, { ...OPTS, docIds: ["q"] })).rejects.toThrow(/hasn't finished processing/);
    await expect(exportDocuments(p.id, { ...OPTS, docIds: [] })).rejects.toThrow(/at least one/);
  });

  it("exports Markdown as Markdown and text as .txt, without a second plain-text copy", async () => {
    const p = await createProject("A");
    const { accepted } = await addFiles(p.id, [
      makeFile("notatka.md", "# Notatka\n\n**Jan Kowalski** mieszka w Krakowie."),
      makeFile("pismo.txt", "Pan Jan Kowalski"),
    ]);
    await whenIdle();
    const summary = await exportDocuments(p.id, { ...OPTS, docIds: accepted, includeText: true });
    expect(fx.exportRequests.map((r) => r.format)).toEqual(["txt", "txt"]);
    const files = await unzip(summary.blob);
    expect(Object.keys(files).sort()).toEqual(["notatka.anon.md", "pismo.anon.txt"]);
    expect(files["notatka.anon.md"]).toBe("EXPORTED txt\n# Notatka\n\n**[PERSON_NAME]** mieszka w [LOCATION].");

    const single = await exportDocuments(p.id, { ...OPTS, docIds: [accepted[0]], bundle: "auto" });
    expect(single.fileName).toBe("notatka.anon.md");
    expect(single.blob.type).toBe("text/markdown;charset=utf-8");
  });

  it("de-duplicates entry names and encrypts the CSV key", async () => {
    const p = await createProject("A");
    const { accepted } = await addFiles(p.id, [
      makeFile("a.pdf", "Jan Kowalski"),
      makeFile("A.pdf", "Jan Kowalski w Krakowie"),
    ]);
    await whenIdle();
    const summary = await exportDocuments(p.id, {
      ...OPTS,
      docIds: accepted,
      includeKey: { format: "csv", passphrase: "secret passphrase" },
    });
    const files = await unzip(summary.blob);
    expect(Object.keys(files).sort()).toEqual([
      "A (2).anon.pdf",
      "a.anon.pdf",
      "pseudonymization-key.csv.encrypted.json",
    ]);
    const csv = new TextDecoder().decode(
      await decrypt(JSON.parse(files["pseudonymization-key.csv.encrypted.json"]), "secret passphrase"),
    );
    const rows = csv
      .replace(/^\uFEFF/, "")
      .trim()
      .split("\r\n");
    expect(rows[0]).toBe("original,replacement,label,entity_id,entity_pseudonym,documents,restore_status,restore_as");
    expect(rows).toContain(
      `Jan Kowalski,[PERSON_NAME],PERSON_NAME,${p.id}:PERSON_NAME:Jan Kowalski,Pseudo-PERSON_NAME-1,2,irreversible,`,
    );
  });
});

describe("export helpers", () => {
  it("builds safe names", () => {
    expect(baseName("umowa.final.pdf")).toBe("umowa.final");
    expect(baseName("a/b\\c:d.pdf")).toBe("a_b_c_d");
    expect(baseName(".pdf")).toBe(".pdf");
    expect(zipFileName(new Date(2026, 0, 2, 3, 4))).toBe("anonymized-20260102-0304.zip");
  });

  it("applies replacements to text and skips overlaps", () => {
    const reps = [
      { start: 0, end: 3, replacement: "X", label: "PERSON_NAME" as const },
      { start: 2, end: 5, replacement: "Y", label: "PERSON_NAME" as const },
      { start: 6, end: 9, replacement: "Z", label: "LOCATION" as const },
    ];
    expect(applyToText("abcdefghij", reps)).toBe("XdefZj");
  });

  it("escapes CSV fields and neutralizes formulas", () => {
    expect(csvField('a "b", c')).toBe('"a ""b"", c"');
    expect(csvField("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvField("+48 600 100 200")).toBe("'+48 600 100 200");
    expect(csvField(-3)).toBe("-3");
    expect(csvField(undefined)).toBe("");
  });

  it("key CSV lists mappings from the entity service, escaped", async () => {
    const p = await createProject("A");
    await db.entities.put({
      id: "e1",
      projectId: p.id,
      label: "PHONE_NUMBER",
      canonical: "+48 600",
      variants: [],
      pseudonym: "+48 700",
      index: 3,
      mentionCount: 2,
      docCount: 1,
    });
    for (const [id, text, status] of [
      ["m1", "+48 600", "auto"],
      ["m2", 'say "hi", ok', "accepted"],
      ["m3", "rejected one", "rejected"],
    ] as const) {
      await db.mentions.add({
        id,
        projectId: p.id,
        docId: "d",
        start: 0,
        end: 1,
        label: "PHONE_NUMBER",
        text,
        source: "model",
        status,
        entityId: "e1",
        createdAt: 1,
      });
    }
    const rows = (await buildKeyCsv(p.id))
      .replace(/^\uFEFF/, "")
      .trim()
      .split("\r\n")
      .slice(1);
    expect(rows).toEqual([
      "'+48 600,[PHONE_NUMBER],PHONE_NUMBER,e1,'+48 700,1,irreversible,",
      '"say ""hi"", ok",[PHONE_NUMBER],PHONE_NUMBER,e1,\'+48 700,1,irreversible,',
    ]);
  });
});
