// Area redaction in the core: geometry helpers, text under boxes, export items, the output check, and a real export
// through the PDFium engine of a PDF built here (text + picture + drawings under a box; a rotated page with a CropBox
// that does not start at 0,0; a page whose MediaBox does not start at 0,0, which the clean output moves to the origin).
// The names in it are invented.

import { degrees, PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  checkAreaLeaks,
  dropLabelsUnderAreas,
  exportPdf,
  ingestPdf,
  pdfAreaItems,
  pdfOutputText,
} from "../../src/core/ingest";
import { AREA_TEXT_MARK, areaTextRanges, mergeRanges, withAreaMasks } from "../../src/core/pdf/areas";
import {
  charsInRect,
  clampRect,
  normalizeRect,
  type PageGeometry,
  quadBounds,
  type Rect,
  rectToQuad,
  spanToQuads,
} from "../../src/core/pdf/geometry";
import { PAGEOBJ, type Pdfium, type RedactionItem, withDocument } from "../../src/core/pdf/pdfium";
import { objectBounds, walkObjects } from "../../src/core/pdf/pdfium/text";
import type { ExportReplacement, ExportRequest, IngestResult, PdfExportStyle } from "../../src/services/contracts";
import { redBlockPng } from "./pdfium-fixtures";
import { pdfiumEngine, redPixelPairs } from "./pdfium-helpers";

// Lets one test simulate an engine that ignores area items (the output check must then report the leak).
const ctl = vi.hoisted(() => ({ skipAreas: false }));
vi.mock("../../src/core/pdf/pdfium", async (importOriginal) => {
  const m = await importOriginal<typeof import("../../src/core/pdf/pdfium")>();
  return {
    ...m,
    applyRedactions: (...args: Parameters<typeof m.applyRedactions>) => {
      const [pdfium, doc, items, opts] = args;
      return m.applyRedactions(pdfium, doc, ctl.skipAreas ? items.filter((i) => !i.area) : items, opts);
    },
  };
});

const OPTS = { maxPages: 50, maxChars: 100_000 };
let pdfium: Pdfium;
beforeAll(async () => {
  pdfium = await pdfiumEngine();
});

/** One line of fixed-width (5 pt) characters at baseline (50, 700), ascent 8, descent 2; "\n" starts no new line. */
function lineGeom(text: string, synthetic: number[] = []): PageGeometry {
  const n = text.length;
  const charLine = new Int32Array(n);
  const charU = new Float32Array(2 * n);
  for (let i = 0; i < n; i++) {
    charLine[i] = synthetic.includes(i) ? -1 : 0;
    charU[2 * i] = i * 5;
    charU[2 * i + 1] = (i + 1) * 5;
  }
  return { text, charLine, charU, lines: new Float32Array([50, 700, 1, 0, -2, 8]) };
}

describe("geometry helpers", () => {
  it("normalizes, clamps and converts rects", () => {
    expect(normalizeRect([10, 20, 0, 5])).toEqual([0, 5, 10, 20]);
    expect(clampRect([-5, 800, 100, 900], [0, 0, 595, 842])).toEqual([0, 800, 100, 842]);
    // a rect outside the box collapses to an empty one on its edge
    const out = clampRect([700, 10, 800, 20], [0, 0, 595, 842]);
    expect(out[2] - out[0]).toBe(0);
    expect(rectToQuad([10, 20, 30, 40])).toEqual([10, 40, 30, 40, 10, 20, 30, 20]);
    expect(quadBounds(rectToQuad([30, 40, 10, 20]))).toEqual([10, 20, 30, 40]);
  });

  it("finds the characters under a rect: touch vs centre", () => {
    const g = lineGeom("Jan Kowalski mieszka");
    // "Kowalski" = chars 4..12 -> x 70..110; the spaces around it only touch the edges
    expect(charsInRect(g, [70, 690, 110, 715], "touch")).toEqual([[4, 12]]);
    // a rect reaching 1 pt into "J" and "i": touch takes them, centre does not
    expect(charsInRect(g, [69, 690, 111, 715], "touch")).toEqual([[3, 13]]);
    expect(charsInRect(g, [69, 690, 111, 715], "center")).toEqual([[4, 12]]);
    // below the line (descent ends at y 698): nothing
    expect(charsInRect(g, [0, 600, 600, 697.9], "touch")).toEqual([]);
  });

  it("joins runs across inserted spaces, never across line breaks", () => {
    const g = lineGeom("ab cd\nef", [2, 5]);
    expect(charsInRect(g, [0, 0, 1000, 1000], "touch")).toEqual([
      [0, 5],
      [6, 8],
    ]);
  });
});

