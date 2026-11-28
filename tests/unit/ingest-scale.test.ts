// Scale timings (Node, not a browser): ingest + export + self-check for the scale collection, 1..500 pages.
// Opt-in: PSEUDOANO_SCALE=1 pnpm exec vitest run tests/unit/ingest-scale.test.ts   (writes PSEUDOANO_SCALE_OUT if set)

import { writeFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { exportDocx, exportPdf, ingestDocx, ingestPdf, pdfOutputText } from "../../src/core/ingest";
import type { Pdfium } from "../../src/core/pdf/pdfium";
import type { PiiLabel } from "../../src/core/types";
import type { ExportReplacement, PdfExportStyle } from "../../src/services/contracts";
import { gtReplacements } from "./docx-gt";
import { hasCorpus, labelToken, loadDocx, loadGt, loadPdf, locateGtInPdfText, toReplacements } from "./ingest-helpers";
import { pdfiumEngine } from "./pdfium-helpers";

const SIZES = (process.env.PSEUDOANO_SCALE_SIZES ?? "001,010,050,100,500").split(",");
const OPTS = { maxPages: 500, maxChars: 1_600_000 };
const rows: Record<string, unknown>[] = [];
const ms = (t: number) => Math.round(performance.now() - t);
let pdfium: Pdfium;
beforeAll(async () => {
  pdfium = await pdfiumEngine();
});

describe.skipIf(!hasCorpus || !process.env.PSEUDOANO_SCALE)("scale timings (Node)", () => {
  for (const n of SIZES) {
    it(`scale-${n}p pdf`, async () => {
      const id = `scale-${n}p-pdf`;
      const bytes = loadPdf(id);
      let t = performance.now();
      const ing = ingestPdf(pdfium, bytes, OPTS);
      const ingestMs = ms(t);
      const { spans } = locateGtInPdfText(loadGt(id), ing.text);
      const reps = toReplacements(spans, labelToken as never);
      const row: Record<string, unknown> = {
        id,
        pages: ing.pageCount,
        chars: ing.text.length,
        replacements: reps.length,
        ingestMs,
        rssMB: Math.round(process.memoryUsage().rss / 1048576),
      };
      const styles: PdfExportStyle[] = Number(n) <= 100 ? ["box", "replacement", "raster"] : ["box", "replacement"];
      for (const style of styles) {
        t = performance.now();
        const res = await exportPdf(pdfium, {
          format: "pdf",
          bytes: bytes.slice().buffer,
          text: ing.text,
          replacements: reps,
          pdf: { style, pages: ing.pdf!.pages, redactFullPages: [] },
          scrubMetadata: true,
        });
        row[`${style}Ms`] = ms(t);
        row[`${style}KB`] = Math.round(res.bytes.length / 1024);
        row[`${style}Leaked`] = res.verify.leaked;
        expect(res.verify.leaked).toBe(0);
        if (style === "box") {
          t = performance.now();
          pdfOutputText(pdfium, res.bytes);
          row.reextractMs = ms(t);
        }
      }
      row.rssAfterMB = Math.round(process.memoryUsage().rss / 1048576);
      rows.push(row);
    }, 600_000);

    it(`scale-${n}p docx`, async () => {
      const id = `scale-${n}p-docx`;
      const bytes = loadDocx(id);
      let t = performance.now();
      const ing = await ingestDocx(bytes, OPTS);
      const ingestMs = ms(t);
      const gt = loadGt(id);
      const labelOf = new Map(gt.mentions.map((m) => [m.text, m.label]));
      const reps: ExportReplacement[] = gtReplacements(ing.text, gt.mentions as never).map((r) => ({
        start: r.start,
        end: r.end,
        replacement: r.text,
        label: (labelOf.get(ing.text.slice(r.start, r.end)) ?? "PERSON_NAME") as PiiLabel,
      }));
      t = performance.now();
      const res = await exportDocx({
        format: "docx",
        bytes: bytes.slice().buffer,
        text: ing.text,
        replacements: reps,
        docx: { acceptRevisions: false, removeComments: false },
        scrubMetadata: true,
      });
      const exportMs = ms(t);
      expect(res.verify.leaked).toBe(0);
      rows.push({
        id,
        pages: ing.pageCount,
        chars: ing.text.length,
        segments: ing.segments.length,
        replacements: reps.length,
        ingestMs,
        exportMs,
        outKB: Math.round(res.bytes.length / 1024),
        leaked: res.verify.leaked,
      });
    }, 600_000);
  }

  it("report", () => {
    if (process.env.PSEUDOANO_SCALE_OUT) writeFileSync(process.env.PSEUDOANO_SCALE_OUT, JSON.stringify(rows, null, 1));
    expect(rows.length).toBe(SIZES.length * 2);
  });
});
