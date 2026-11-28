// DOCX / TXT ingest: text, segments, metadata fields and limits on the corpus and small fixtures.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { chunkText, decodeText, ingestDocument, ingestDocx, ingestText } from "../../src/core/ingest";
import type { IngestResult } from "../../src/services/contracts";
import { countForms } from "./docx-gt";
import { CORPUS, hasCorpus, loadDocx, loadGt } from "./ingest-helpers";

const OPTS = { maxPages: 500, maxChars: 1_600_000 };
// DOCX / TXT never load the PDF engine
const load = async (): Promise<never> => {
  throw new Error("the PDF engine is not needed here");
};

function checkSegments(r: IngestResult, max = 4000) {
  expect(r.segments[0].start).toBe(0);
  expect(r.segments[r.segments.length - 1].end).toBe(r.text.length);
  for (let i = 0; i < r.segments.length; i++) {
    const s = r.segments[i];
    expect(s.index).toBe(i);
    expect(s.end - s.start).toBeLessThanOrEqual(max);
    if (i) expect(s.start).toBe(r.segments[i - 1].end);
  }
}

describe.skipIf(!hasCorpus)("ingestDocx (corpus)", { timeout: 60_000 }, () => {
  it("edge-05: every GT mention of every part is in the text; metadata fields and warnings", async () => {
    const id = "edge-05-docx-funkcje-pl";
    const r = await ingestDocx(loadDocx(id), OPTS);
    expect(r.format).toBe("docx");
    checkSegments(r);
    const gt = loadGt(id);
    const found = countForms(
      r.text,
      gt.mentions.map((m) => m.text),
    );
    const missing = gt.mentions.filter((m) => !found.get(m.text));
    expect(missing.map((m) => `${m.label}/${m.part}`)).toEqual([]);
    const parts = new Set(gt.mentions.map((m) => m.part));
    for (const p of [
      "header",
      "footer",
      "footnote",
      "comment",
      "tracked-insert",
      "tracked-delete",
      "textbox",
      "table",
      "metadata",
    ])
      expect(parts.has(p)).toBe(true);
    // metadata: authors from core.xml / revisions / comments
    const meta = gt.mentions.filter((m) => m.part === "metadata").map((m) => m.text);
    for (const v of meta) expect(r.metadata.some((f) => f.value.includes(v))).toBe(true);
    expect(r.metadata.some((f) => f.field === "docx.core.creator")).toBe(true);
    expect(r.metadata.some((f) => f.field === "docx.revision.author")).toBe(true);
    expect(r.metadata.some((f) => f.field === "docx.comment.author")).toBe(true);
    expect(r.warnings.join(" ")).toMatch(/tracked changes/);
    expect(r.docx!.viewer.text).toBe(r.text);
    expect(r.pageCount).toBeGreaterThanOrEqual(1);
  });

  it("tracked deletions and insertions that touch are separated (no '+48 698 141 877698 141 877')", async () => {
    for (const id of ["edge-05-docx-funkcje-pl", "edge-06-nda-tracked-changes-en"]) {
      const gt = loadGt(id);
      const r = await ingestDocx(loadDocx(id), OPTS);
      const ms = gt.mentions;
      let pairs = 0;
      for (let i = 1; i < ms.length; i++) {
        const a = ms[i - 1],
          b = ms[i];
        if (a.part !== "tracked-delete" || b.part !== "tracked-insert" || gt.plainText.slice(a.end, b.start).trim())
          continue;
        pairs++;
        expect(r.text).not.toContain(a.text + b.text);
        expect(r.text).toMatch(new RegExp(`${a.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(; |\\s)`));
      }
      expect(pairs).toBeGreaterThan(0);
    }
  });

  it("every corpus DOCX up to 100 pages: all GT mentions found", async () => {
    const manifest = JSON.parse(readFileSync(resolve(CORPUS, "manifest.json"), "utf8")) as {
      documents: Array<{ id: string; format: string; pages: number }>;
    };
    const docs = manifest.documents.filter((d) => d.format === "docx" && d.pages <= 100);
    expect(docs.length).toBeGreaterThan(10);
    const problems: string[] = [];
    for (const d of docs) {
      const r = await ingestDocx(loadDocx(d.id), OPTS);
      const gt = loadGt(d.id);
      const found = countForms(
        r.text,
        gt.mentions.map((m) => m.text),
      );
      const missing = gt.mentions.filter((m) => !found.get(m.text));
      if (missing.length) problems.push(`${d.id}: ${missing.map((m) => `${m.label}/${m.part}`).join(", ")}`);
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it("ck-01: GT coverage, paragraph-aligned segments", async () => {
    const id = "ck-01-umowa-transportowa";
    const r = await ingestDocx(loadDocx(id), OPTS);
    checkSegments(r);
    const gt = loadGt(id);
    const found = countForms(
      r.text,
      gt.mentions.map((m) => m.text),
    );
    expect(gt.mentions.filter((m) => !found.get(m.text))).toEqual([]);
    for (const s of r.segments.slice(1)) expect(r.text[s.start - 1]).toBe("\n"); // cut after a paragraph end
  });

  it("scale-050p: 50 pages, segments of whole paragraphs", async () => {
    const r = await ingestDocx(loadDocx("scale-050p-docx"), OPTS);
    expect(r.pageCount).toBe(50);
    checkSegments(r);
    expect(r.segments.length).toBeGreaterThan(30);
  });

  it("enforces page and character limits with LimitError", async () => {
    await expect(ingestDocx(loadDocx("scale-050p-docx"), { maxPages: 20, maxChars: 1e9 })).rejects.toThrowError(
      /about 50 pages; the limit is 20/,
    );
    await expect(ingestDocx(loadDocx("scale-050p-docx"), { maxPages: 500, maxChars: 10_000 })).rejects.toHaveProperty(
      "name",
      "LimitError",
    );
  });
});

describe("ingestDocument: format errors", () => {
  it("legacy .doc and encrypted Office files get readable reasons", async () => {
    const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
    await expect(ingestDocument(load, ole, "umowa.doc", OPTS)).rejects.toThrowError(/Word 97-2003/);
    await expect(ingestDocument(load, ole, "umowa.docx", OPTS)).rejects.toThrowError(/password-protected/);
  });

  it("a ZIP that is not a Word document is rejected", async () => {
    const zip = zipSync({ "xl/workbook.xml": strToU8("<x/>"), "[Content_Types].xml": strToU8("<Types/>") });
    await expect(ingestDocument(load, zip, "a.docx", OPTS)).rejects.toThrowError(/Excel/);
    const broken = zipSync({ "[Content_Types].xml": strToU8("<Types/>"), "word/document.xml": strToU8("<w:document") });
    await expect(ingestDocument(load, broken, "b.docx", OPTS)).rejects.toThrow(
      /Could not read “b.docx”|not a readable Word document/,
    );
  });
});

describe("ingestText", () => {
  it("decodes UTF-8 / UTF-16 BOMs and Windows-1250, normalizes line endings", () => {
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x41])).text).toBe("A");
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0x05, 0x01])).text).toBe("Aą");
    const cp1250 = new Uint8Array([0x9c, 0xb9, 0xea, 0x3f]); // "śąę?" in Windows-1250, invalid UTF-8
    expect(decodeText(cp1250)).toEqual({ text: "śąę?", encoding: "windows-1250" });
    const r = ingestText(new TextEncoder().encode("Jan Kowalski\r\nul. Hoża 9\r\n"), OPTS);
    expect(r.text).toBe("Jan Kowalski\nul. Hoża 9\n");
    expect(r.format).toBe("txt");
    expect(r.segments).toEqual([{ index: 0, start: 0, end: r.text.length }]);
  });

  it("is reached through ingestDocument for .txt files", async () => {
    const r = await ingestDocument(load, new TextEncoder().encode("PESEL 44051401359"), "notatka.txt", OPTS);
    expect(r.text).toBe("PESEL 44051401359");
  });
});

