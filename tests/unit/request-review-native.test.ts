import "fake-indexeddb/auto";
import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { PDFDocument } from "pdf-lib";
import { expect, it, vi } from "vitest";
import { ingestDocx } from "@/core/ingest/docx";
import { exportDocument, pdfOutputText } from "@/core/ingest/export";
import { ingestPdf } from "@/core/ingest/pdf";
import { projectRequestText } from "@/core/ingest/request-text";
import { AREA_TEXT_MARK } from "@/core/pdf/areas";
import { type RequestMention, renderRequest, restoreRequest } from "@/core/requests";
import type { DocumentApi } from "@/services/contracts";
import { db } from "@/services/db";
import * as documents from "@/services/documents";
import { dropProjectEntityState, markText } from "@/services/entities";
import { addAreaRedaction, setRedactFullPages } from "@/services/pipeline";
import { createProject, deleteProject } from "@/services/project";
import {
  applyRequestSelections,
  captureSourceReview,
  prepareReviewedFiles,
  readRequestPart,
  replaySourceReview,
} from "@/services/request-review";
import { buildTortureDocx } from "./docx-fixtures";
import { redBlockPng } from "./pdfium-fixtures";
import { pdfiumEngine } from "./pdfium-helpers";

function person(start: number, value: string): RequestMention {
  return { start, end: start + value.length, canonical: value, entityId: value, label: "PERSON_NAME", original: value };
}

it("retains marks across formatting runs and masks partial or box-covered identities without issuing aliases", () => {
  const native = "Robin Ellis called Bright Sky about Team Zebra.";
  const spans = [person(0, "Robin Ellis"), person(19, "Bright Sky"), person(36, "Team Zebra")];
  const projected = "Robin Ellis called Bright about Team Zebra.";
  const out = applyRequestSelections(
    native,
    {
      text: projected,
      warnings: [],
      ranges: [
        { start: 0, end: 3, outputStart: 0 },
        { start: 3, end: 25, outputStart: 3 },
        { start: 29, end: native.length, outputStart: 25 },
      ],
    },
    spans,
    [[38, 40]],
  );
  const actual = renderRequest({
    question: { text: "", mentions: [] },
    sources: [out],
  });
  expect(Object.values(actual.aliases)).toEqual(["Robin Ellis"]);
  expect(actual.text).toContain("[PERSON_NAME_1] called " + AREA_TEXT_MARK + " about " + AREA_TEXT_MARK + ".");
});

it("uses native Word offsets and excludes deleted names and comment authors from the restore record", async () => {
  const { bytes } = buildTortureDocx();
  const limits = documents.defaultIngestOptions();
  const { text } = await ingestDocx(bytes, limits);
  const names = ["Tomasz Lewandowski", "Ewa Malinowska", "Katarzyna Wójcik"];
  const mentions = names.map((name) => person(text.indexOf(name), name)).sort((a, b) => a.start - b.start);
  expect(mentions.every((m) => m.start >= 0)).toBe(true);
  const projection = await projectRequestText(bytes, "docx", limits, pdfiumEngine, { nativeText: text });
  const source = applyRequestSelections(text, projection, mentions, []);
  const out = renderRequest({
    question: { text: "", mentions: [] },
    sources: [source],
  });
  expect(Object.values(out.aliases)).toEqual(["Tomasz Lewandowski"]);
  expect(out.text).not.toMatch(/Tomasz Lewandowski|Ewa Malinowska|Katarzyna Wójcik/);
});