describe("text under boxes", () => {
  const text = "Strona pierwsza\fJan Kowalski mieszka";
  const page1 = { index: 1, start: 16, end: text.length, geom: lineGeom(text.slice(16)) };
  const page0 = { index: 0, start: 0, end: 15, geom: lineGeom(text.slice(0, 15)) };

  it("maps boxes to document ranges, page by page", () => {
    expect(areaTextRanges(text, [page0, page1], [{ page: 1, rect: [70, 690, 110, 715] }])).toEqual([[20, 28]]);
    expect(text.slice(20, 28)).toBe("Kowalski");
    // a page whose layout does not match the text contributes nothing
    const bad = { ...page1, end: page1.end + 1 };
    expect(areaTextRanges(text, [bad], [{ page: 1, rect: [0, 0, 999, 999] }])).toEqual([]);
    expect(
      mergeRanges([
        [5, 8],
        [1, 3],
        [2, 6],
        [9, 9],
      ]),
    ).toEqual([[1, 8]]);
  });

  it("masks text under a box in plain text and absorbs replacements it overlaps", () => {
    const reps = [
      { start: 16, end: 28, replacement: "[PERSON_NAME]" },
      { start: 29, end: 36, replacement: "[X]" },
    ];
    expect(withAreaMasks(reps, [])).toEqual(reps);
    expect(withAreaMasks(reps, [[20, 28]])).toEqual([
      { start: 16, end: 28, replacement: AREA_TEXT_MARK },
      { start: 29, end: 36, replacement: "[X]" },
    ]);
    expect(withAreaMasks([], [[0, 6]])).toEqual([{ start: 0, end: 6, replacement: AREA_TEXT_MARK }]);
  });
});

describe("export items and the output check", () => {
  it("builds one black area item per box, skipping boxes off the document", () => {
    const { items, skipped } = pdfAreaItems(
      [
        { page: 0, rect: [100, 200, 50, 150] },
        { page: 3, rect: [0, 0, 10, 10] },
        { page: 0, rect: [5, 5, 5, 50] },
      ],
      2,
    );
    expect(skipped).toBe(2);
    expect(items).toEqual([{ page: 0, quads: [[50, 200, 100, 200, 50, 150, 100, 150]], style: "box", area: true }]);
  });

  it("drops the label of a replacement drawn under a box", () => {
    const area: RedactionItem = { page: 0, quads: [rectToQuad([0, 0, 100, 100])], style: "box", area: true };
    const under: RedactionItem = { page: 0, quads: [rectToQuad([10, 10, 50, 20])], label: "[X]", style: "label" };
    const beside: RedactionItem = { page: 0, quads: [rectToQuad([200, 10, 250, 20])], label: "[Y]", style: "label" };
    const other: RedactionItem = { page: 1, quads: [rectToQuad([10, 10, 50, 20])], label: "[Z]", style: "pseudonym" };
    expect(dropLabelsUnderAreas([under, beside, other], [area])).toBe(1);
    expect(under).toMatchObject({ label: undefined, style: "box" });
    expect(beside.label).toBe("[Y]");
    expect(other.label).toBe("[Z]");
  });

  it("counts text left under a box as a leak, through a rebuilt page with another origin", () => {
    const g = lineGeom("Jan Kowalski");
    const area = { page: 0, rect: [70, 690, 110, 715] as Rect };
    const same = new Map([[0, { box: [0, 0, 600, 800] as Rect, rotate: 0, geom: g }]]);
    const src = [{ index: 0, box: [0, 0, 600, 800] as Rect, rotate: 0 }];
    expect(checkAreaLeaks([area], src, same)).toEqual({
      checked: 1,
      leaked: 1,
      leakedSamples: ["page 1, area box"],
      pages: [0],
    });
    // the output page moved by (+100, +50) in user space: the same visible spot is compared
    const moved = { ...g, lines: new Float32Array([150, 750, 1, 0, -2, 8]) };
    const out = new Map([[0, { box: [100, 50, 700, 850] as Rect, rotate: 0, geom: moved }]]);
    expect(checkAreaLeaks([area], src, out).leaked).toBe(1);
    // nothing under it: checked, not leaked
    expect(checkAreaLeaks([{ page: 0, rect: [300, 100, 400, 200] }], src, same)).toMatchObject({
      checked: 1,
      leaked: 0,
    });
  });
});

// ------------------------------------------------------------------------------------------------ real export

/**
 * Page 1: text, a picture and a filled drawing under where the box goes; a horizontal line 70% under the box (removed:
 * at least half covered) and a vertical line 18% under it (kept); text below.
 */
