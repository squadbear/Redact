// Format sniffing, XMP parsing and the leak verifier (pure functions).

import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { DocxError } from "../../src/core/docx";
import {
  boundedIncludes,
  checkLeaks,
  detectFormatFromBytes,
  markdownExtension,
  normalizeForMatch,
  sniffFormat,
  xmpValues,
  zipEntryNames,
} from "../../src/core/ingest";
import { readableError } from "../../src/core/ingest/errors";
import { buildPageText, type RawLine } from "../../src/core/pdf/pagetext";

const enc = (s: string) => new TextEncoder().encode(s);

describe("format detection", () => {
  it("recognizes PDF by header (even after leading garbage), regardless of extension", () => {
    expect(detectFormatFromBytes(enc("%PDF-1.7\n..."), "scan.bin")).toEqual({ format: "pdf" });
    expect(detectFormatFromBytes(enc("\n\n  %PDF-1.4"), "a.pdf")).toEqual({ format: "pdf" });
    expect(detectFormatFromBytes(enc("hello"), "a.pdf").format).toBeNull();
  });

  it("recognizes DOCX by ZIP entries and explains other ZIP-based formats", () => {
    const docx = zipSync({ "[Content_Types].xml": strToU8("<Types/>"), "word/document.xml": strToU8("<w:document/>") });
    expect(zipEntryNames(docx, 0)).toEqual(["[Content_Types].xml", "word/document.xml"]);
    expect(detectFormatFromBytes(docx, "umowa (1).zip")).toEqual({ format: "docx" });
    const odt = zipSync({
      mimetype: strToU8("application/vnd.oasis.opendocument.text"),
      "content.xml": strToU8("<x/>"),
    });
    expect(detectFormatFromBytes(odt, "a.odt")).toMatchObject({
      format: null,
      reason: expect.stringMatching(/OpenDocument/),
    });
    // tail-only detection (services read the last bytes of a File)
    const tail = docx.subarray(docx.length - 200);
    expect(zipEntryNames(tail, docx.length - 200)).toEqual(["[Content_Types].xml", "word/document.xml"]);
    expect(zipEntryNames(docx.subarray(docx.length - 30), docx.length - 30)).toBeNull(); // directory not in the tail
    expect(sniffFormat(docx.subarray(0, 8), "x.docx", null)).toEqual({ format: "docx" });
  });

  it("accepts text and Markdown files by extension unless they look binary", () => {
    expect(detectFormatFromBytes(enc("Jan Kowalski"), "n.txt")).toEqual({ format: "txt" });
    for (const name of ["n.text", "README.md", "notatka.MARKDOWN"])
      expect(detectFormatFromBytes(enc("# Umowa\n\n**Jan Kowalski**"), name)).toEqual({ format: "txt" });
    expect(detectFormatFromBytes(new Uint8Array([1, 0, 2]), "n.txt")).toMatchObject({
      format: null,
      reason: expect.stringMatching(/binary data/),
    });
    expect(detectFormatFromBytes(new Uint8Array([1, 0, 2]), "n.md").format).toBeNull();
    expect(detectFormatFromBytes(enc("{\\rtf1"), "n.rtf")).toMatchObject({ reason: expect.stringMatching(/RTF/) });
    expect(detectFormatFromBytes(enc("GIF89a"), "photo.gif")).toMatchObject({
      reason: expect.stringMatching(/Unsupported file type.*Markdown/),
    });
  });

  it("tells Markdown file names from other text files", () => {
    expect(markdownExtension("notatka.md")).toBe("md");
    expect(markdownExtension("Notatka.Markdown")).toBe("markdown");
    expect(markdownExtension("notatka.txt")).toBeNull();
    expect(markdownExtension("md")).toBeNull();
  });
});

describe("readableError", () => {
  it("keeps our errors, wraps engine errors, maps memory failures to LimitError", () => {
    const own = Object.assign(new Error("x"), { name: "LimitError" });
    expect(readableError(own, "ctx")).toBe(own);
    const wrapped = readableError(
      new Error("Error: cannot find object in xref (12 0 R)\nstack"),
      "Could not read a.pdf",
    );
    expect(wrapped).toMatchObject({
      name: "IngestError",
      message: "Could not read a.pdf: cannot find object in xref (12 0 R)",
    });
    expect(readableError(wrapped, "Could not read a.pdf")).toBe(wrapped); // no double prefix
    expect(readableError(new TypeError("x is undefined"), "Export failed", "ExportError")).toMatchObject({
      name: "ExportError",
      message: "Export failed: x is undefined",
    });
    expect(readableError(new RangeError("Array buffer allocation failed"), "Could not read a.pdf").name).toBe(
      "LimitError",
    );
    expect(readableError(new DocxError("bad zip"), "Could not read a.docx")).toMatchObject({
      name: "IngestError",
      message: "Could not read a.docx: bad zip",
    });
  });
});