it("uses the native PDF selection, area geometry and excluded pages for preview, approval and replay", async () => {
  const p = await createProject("Local review test");
  const id = crypto.randomUUID();
  try {
    const pdf = await PDFDocument.create();
    const first = pdf.addPage();
    first.drawText("Yesterday Robin Ellis called.", { x: 50, y: 600, size: 12 });
    first.drawText("Bright Sky and Robin Ellis", { x: 50, y: 500, size: 12 });
    pdf.addPage().drawText("Never include this page", { x: 50, y: 600, size: 12 });
    const covered = pdf.addPage();
    covered.drawText("Covered private wording", { x: 50, y: 600, size: 12 });
    covered.drawRectangle({ x: 40, y: 590, width: 200, height: 40 });
    const bytes = await pdf.save();
    const limits = documents.defaultIngestOptions();
    const loaded = ingestPdf(await pdfiumEngine(), bytes, limits);
    const { text, segments } = loaded;
    await db.documents.add({
      id,
      projectId: p.id,
      name: "Agreement.pdf",
      format: "pdf",
      size: bytes.length,
      sha256: id,
      addedAt: 1,
      status: "ready",
      pageCount: 3,
    });
    await db.contents.add({ docId: id, text, segments });
    await db.files.add({ docId: id, blob: new Blob([new Uint8Array(bytes)]) });
    await db.pages.bulkAdd(loaded.pdf!.pages.map((page) => ({ ...page, docId: id })));
    const projectInWorker: DocumentApi["projectRequestText"] = (buf, fmt, opts, review) =>
      projectRequestText(new Uint8Array(buf), fmt, opts, pdfiumEngine, review);
    vi.spyOn(documents, "getDocuments").mockReturnValue({ projectRequestText: projectInWorker } as ReturnType<
      typeof documents.getDocuments
    >);
    for (const name of ["Robin Ellis", "Bright Sky", "Never"]) {
      for (let start = text.indexOf(name); start >= 0; start = text.indexOf(name, start + name.length)) {
        await markText({ docId: id, start, end: start + name.length, label: "PERSON_NAME", source: "manual" });
      }
    }
    await addAreaRedaction(id, { page: 0, rect: [45, 493, 200, 515] });
    await setRedactFullPages(id, [1]);
    const part = await readRequestPart(id);
    const out = renderRequest({
      question: { text: "", mentions: [] },
      sources: [part],
    });
    expect(Object.values(out.aliases)).toEqual(["Robin Ellis"]);
    // The approved copy uses the number the viewer's Preview showed for this person.
    expect(part.mentions[0].index).toBeGreaterThan(0);
    expect(out.text).toContain(`[PERSON_NAME_${part.mentions[0].index}] called.`);
    expect(out.text).toContain(AREA_TEXT_MARK);
    expect(out.text).not.toMatch(/Never|Bright|include this page/);
    vi.spyOn(documents, "exportDocumentTransfer").mockImplementation((req) => exportDocument(pdfiumEngine, req));
    const draft = {};
    const scan = await PDFDocument.create();
    const image = await scan.embedPng(redBlockPng(2, 2, [0, 0, 1, 1]));
    scan.addPage([120, 140]).drawImage(image, { width: 120, height: 100 });
    const scanId = crypto.randomUUID();
    const scanBytes = await scan.save();
    const scanIngest = ingestPdf(await pdfiumEngine(), scanBytes, limits);
    await db.documents.add({
      id: scanId,
      projectId: p.id,
      name: "Private scan.pdf",
      format: "pdf",
      size: scanBytes.length,
      sha256: scanId,
      addedAt: 2,
      status: "ready",
      pageCount: 1,
      needsOcrPages: [0],
    });
    await db.contents.add({ docId: scanId, text: scanIngest.text, segments: scanIngest.segments });
    await db.files.add({ docId: scanId, blob: new Blob([new Uint8Array(scanBytes)]) });
    await db.pages.bulkAdd(scanIngest.pdf!.pages.map((page) => ({ ...page, docId: scanId })));
    const reviewed = await prepareReviewedFiles(draft, [{ docId: id }, { docId: scanId }], new Map([[scanId, [0]]]));
    const entries = unzipSync(new Uint8Array(await reviewed.blob.arrayBuffer()));
    expect(Object.keys(entries)).toEqual(["Source-01.pdf", "Source-02.pdf", "Reviewed.md"]);
    const output = pdfOutputText(await pdfiumEngine(), entries["Source-01.pdf"]);
    expect(output).not.toMatch(/Robin Ellis|Bright Sky|Never include this page/);
    const issued = Object.keys(reviewed.rendered.aliases);
    expect(issued).toHaveLength(1);
    expect(output).toContain(issued[0]);
    expect(Object.values(reviewed.rendered.aliases)).toEqual(["Robin Ellis"]);
    const md = new TextDecoder().decode(entries["Reviewed.md"]);
    expect(md).toContain("## Source-01.pdf\n\n### Page 1");
    expect(md).toContain(`Yesterday ${issued[0]} called.`);
    expect(md.split(issued[0])).toHaveLength(2);
    expect(md).toContain(AREA_TEXT_MARK);
    expect(md).toContain("### Page 2\n\nText omitted (excluded in review).");
    expect(md).toContain("### Page 3\n\nText omitted (artwork covering text or its background).");
    expect(md).toContain("## Source-02.pdf\n\n### Page 1\n\nText omitted (no readable text).");
    expect(md).not.toMatch(/Robin Ellis|Bright Sky|Never|Covered private|Agreement|Private scan/);
    expect(restoreRequest(reviewed.rendered.aliases, md).text).toContain("Yesterday Robin Ellis called.");
    expect(reviewed.companion).toEqual({
      name: "Reviewed.md",
      sha256: createHash("sha256").update(entries["Reviewed.md"]).digest("hex"),
    });
    expect(reviewed.files[0].sha256).toBe(createHash("sha256").update(entries["Source-01.pdf"]).digest("hex"));
    expect(reviewed.rendered.text).not.toMatch(/Robin Ellis|Agreement|Bright Sky/);

    // A raster copy makes the complete loss of the PDF token's text layer deterministic.
    vi.spyOn(documents, "exportDocumentTransfer").mockImplementation((req) =>
      exportDocument(pdfiumEngine, { ...req, pdf: { ...req.pdf!, style: "raster", rasterDpi: 72 } }),
    );
    const raster = await prepareReviewedFiles(draft, [{ docId: id }]);
    const rasterFiles = unzipSync(new Uint8Array(await raster.blob.arrayBuffer()));
    expect(pdfOutputText(await pdfiumEngine(), rasterFiles["Source-01.pdf"])).not.toContain(issued[0]);
    const rasterMd = new TextDecoder().decode(rasterFiles["Reviewed.md"]);
    expect(rasterMd).toContain(`Yesterday ${issued[0]} called.`);
    expect(rasterMd.split(issued[0])).toHaveLength(2);
    expect(raster.rendered.aliases).toEqual(reviewed.rendered.aliases);
    expect(restoreRequest(raster.rendered.aliases, rasterMd).text).toContain("Yesterday Robin Ellis called.");
    // A scan retained in a text review must be covered before an agent receives its pixels.
    await db.documents.update(id, { needsOcrPages: [0] });
    await expect(prepareReviewedFiles(draft, [{ docId: id }])).rejects.toThrow(/Black out page\(s\) 1/);
    await db.documents.update(id, { needsOcrPages: [] });
    const review = await captureSourceReview(id);
    expect(review.version).toBe(2);
    await db.documents.update(id, { redactFullPages: [], areaRedactions: [] });
    if (review.version !== 2) throw new Error("Expected native offset review.");
    expect(
      await replaySourceReview(id, { version: 1, projectionHash: review.nativeTextHash, marks: review.marks }),
    ).toBe(false);
    expect(await replaySourceReview(id, review)).toBe(true);
    expect((await db.documents.get(id))?.areaRedactions).toHaveLength(1);
    expect((await db.documents.get(id))?.redactFullPages).toEqual([1]);
    expect(await readRequestPart(id)).toEqual(part);
  } finally {
    vi.restoreAllMocks();
    await dropProjectEntityState(p.id);
    await deleteProject(p.id);
  }
});