async function samplePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText("Podpis:", { x: 50, y: 700, size: 12, font });
  page.drawText("Jan Testowy", { x: 110, y: 700, size: 12, font });
  page.drawImage(await doc.embedPng(redBlockPng(40, 40, [0, 0, 40, 40])), { x: 300, y: 600, width: 80, height: 80 });
  page.drawRectangle({ x: 400, y: 610, width: 40, height: 30, color: rgb(0, 0, 1) });
  page.drawLine({ start: { x: 50, y: 595 }, end: { x: 545, y: 595 }, thickness: 1, color: rgb(0, 0.6, 0) });
  page.drawLine({ start: { x: 460, y: 100 }, end: { x: 460, y: 800 }, thickness: 1, color: rgb(0.6, 0, 0.6) });
  page.drawText("Tekst zostaje na stronie.", { x: 50, y: 560, size: 12, font });
  // Page 2: rotated 90°, CropBox starting at (50, 40).
  const rot = doc.addPage([595, 842]);
  rot.setRotation(degrees(90));
  rot.setCropBox(50, 40, 500, 760);
  rot.drawText("Sygnatura Adam Przykladowy", { x: 100, y: 400, size: 12, font });
  // Page 3: MediaBox starting at (100, 100): the clean output moves this page's user space to the origin.
  const off = doc.addPage([595, 842]);
  off.setMediaBox(100, 100, 395, 642); // x, y, width, height: [100 100 495 742]
  off.drawText("Pracownik Ewa Przesunieta podpisuje", { x: 150, y: 600, size: 12, font });
  return doc.save();
}

const BOX: Rect = [105, 590, 470, 715];

function request(
  bytes: Uint8Array,
  ing: IngestResult,
  style: PdfExportStyle,
  areas: Array<{ page: number; rect: Rect }>,
  reps: ExportReplacement[] = [],
): ExportRequest {
  return {
    format: "pdf",
    bytes: bytes.slice().buffer,
    text: ing.text,
    replacements: reps,
    pdf: { style, pages: ing.pdf!.pages, redactFullPages: [], areas },
    scrubMetadata: true,
  };
}

/** Drawings of a page (paths at any depth, colours 0..255, page-space bounds) and red picture pixels in the file. */
function drawn(bytes: Uint8Array, pageIndex: number) {
  const fills: number[][] = [];
  const strokes: Array<{ color: number[]; bounds: Rect }> = [];
  withDocument(pdfium, bytes, (doc) =>
    doc.withPage(pageIndex, (page) => {
      const x = pdfium.x,
        o = pdfium.out;
      walkObjects(pdfium, page, (obj, type, toPage) => {
        if (type !== PAGEOBJ.PATH) return;
        x.FPDFPath_GetDrawMode(obj, o, o + 4);
        const [fillMode, stroke] = [pdfium.heap().i32[o >> 2], pdfium.heap().i32[(o >> 2) + 1]];
        const color = (get: typeof x.FPDFPageObj_GetFillColor) => {
          get(obj, o, o + 4, o + 8, o + 12);
          const u = pdfium.heap().u32;
          return [u[o >> 2], u[(o >> 2) + 1], u[(o >> 2) + 2]];
        };
        if (fillMode) fills.push(color(x.FPDFPageObj_GetFillColor));
        if (stroke)
          strokes.push({ color: color(x.FPDFPageObj_GetStrokeColor), bounds: objectBounds(pdfium, obj, toPage)! });
      });
    }),
  );
  return { fills, strokes, redPixels: redPixelPairs(bytes) };
}

const isBlue = (c: number[]) => c[2] > 230 && c[0] < 25;
const isBlack = (c: number[]) => c.every((v) => v === 0);