describe("chunkText", () => {
  it("cuts after line breaks, keeps chunks <= max, covers everything", () => {
    const para = (n: number) => "Zdanie numer " + n + ". " + "x".repeat(50) + "\n";
    const text = Array.from({ length: 200 }, (_, i) => para(i)).join("");
    const segs = chunkText(text, 1000);
    expect(segs[0].start).toBe(0);
    expect(segs[segs.length - 1].end).toBe(text.length);
    segs.forEach((s, i) => {
      expect(s.end - s.start).toBeLessThanOrEqual(1000);
      expect(text[s.end - 1]).toBe("\n");
      if (i < segs.length - 1) expect(s.end - s.start).toBeGreaterThan(500);
    });
  });

  it("splits one long paragraph at sentence ends, then at spaces, never inside a surrogate pair", () => {
    const sentences = Array.from({ length: 100 }, (_, i) => `To jest zdanie ${i} o pewnej długości.`).join(" ");
    for (const s of chunkText(sentences, 300).slice(0, -1)) expect(sentences.slice(s.end - 2, s.end)).toBe(". ");
    const words = Array.from({ length: 300 }, () => "słowo").join(" ");
    for (const s of chunkText(words, 100).slice(0, -1)) expect(words[s.end - 1]).toBe(" ");
    const emoji = "😀".repeat(300);
    for (const s of chunkText(emoji, 101)) expect(emoji.codePointAt(s.start)).toBe(0x1f600);
    expect(chunkText("")).toEqual([{ index: 0, start: 0, end: 0 }]);
  });
});
