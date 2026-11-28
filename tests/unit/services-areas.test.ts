// Area boxes in the services: storage on the document record (add / update / remove, clamping, refusals, concurrent
// writes), kept on reprocess, gone with the document, and the export: request, plain-text copy, report and summary,
// also through the incognito quick download's options and messages.
import "fake-indexeddb/auto";
import { strFromU8, unzipSync } from "fflate";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearDb, fx, makeFile, resetFakes } from "./services-fakes";

vi.mock("@/services/documents", async () => (await import("./services-fakes")).documentsModule);
vi.mock("@/services/inference", async () => (await import("./services-fakes")).inferenceModule);
vi.mock("@/services/entities", async () => (await import("./services-fakes")).entitiesModule);

import { quickExportOptions, quickIssues, quickResult, readyHint } from "@/app/features/incognito/quick-export";
import { AREA_TEXT_MARK } from "@/core/pdf/areas";
import type { ExportOptions } from "@/services/contracts";
import { db } from "@/services/db";
import { exportDocuments } from "@/services/export";
import {
  __resetPipelineForTests,
  addAreaRedaction,
  addFiles,
  removeAreaRedactions,
  removeDocument,
  reprocessDocument,
  updateAreaRedaction,
  whenIdle,
} from "@/services/pipeline";
import { createProject } from "@/services/project";

const PDF_TEXT = "Umowa z dnia 2024-01-15.\fJan Kowalski mieszka w Krakowie.";
const OPTS: Omit<ExportOptions, "docIds"> = {
  pdfStyle: "replacement",
  docxAcceptRevisions: true,
  docxRemoveComments: true,
  includeText: true,
  includeKey: false,
  includeReport: true,
};

/** Page 2 laid out as one line of 5 pt wide characters at baseline (50, 700): char i spans x 50+5i .. 55+5i. */
async function layOutPage2(docId: string): Promise<void> {
  const rec = (await db.pages.get([docId, 1]))!;
  const n = rec.end - rec.start;
  const charU = new Float32Array(2 * n);
  for (let i = 0; i < n; i++) {
    charU[2 * i] = i * 5;
    charU[2 * i + 1] = (i + 1) * 5;
  }
  await db.pages.put({
    ...rec,
    geom: { charLine: new Int32Array(n), charU, lines: new Float32Array([50, 700, 1, 0, -2, 8]) },
  });
}

async function setup() {
  const p = await createProject("Sprawa");
  const { accepted } = await addFiles(p.id, [makeFile("umowa.pdf", PDF_TEXT), makeFile("pismo.docx", "Jan Kowalski")]);
  await whenIdle();
  await layOutPage2(accepted[0]);
  return { p, pdf: accepted[0], docx: accepted[1] };
}

const unzip = async (blob: Blob) =>
  Object.fromEntries(
    Object.entries(unzipSync(new Uint8Array(await blob.arrayBuffer()))).map(([k, v]) => [k, strFromU8(v)]),
  );

beforeEach(async () => {
  await whenIdle();
  __resetPipelineForTests();
  resetFakes();
  await clearDb();
});

describe("area boxes on the document record", () => {
  it("adds, clamps to the page box, moves and removes boxes", async () => {
    const { pdf } = await setup();
    const a = await addAreaRedaction(pdf, { page: 1, rect: [100, 900, -10, 800] });
    expect(a).toMatchObject({ page: 1, rect: [0, 800, 100, 842] });
    expect(typeof a.id).toBe("string");
    const b = await addAreaRedaction(pdf, { page: 0, rect: [10, 10, 60, 40] });
    expect((await db.documents.get(pdf))?.areaRedactions?.map((x) => x.id)).toEqual([a.id, b.id]);

    await updateAreaRedaction(pdf, a.id, [20, 30, 120, 60]);
    expect((await db.documents.get(pdf))?.areaRedactions?.[0]).toMatchObject({
      id: a.id,
      page: 1,
      rect: [20, 30, 120, 60],
    });

    await removeAreaRedactions(pdf, [a.id, "unknown"]);
    expect((await db.documents.get(pdf))?.areaRedactions?.map((x) => x.id)).toEqual([b.id]);
  });

  it("refuses boxes that are too small, off the page, on a missing page or not on a PDF", async () => {
    const { pdf, docx } = await setup();
    await expect(addAreaRedaction(pdf, { page: 0, rect: [10, 10, 11, 100] })).rejects.toThrow(/too small/);
    await expect(addAreaRedaction(pdf, { page: 0, rect: [700, 10, 800, 100] })).rejects.toThrow(/outside the page/);
    await expect(addAreaRedaction(pdf, { page: 5, rect: [10, 10, 100, 100] })).rejects.toThrow(/not available/);
    await expect(addAreaRedaction(pdf, { page: 0, rect: [Number.NaN, 0, 10, 10] })).rejects.toThrow(/invalid/);
    await expect(addAreaRedaction(docx, { page: 0, rect: [10, 10, 100, 100] })).rejects.toThrow(/PDF pages/);
    await expect(addAreaRedaction("gone", { page: 0, rect: [10, 10, 100, 100] })).rejects.toThrow(/no longer exists/);
    await expect(updateAreaRedaction(pdf, "nope", [10, 10, 100, 100])).rejects.toThrow(/no longer exists/);
    expect((await db.documents.get(pdf))?.areaRedactions).toBeUndefined();
  });

  it("keeps every box when several are added at once", async () => {
    const { pdf } = await setup();
    await Promise.all(
      [0, 1, 2, 3, 4].map((i) => addAreaRedaction(pdf, { page: 0, rect: [10 * i, 10, 10 * i + 8, 40] })),
    );
    expect((await db.documents.get(pdf))?.areaRedactions).toHaveLength(5);
  });

  it("keeps boxes when the document is reprocessed and drops them with the document", async () => {
    const { pdf } = await setup();
    const a = await addAreaRedaction(pdf, { page: 1, rect: [70, 690, 110, 715] });
    await reprocessDocument(pdf);
    await whenIdle();
    const doc = await db.documents.get(pdf);
    expect(doc?.status).toBe("ready");
    expect(doc?.areaRedactions).toEqual([a]);
    await removeDocument(pdf);
    expect(await db.documents.get(pdf)).toBeUndefined();
  });
});