describe("exportPdf with area boxes (PDFium)", { timeout: 60_000 }, () => {
  for (const style of ["box", "replacement", "raster"] as const) {
    it(`${style}: text, picture pixels and the drawing under the box are gone, the rest stays`, async () => {
      const bytes = await samplePdf();
      const ing = ingestPdf(pdfium, bytes, OPTS);
      expect(ing.text).toContain("Jan Testowy");
      const before = drawn(bytes, 0);
      expect(before.redPixels).toBeGreaterThan(1000);
      expect(before.fills.some(isBlue)).toBe(true);
      expect(before.strokes.length).toBe(2);

      const res = await exportPdf(pdfium, request(bytes, ing, style, [{ page: 0, rect: BOX }]));
      expect(res.verify).toEqual({ checked: 1, leaked: 0, leakedSamples: [] });
      expect(res.warnings).toEqual([]);
      const out = pdfOutputText(pdfium, res.bytes);
      expect(out).not.toMatch(/Jan|Testowy/);
      const after = drawn(res.bytes, 0);
      expect(after.redPixels).toBe(0);
      expect(after.fills.some(isBlue)).toBe(false);
      if (style !== "raster") {
        expect(out).toContain("Podpis:");
        expect(out).toContain("Tekst zostaje na stronie.");
        expect(out).toContain("Sygnatura Adam Przykladowy");
        // the horizontal line lies 70% under the box: removed; the vertical one 18%: kept
        expect(after.strokes.map((st) => st.bounds[2] - st.bounds[0] < 5)).toEqual([true]);
        // the black box is drawn
        expect(after.fills.some(isBlack)).toBe(true);
      }
    });
  }

  it("redacts the right spot on a rotated page whose CropBox does not start at 0,0", async () => {
    const bytes = await samplePdf();
    const ing = ingestPdf(pdfium, bytes, OPTS);
    const p = ing.pdf!.pages[1];
    expect(p.rotate).toBe(90);
    expect(p.box[0]).toBeCloseTo(50);
    const ptext = ing.text.slice(p.start, p.end);
    const s = ptext.indexOf("Przykladowy");
    const g = { text: ptext, ...p.geom };
    const word = quadBounds(spanToQuads(g, s, s + "Przykladowy".length)[0]);
    const res = await exportPdf(
      pdfium,
      request(bytes, ing, "box", [{ page: 1, rect: [word[0] - 1, word[1] - 1, word[2] + 1, word[3] + 1] }]),
    );
    expect(res.verify.leaked).toBe(0);
    const out = pdfOutputText(pdfium, res.bytes).split("\f")[1];
    expect(out).not.toContain("Przykladowy");
    expect(out).toContain("Sygnatura Adam");
  });

  it("redacts the right spot on a page whose MediaBox does not start at 0,0 (moved to the origin in the output)", async () => {
    const bytes = await samplePdf();
    const ing = ingestPdf(pdfium, bytes, OPTS);
    const p = ing.pdf!.pages[2];
    expect(p.box).toEqual([100, 100, 495, 742]);
    const ptext = ing.text.slice(p.start, p.end);
    const s = ptext.indexOf("Przesunieta");
    const word = quadBounds(spanToQuads({ text: ptext, ...p.geom }, s, s + "Przesunieta".length)[0]);
    const area = { page: 2, rect: [word[0] - 1, word[1] - 1, word[2] + 1, word[3] + 1] as Rect };
    const res = await exportPdf(pdfium, request(bytes, ing, "box", [area]));
    expect(res.verify).toEqual({ checked: 1, leaked: 0, leakedSamples: [] });
    const out = pdfOutputText(pdfium, res.bytes).split("\f")[2];
    expect(out).not.toContain("Przesunieta");
    expect(out).toContain("Pracownik Ewa");
    expect(out).toContain("podpisuje");
    // the check compares the right place of the moved page: an engine that ignores the box is caught there
    ctl.skipAreas = true;
    try {
      const bad = await exportPdf(pdfium, request(bytes, ing, "box", [area]));
      expect(bad.verify).toEqual({ checked: 1, leaked: 1, leakedSamples: ["page 3, area box"] });
    } finally {
      ctl.skipAreas = false;
    }
  });

  it("a replacement under a box leaves no label text behind", async () => {
    const bytes = await samplePdf();
    const ing = ingestPdf(pdfium, bytes, OPTS);
    const s = ing.text.indexOf("Jan Testowy");
    const reps: ExportReplacement[] = [{ start: s, end: s + 11, replacement: "[PERSON_NAME_1]", label: "PERSON_NAME" }];
    const res = await exportPdf(pdfium, request(bytes, ing, "replacement", [{ page: 0, rect: BOX }], reps));
    expect(res.verify.leaked).toBe(0);
    expect(pdfOutputText(pdfium, res.bytes)).not.toContain("PERSON_NAME");
  });

  it("the output check fails loudly when text survives under a box", async () => {
    const bytes = await samplePdf();
    const ing = ingestPdf(pdfium, bytes, OPTS);
    ctl.skipAreas = true;
    try {
      const res = await exportPdf(pdfium, request(bytes, ing, "box", [{ page: 0, rect: BOX }]));
      expect(res.verify).toEqual({ checked: 1, leaked: 1, leakedSamples: ["page 1, area box"] });
      expect(res.warnings.join(" ")).toMatch(/Text can still be extracted under 1 area box\(es\) on page\(s\) 1/);
    } finally {
      ctl.skipAreas = false;
    }
  });

  it("warns about boxes on pages the document does not have", async () => {
    const bytes = await samplePdf();
    const ing = ingestPdf(pdfium, bytes, OPTS);
    const res = await exportPdf(pdfium, request(bytes, ing, "box", [{ page: 7, rect: BOX }]));
    expect(res.warnings.join(" ")).toMatch(/1 area box\(es\) lie outside/);
    expect(pdfOutputText(pdfium, res.bytes)).toContain("Jan Testowy");
  });
});