describe("xmpValues", () => {
  it("extracts element and attribute values, skips dates and ids", () => {
    const xml = `<?xpacket begin=""?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description rdf:about="" pdf:Producer="Word &amp; Co" xmp:CreateDate="2025-01-01" xmpMM:DocumentID="uuid:1">
      <dc:creator><rdf:Seq><rdf:li>Jan Kowalski</rdf:li></rdf:Seq></dc:creator><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Umowa</rdf:li></rdf:Alt></dc:title>
      <xmp:ModifyDate>2025-02-02</xmp:ModifyDate><pdfx:Klient>ACME</pdfx:Klient></rdf:Description></rdf:RDF></x:xmpmeta>`;
    expect(xmpValues(xml)).toEqual([
      { field: "pdf:Producer", value: "Word & Co" },
      { field: "dc:creator", value: "Jan Kowalski" },
      { field: "dc:title", value: "Umowa" },
      { field: "pdfx:Klient", value: "ACME" },
    ]);
  });
});

describe("leak verifier", () => {
  it("normalizes whitespace and line-break hyphenation, matches whole words only", () => {
    expect(normalizeForMatch(" Pietr-\nzaka\f  i Anna ")).toBe("Pietrzaka i Anna");
    expect(boundedIncludes("Annales i Anna.", "Anna")).toBe(true);
    expect(boundedIncludes("Annales", "Anna")).toBe(false);
    expect(boundedIncludes("tel. +48 600", "+48 600")).toBe(true);
  });

  it("counts replaced originals that remain, ignores ones the user kept and short ones", () => {
    const src = "Jan Kowalski i Ewa. Jan Kowalski podpisał. Anna Nowak.";
    const reps = [
      { start: 0, end: 12, replacement: "[P]" }, // Jan Kowalski (one occurrence kept unreplaced below)
      { start: 15, end: 18, replacement: "[P]" }, // "Ewa" (3 chars: checked)
      { start: 43, end: 53, replacement: "[P]" }, // Anna Nowak
    ];
    expect(checkLeaks(src, reps, "[P] i [P]. Jan Kowalski podpisał. [P].")).toEqual({
      checked: 2,
      leaked: 0,
      leakedSamples: [],
    });
    expect(checkLeaks(src, reps, "[P] i Ewa. Jan Kowalski podpisał. Anna\nNowak.")).toEqual({
      checked: 2,
      leaked: 2,
      leakedSamples: ["Ewa", "Anna Nowak"],
    });
    // originals contained in a replacement string are not leaks (placeholder equal to another original)
    expect(
      checkLeaks(
        "Ewa Lis, Jan Lis",
        [
          { start: 0, end: 7, replacement: "Jan Lis" },
          { start: 9, end: 16, replacement: "Ola Lis" },
        ],
        "Jan Lis, Ola Lis",
      ).leaked,
    ).toBe(0);
  });
});

describe("pagetext: hyphen at a line break inside an e-mail / URL is kept", () => {
  const line = (text: string, y: number): RawLine => {
    const chars = [...text];
    return {
      ox: 0,
      oy: y,
      dx: 1,
      dy: 0,
      vMin: -2,
      vMax: 8,
      chars,
      u: chars.flatMap((_, i) => [i * 5, i * 5 + 5]),
      block: 0,
      size: 10,
    };
  };
  it("joins a word but not an address", () => {
    expect(buildPageText([line("adres i.nowak@poczta-", 100), line("prywatna.pl i", 88)]).text).toBe(
      "adres i.nowak@poczta-prywatna.pl i",
    );
    expect(buildPageText([line("strona www.kancelaria-", 100), line("prawna.pl", 88)]).text).toBe(
      "strona www.kancelaria-prawna.pl",
    );
    expect(buildPageText([line("powoda Pietr-", 100), line("zaka.", 88)]).text).toBe("powoda Pietrzaka.");
  });
});
