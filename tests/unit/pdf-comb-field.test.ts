// Boxed ("comb") form fields end to end: an identifier typed one digit per box, each digit its own text object and
// not in reading order, must be read as one number, detected by its rule and removed by redaction.
// The PDF is built here; 44051401359 is the published example PESEL, not a real person's.

import { PDFDocument, StandardFonts } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { detectRules, isValidPesel } from "../../src/core/detect/rules";
import { exportPdf, ingestPdf, pdfOutputText } from "../../src/core/ingest";
import type { Pdfium } from "../../src/core/pdf/pdfium";
import type { ExportReplacement, ExportRequest, PdfExportStyle } from "../../src/services/contracts";
import { pdfiumEngine } from "./pdfium-helpers";

const PESEL = "44051401359";
const ORDER = [9, 7, 5, 10, 8, 6, 4, 2, 0, 1, 3]; // the order the digits are written in the file
const OPTS = { maxPages: 500, maxChars: 1_600_000 };
let pdfium: Pdfium;
beforeAll(async () => {
  pdfium = await pdfiumEngine();
});

async function form(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  page.drawText("Wniosek o wydanie zaswiadczenia", { x: 50, y: 760, size: 14, font });
  page.drawText("Numer PESEL", { x: 300, y: 680, size: 10, font });
  for (const n of ORDER) page.drawText(PESEL[n], { x: 395 + n * 14.9, y: 679, size: 10, font });
  page.drawText("Miejscowosc i data: Testowo, dnia 2 stycznia 2024 r.", { x: 50, y: 640, size: 10, font });
  return doc.save();
}

describe("boxed form field (PESEL, one digit per box)", { timeout: 30_000 }, () => {
  it("is read as one number and detected", async () => {
    expect(isValidPesel(PESEL)).toBe(true);
    const ing = ingestPdf(pdfium, await form(), OPTS);
    expect(ing.text).toContain(PESEL);
    const at = ing.text.indexOf(PESEL);
    const span = detectRules(ing.text).find((s) => s.start === at && s.end === at + PESEL.length);
    expect(span).toMatchObject({ label: "PERSON_IDENTIFIER", validated: true });
  });

  for (const style of ["box", "replacement"] as const satisfies readonly PdfExportStyle[]) {
    it(`is removed by redaction (${style}); the rest of the page stays`, async () => {
      const bytes = await form();
      const ing = ingestPdf(pdfium, bytes, OPTS);
      const at = ing.text.indexOf(PESEL);
      const reps: ExportReplacement[] = [
        { start: at, end: at + PESEL.length, replacement: "[PERSON_IDENTIFIER_1]", label: "PERSON_IDENTIFIER" },
      ];
      const req: ExportRequest = {
        format: "pdf",
        bytes: bytes.slice().buffer,
        text: ing.text,
        replacements: reps,
        pdf: { style, pages: ing.pdf!.pages, redactFullPages: [] },
        scrubMetadata: true,
      };
      const res = await exportPdf(pdfium, req);
      expect(res.verify.leaked).toBe(0);
      const out = pdfOutputText(pdfium, res.bytes);
      // none of the eleven separately drawn digits is left: not as a number, not as stray characters on that row
      expect(out.replace(/\s/g, "")).not.toContain(PESEL);
      expect(out).toContain("Numer PESEL");
      expect(out).toContain("Testowo");
      const digitsLeft = out
        .replace(/2 stycznia 2024/, "")
        .replace(/\[PERSON_IDENTIFIER_1\]/, "")
        .replace(/\D/g, "");
      expect(digitsLeft).toBe("");
    });
  }
});
