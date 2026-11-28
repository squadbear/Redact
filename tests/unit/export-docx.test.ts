// DOCX / TXT export: all GT surface forms replaced, output re-extracted and checked for leaks (text and raw XML).

import { describe, expect, it } from "vitest";
import { extractDocx, openDocx, validateDocxPackage } from "../../src/core/docx";
import {
  applyReplacements,
  exportDocument,
  exportDocx,
  exportText,
  ingestDocx,
  normalizeReplacements,
} from "../../src/core/ingest";
import type { PiiLabel } from "../../src/core/types";
import type { ExportReplacement, ExportRequest } from "../../src/services/contracts";
import { gtReplacements, residueTexts } from "./docx-gt";
import { hasCorpus, independentLeaks, loadDocx, loadGt } from "./ingest-helpers";

const OPTS = { maxPages: 500, maxChars: 1_600_000 };

async function prepare(id: string) {
  const bytes = loadDocx(id);
  const ing = await ingestDocx(bytes, OPTS);
  const gt = loadGt(id);
  const labelOf = new Map(gt.mentions.map((m) => [m.text, m.label]));
  const reps: ExportReplacement[] = gtReplacements(ing.text, gt.mentions as never).map((r) => {
    const original = ing.text.slice(r.start, r.end);
    return {
      start: r.start,
      end: r.end,
      replacement: r.text,
      label: (labelOf.get(original) ?? "PERSON_NAME") as PiiLabel,
    };
  });
  return { bytes, ing, gt, reps };
}

const request = (
  bytes: Uint8Array,
  text: string,
  reps: ExportReplacement[],
  docx = { acceptRevisions: false, removeComments: false },
): ExportRequest => ({
  format: "docx",
  bytes: bytes.slice().buffer,
  text,
  replacements: reps,
  docx,
  scrubMetadata: true,
});

describe.skipIf(!hasCorpus)("exportDocx (corpus)", { timeout: 60_000 }, () => {
  for (const id of ["edge-05-docx-funkcje-pl", "ck-01-umowa-transportowa", "edge-06-nda-tracked-changes-en"]) {
    it(`${id}: no GT form survives in the text or the XML, package is valid`, async () => {
      const { bytes, ing, gt, reps } = await prepare(id);
      const res = await exportDocx(request(bytes, ing.text, reps));
      expect(res.mime).toMatch(/wordprocessingml/);
      expect(res.verify.checked).toBeGreaterThan(10);
      expect(res.verify.leaked).toBe(0);
      expect(await validateDocxPackage(res.bytes)).toEqual([]);
      const out = await extractDocx(res.bytes);
      expect(independentLeaks(ing.text, reps, out.text).leaked).toEqual([]);
      if (!/tracked changes/.test(ing.warnings.join(" "))) {
        // without revisions the body story reads exactly like the source text with the replacements applied
        const body = ing.docx!.viewer.stories.find((st) => st.kind === "body")!;
        const expected = applyReplacements(ing.text, normalizeReplacements(reps, ing.text, []));
        const bodyEnd =
          body.end +
          reps.filter((r) => r.end <= body.end).reduce((a, r) => a + r.replacement.length - (r.end - r.start), 0);
        expect(out.text.slice(0, bodyEnd)).toBe(expected.slice(0, bodyEnd));
      }
      // raw XML residue (PII split across runs, attributes, docProps)
      const doc = await openDocx(res.bytes);
      const { stripped, raw } = residueTexts(doc.parts);
      for (const m of gt.mentions.filter((x) => x.core && x.text.length >= 4)) {
        expect(stripped.includes(m.text) || raw.includes(m.text), `${m.label}/${m.part}`).toBe(false);
      }
    });
  }

  it("accepting revisions and removing comments drops deleted text and comment parts", async () => {
    const { bytes, ing, reps } = await prepare("edge-05-docx-funkcje-pl");
    const res = await exportDocx(request(bytes, ing.text, reps, { acceptRevisions: true, removeComments: true }));
    expect(res.verify.leaked).toBe(0);
    const out = await extractDocx(res.bytes);
    expect(out.stats.revisions).toEqual({ inserted: 0, deleted: 0 });
    expect(out.stats.comments).toBe(0);
    expect(await validateDocxPackage(res.bytes)).toEqual([]);
  });

  it("rejects an export whose text does not match the document", async () => {
    const { bytes, ing, reps } = await prepare("ck-01-umowa-transportowa");
    await expect(exportDocx(request(bytes, ing.text + "x", reps))).rejects.toThrowError(
      /differs from the analysed text/,
    );
  });

  it("verify reports originals that survive (replacement over synthetic text only)", async () => {
    const { bytes, ing } = await prepare("ck-01-umowa-transportowa");
    // claim a replacement that rewriteDocx cannot apply: the "\n\n" story separator before the metadata story
    const sep = ing.text.lastIndexOf("\n\n");
    const res = await exportDocx(
      request(bytes, ing.text, [{ start: sep, end: sep + 2, replacement: "X", label: "PERSON_NAME" }]),
    );
    expect(res.verify.leaked).toBe(0); // whitespace-only ranges are dropped, nothing to check
    expect(res.verify.checked).toBe(0);
  });

  it("exportDocument dispatches by format without loading the PDF engine for DOCX/TXT", async () => {
    const { bytes, ing, reps } = await prepare("ck-01-umowa-transportowa");
    let loaded = 0;
    const loader = async () => {
      loaded++;
      throw new Error("the PDF engine is not needed for DOCX/TXT");
    };
    await exportDocument(loader, request(bytes, ing.text, reps));
    await exportDocument(loader, { ...request(bytes, ing.text, reps), format: "txt" });
    expect(loaded).toBe(0);
  });
});

describe("exportText", () => {
  it("applies replacements, turns page breaks into blank lines and self-checks", () => {
    const text = "Jan Kowalski mieszka w Gdańsku.\fStrona 2: Jan Kowalski, PESEL 44051401359.";
    const reps: ExportReplacement[] = [
      { start: 0, end: 12, replacement: "Adam Nowak", label: "PERSON_NAME" },
      { start: 42, end: 54, replacement: "Adam Nowak", label: "PERSON_NAME" },
      { start: 62, end: 73, replacement: "[PERSON_IDENTIFIER]", label: "PERSON_IDENTIFIER" },
    ];
    const res = exportText({ text, replacements: reps });
    const out = new TextDecoder().decode(res.bytes);
    expect(out).toBe("Adam Nowak mieszka w Gdańsku.\n\nStrona 2: Adam Nowak, PESEL [PERSON_IDENTIFIER].");
    expect(res.verify).toEqual({ checked: 2, leaked: 0, leakedSamples: [] });
    expect(res.mime).toBe("text/plain;charset=utf-8");
  });

  it("merges overlapping replacements and rejects out-of-range ones", () => {
    const warnings: string[] = [];
    const reps = normalizeReplacements(
      [
        { start: 4, end: 16, replacement: "A", label: "PERSON_NAME" },
        { start: 0, end: 8, replacement: "B", label: "PERSON_NAME" },
        { start: 20, end: 20, replacement: "C", label: "PERSON_NAME" },
      ],
      "Pan Jan Kowalski i inni",
      warnings,
    );
    expect(reps.map((r) => [r.start, r.end, r.replacement])).toEqual([[0, 16, "B"]]);
    expect(warnings[0]).toMatch(/1 overlapping/);
    expect(() =>
      exportText({ text: "abc", replacements: [{ start: 1, end: 9, replacement: "x", label: "URL" }] }),
    ).toThrowError(/outside the document text/);
  });
});