describe("export with area boxes", () => {
  it("passes the boxes, masks the text copy and counts them in the report and summary", async () => {
    const { p, pdf, docx } = await setup();
    // over "Kowalski" (page-2 chars 4..12): absorbs the PERSON_NAME replacement around it
    await addAreaRedaction(pdf, { page: 1, rect: [70, 690, 110, 715] });
    // over "mieszka" (chars 13..20)
    await addAreaRedaction(pdf, { page: 1, rect: [115, 690, 150, 715] });
    const summary = await exportDocuments(p.id, { ...OPTS, docIds: [pdf, docx] });

    const [pdfReq, docxReq] = fx.exportRequests;
    expect(pdfReq.pdf?.areas).toEqual([
      { page: 1, rect: [70, 690, 110, 715] },
      { page: 1, rect: [115, 690, 150, 715] },
    ]);
    expect(docxReq.pdf).toBeUndefined();
    const files = await unzip(summary.blob);
    expect(files["umowa.anon.txt"]).toBe(
      `Umowa z dnia 2024-01-15.\n\n${AREA_TEXT_MARK} ${AREA_TEXT_MARK} w [LOCATION].`,
    );
    expect(files["pismo.anon.txt"]).toBe("[PERSON_NAME]");
    expect(summary.documents.map((d) => d.areas)).toEqual([2, 0]);
    const report = JSON.parse(files["report.json"]);
    expect(report.totals.areas).toBe(2);
    expect(report.documents.map((d: { areas: number }) => d.areas)).toEqual([2, 0]);
    expect(files["report.csv"].split("\r\n")[0]).toBe(
      "file,format,pages,status,error,replaced,areas,leaked,warnings,LOCATION,PERSON_NAME",
    );
    expect(files["report.csv"].split("\r\n")[1]).toMatch(/^umowa\.anon\.pdf,pdf,2,ok,,2,2,0,/);
  });

  it("goes through the incognito quick download's options unchanged", async () => {
    const { p, pdf } = await setup();
    await addAreaRedaction(pdf, { page: 0, rect: [10, 10, 60, 40] });
    const summary = await exportDocuments(p.id, quickExportOptions([pdf], "redact"));
    expect(summary.fileName).toBe("umowa.redacted.pdf");
    expect(fx.exportRequests[0].pdf).toMatchObject({ style: "box", areas: [{ page: 0, rect: [10, 10, 60, 40] }] });
    expect(summary.documents[0].areas).toBe(1);
  });
});

describe("incognito quick download with area boxes", () => {
  const doc = (extra: object) => ({
    id: "d",
    name: "a.pdf",
    format: "pdf" as const,
    status: "ready" as const,
    stats: { mentions: 0, byLabel: {} },
    ...extra,
  });
  const box = { id: "b", page: 0, rect: [0, 0, 10, 10] as [number, number, number, number], createdAt: 1 };

  it("a document with boxes is not 'nothing found'", () => {
    expect(quickIssues([doc({})]).map((i) => i.kind)).toEqual(["nothing"]);
    expect(quickIssues([doc({ areaRedactions: [box] })])).toEqual([]);
    expect(readyHint("redact", [doc({ areaRedactions: [box, { ...box, id: "c" }] })])).toBe(
      "PDF: black boxes, text removed for good · 2 boxes blacked out · metadata scrubbed",
    );
  });

  it("the result says boxes were blacked out instead of 'nothing was found'", () => {
    const ok = { docId: "d", name: "a.pdf", ok: true, leaked: 0, warnings: [], replaced: 0, areas: 1 };
    const r = quickResult({ fileName: "a.redacted.pdf", documents: [ok] }, []);
    expect(r.tone).toBe("success");
    expect(r.description).toContain("1 box blacked out.");
    expect(r.description).not.toMatch(/Nothing was found/);
    const leaked = quickResult({ fileName: "a.redacted.pdf", documents: [{ ...ok, leaked: 1 }] }, []);
    expect(leaked.tone).toBe("danger");
  });
});