it("downloads native Word and Markdown copies with one restorable alias across files", async () => {
  const project = await createProject("Private originals");
  try {
    const word = buildTortureDocx().bytes;
    const limits = documents.defaultIngestOptions();
    const native = await ingestDocx(word, limits);
    const personName = "Tomasz Lewandowski";
    const md = `## Meeting\n\n${personName} attended. Literal [PERSON_NAME_1].`;
    const ids: string[] = [];
    for (const source of [
      {
        format: "docx" as const,
        name: personName + ".docx",
        bytes: word,
        text: native.text,
        segments: native.segments,
      },
      {
        format: "txt" as const,
        name: personName + ".md",
        bytes: new TextEncoder().encode(md),
        text: md,
        segments: [{ index: 0, start: 0, end: md.length }],
      },
    ]) {
      const id = crypto.randomUUID();
      ids.push(id);
      await db.documents.add({
        id,
        projectId: project.id,
        name: source.name,
        format: source.format,
        status: "ready",
        addedAt: 1,
        sha256: id,
        size: source.bytes.length,
      });
      await db.contents.add({ docId: id, text: source.text, segments: source.segments });
      await db.files.add({ docId: id, blob: new Blob([new Uint8Array(source.bytes)]) });
      for (const name of [personName, ...(source.format === "docx" ? ["Ewa Malinowska", "Katarzyna Wójcik"] : [])]) {
        expect(source.text).toContain(name);
        for (
          let start = source.text.indexOf(name);
          start >= 0;
          start = source.text.indexOf(name, start + name.length)
        ) {
          await markText({ docId: id, start, end: start + name.length, label: "PERSON_NAME", source: "manual" });
        }
      }
    }
    vi.spyOn(documents, "exportDocumentTransfer").mockImplementation((req) => exportDocument(pdfiumEngine, req));
    const pack = await prepareReviewedFiles(
      {},
      ids.map((docId) => ({ docId })),
    );
    const entries = unzipSync(new Uint8Array(await pack.blob.arrayBuffer()));
    expect(Object.keys(entries)).toEqual(["Source-01.docx", "Source-02.md"]);
    expect(pack.companion).toBeUndefined();
    const docxText = (await ingestDocx(entries["Source-01.docx"], limits)).text;
    const mdText = new TextDecoder().decode(entries["Source-02.md"]);
    const aliases = pack.rendered.aliases;
    expect(Object.values(aliases)).not.toContain("Ewa Malinowska"); // Deleted table row.
    const token = Object.keys(aliases).find((key) => aliases[key] === personName)!;
    const written = new Set((docxText + "\n" + mdText).match(/\[[A-Z][A-Z_]*_\d+\]/g));
    written.delete("[PERSON_NAME_1]"); // Literal in the input.
    expect(new Set(Object.keys(aliases))).toEqual(written);
    expect(token).not.toBe("[PERSON_NAME_1]");
    expect(docxText).toContain(token);
    expect(docxText).not.toMatch(/Tomasz Lewandowski|Ewa Malinowska|Katarzyna Wójcik/);
    expect(mdText).toBe(md.replace(personName, token));
    expect(restoreRequest(aliases, mdText).text).toBe(md);
    expect(pack.rendered.text).toContain(token);
    expect(pack.rendered.text).not.toContain(personName);
  } finally {
    vi.restoreAllMocks();
    await dropProjectEntityState(project.id);
    await deleteProject(project.id);
  }
});
