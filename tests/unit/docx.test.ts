// DOCX pipeline: XML scanner, ZIP, extraction with offset map, rewrite (anonymize/pseudonymize), package validity.
// Uses the generated corpus (tests/corpus/out, run `node scripts/corpus/generate.mjs` first) and hand-written
// fixtures for features the corpus lacks (tests/unit/docx-fixtures.ts).

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import mammoth from "mammoth";
import { describe, expect, it } from "vitest";
import {
  DocxError,
  type DocxExtraction,
  extractDocx,
  F_BOLD,
  F_DEL,
  F_INS,
  openDocx,
  type StoryKind,
  segmentAt,
} from "../../src/core/docx/extract";
import { rewriteDocx } from "../../src/core/docx/rewrite";
import { checkWellFormed, validateDocxPackage } from "../../src/core/docx/validate";
import {
  applyEdits,
  decodeXml,
  escapeXmlAttr,
  escapeXmlText,
  TOK_CLOSE,
  TOK_EOF,
  TOK_OPEN,
  XmlScanner,
} from "../../src/core/docx/xml";
import { crc32, fflateInflater, nativeInflater, writeZip, ZipArchive } from "../../src/core/docx/zip";
import { buildPrefixedDocx, buildTortureDocx } from "./docx-fixtures";
import {
  applyToString,
  countForms,
  coverageByPart,
  findOccurrences,
  type GtDoc,
  gtReplacements,
  residueTexts,
} from "./docx-gt";

const ROOT = resolve(import.meta.dirname, "../..");
const CORPUS = resolve(ROOT, "tests/corpus/out");
const hasCorpus = existsSync(resolve(CORPUS, "manifest.json"));
const manifest = hasCorpus ? JSON.parse(readFileSync(resolve(CORPUS, "manifest.json"), "utf8")) : { documents: [] };
const docxIds: string[] = manifest.documents
  .filter((d: { format: string }) => d.format === "docx")
  .map((d: { id: string }) => d.id);
const loadDocx = (id: string) => new Uint8Array(readFileSync(resolve(CORPUS, `docx/${id}.docx`)));
const loadGt = (id: string): GtDoc => JSON.parse(readFileSync(resolve(CORPUS, `gt/${id}.json`), "utf8"));

/** GT part -> story kind the mention must be extracted into. */
const STORY_OF: Record<string, StoryKind> = {
  body: "body",
  table: "body",
  textbox: "body",
  "tracked-insert": "body",
  "tracked-delete": "body",
  header: "header",
  footer: "footer",
  footnote: "footnotes",
  comment: "comments",
  metadata: "metadata",
};

/** Text of part-backed stories (everything before the synthetic fields/links/alt/metadata stories). */
function partText(ex: Pick<DocxExtraction, "text" | "stories">): string {
  const ss = ex.stories.filter((s) => !["fields", "links", "alt", "metadata"].includes(s.kind));
  return ss.length ? ex.text.slice(0, ss[ss.length - 1].end) : "";
}

/** Occurrences of `form` inside stories of `kind`, with the segments covering each occurrence. */
function located(ex: DocxExtraction, form: string, kind: StoryKind) {
  const out: { start: number; end: number; revs: Set<number | undefined>; textbox: boolean }[] = [];
  for (const o of findOccurrences(ex.text, [form])) {
    const st = ex.stories.find((s) => s.start <= o.start && o.end <= s.end);
    if (st?.kind !== kind) continue;
    const segs = ex.segments.slice(segmentAt(ex.segments, o.start)).filter((s) => s.start < o.end);
    const p = ex.paragraphs.find((p) => p.start <= o.start && o.end <= p.end);
    out.push({ ...o, revs: new Set(segs.map((s) => s.rev)), textbox: !!p?.textbox });
  }
  return out;
}

async function mammothText(bytes: Uint8Array): Promise<string> {
  const r = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
  return r.value;
}

// -----------------------------------------------------------------------------------------------------------------

describe("xml scanner", () => {
  it("reports tags with offsets, honours quotes, skips comments/PI/CDATA", () => {
    const xml = `<?xml version="1.0"?><!-- c --><a x="1>2" y='q'><b/><![CDATA[<x>]]><c>t&amp;</c></a>`;
    const sc = new XmlScanner(xml);
    const ev: string[] = [];
    for (let t = sc.next(); t !== TOK_EOF; t = sc.next()) {
      if (t === TOK_OPEN)
        ev.push(
          `<${sc.name}${sc.selfClosing ? "/" : ""}${sc.name === "a" ? ` x=${sc.attr("x")} y=${sc.attr("y")}` : ""}>`,
        );
      else if (t === TOK_CLOSE) ev.push(`</${sc.name}>`);
    }
    expect(ev).toEqual(["<a x=1>2 y=q>", "<b/>", "<c>", "</c>", "</a>"]);
  });

  it("decodes and escapes entities", () => {
    expect(decodeXml("a &amp; b &lt;c&gt; &quot;&apos; &#260;&#x17A;")).toBe(`a & b <c> "' Ąź`);
    expect(escapeXmlText("a & <b>")).toBe("a &amp; &lt;b&gt;");
    expect(escapeXmlAttr('x"\ty')).toBe("x&quot;&#9;y");
    expect(decodeXml(escapeXmlAttr('Nowak & "Syn"\n'))).toBe('Nowak & "Syn"\n');
  });

  it("applies edits and drops edits contained in a wider removal", () => {
    expect(
      applyEdits("0123456789", [
        { start: 2, end: 4, text: "x" },
        { start: 6, end: 6, text: "+" },
      ]),
    ).toBe("01x45+6789");
    expect(
      applyEdits("0123456789", [
        { start: 1, end: 8, text: "" },
        { start: 3, end: 5, text: "y" },
      ]),
    ).toBe("089");
    expect(() =>
      applyEdits("0123456789", [
        { start: 1, end: 5, text: "" },
        { start: 3, end: 7, text: "" },
      ]),
    ).toThrow();
  });

  it("checkWellFormed catches broken XML", () => {
    expect(checkWellFormed("<a><b/></a>")).toBeNull();
    expect(checkWellFormed("<a><b></a>")).not.toBeNull();
    expect(checkWellFormed("<a x='1' x='2'/>")).not.toBeNull();
    expect(checkWellFormed("<a>&nbsp;</a>")).not.toBeNull();
  });
});

describe("zip", () => {
  it("crc32 matches the standard check value", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("copies untouched entries raw and round-trips new ones", async () => {
    const src = buildTortureDocx().bytes;
    const z = new ZipArchive(src);
    const doc = z.get("word/document.xml")!;
    const out = await writeZip(
      z.entries.map((e) =>
        e.name === "word/styles.xml"
          ? { name: e.name, data: new TextEncoder().encode("<x/>"), like: e }
          : { name: e.name, copy: e, from: z },
      ),
    );
    const z2 = new ZipArchive(out);
    expect(z2.entries.map((e) => e.name)).toEqual(z.entries.map((e) => e.name));
    expect(Buffer.from(z2.raw(z2.get("word/document.xml")!)).equals(Buffer.from(z.raw(doc)))).toBe(true);
    expect(new TextDecoder().decode(await z2.read("word/styles.xml"))).toBe("<x/>");
    // native and fflate inflate agree
    const e = z.get("word/document.xml")!;
    expect(
      Buffer.from(await nativeInflater(z.raw(e), e.size)).equals(Buffer.from(await fflateInflater(z.raw(e), e.size))),
    ).toBe(true);
  });

  it("rejects non-OOXML input", async () => {
    await expect(extractDocx(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]))).rejects.toThrow(
      DocxError,
    );
    await expect(extractDocx(new TextEncoder().encode("hello"))).rejects.toThrow(DocxError);
  });
});

describe.skipIf(!hasCorpus)("extraction (corpus)", () => {
  it("maps every segment exactly back to its XML", async () => {
    for (const id of docxIds.filter((x) => !x.startsWith("scale-") || x === "scale-010p-docx")) {
      const doc = await openDocx(loadDocx(id));
      const ex = doc.extraction;
      for (const s of ex.segments) {
        if (s.kind === "char") continue;
        const v = decodeXml(doc.parts[s.part].xml.slice(s.xs, s.xe)).replace(/[\t\n\r]/g, " ");
        expect(v, `${id} segment ${s.start}`).toBe(ex.text.slice(s.start, s.end));
      }
    }
  }, 120_000);

  it("finds 100% of GT mentions in every corpus DOCX", async () => {
    for (const id of docxIds) {
      const ex = await extractDocx(loadDocx(id));
      const { rows } = coverageByPart(ex.text, loadGt(id));
      for (const r of rows) expect(r.present, `${id} ${r.part}`).toBe(r.mentions);
    }
  }, 300_000);

  it.each(["edge-05-docx-funkcje-pl", "edge-06-nda-tracked-changes-en"])(
    "%s: every GT mention is in the right story with the right revision state",
    async (id) => {
      const ex = await extractDocx(loadDocx(id));
      const gt = loadGt(id);
      for (const m of gt.mentions) {
        const occ = located(ex, m.text, STORY_OF[m.part]);
        expect(occ.length, `${m.part} ${m.text}`).toBeGreaterThan(0);
        if (m.part === "tracked-delete")
          expect(
            occ.some((o) => o.revs.size === 1 && o.revs.has(2)),
            m.text,
          ).toBe(true);
        if (m.part === "tracked-insert")
          expect(
            occ.some((o) => o.revs.size === 1 && o.revs.has(1)),
            m.text,
          ).toBe(true);
        if (m.part === "textbox")
          expect(
            occ.some((o) => o.textbox),
            m.text,
          ).toBe(true);
      }
    },
  );

  it("edge-05: split runs keep formatting runs, deleted/inserted runs are flagged, metadata is deduplicated", async () => {
    const ex = await extractDocx(loadDocx("edge-05-docx-funkcje-pl"));
    const i = ex.text.indexOf("Janem Kowalskim");
    const p = ex.paragraphs.find((p) => p.start <= i && i < p.end)!;
    const r = p.runs.find((r) => r.start <= i && i < r.end)!;
    expect(r.f & F_BOLD).toBeTruthy();
    expect(ex.text).toContain("Ewy Szymańskiej; apl. radc."); // revision separator between deleted and inserted text
    const del = ex.paragraphs
      .flatMap((p) => p.runs)
      .filter((r) => r.f & F_DEL)
      .map((r) => ex.text.slice(r.start, r.end));
    expect(del.some((d) => d.includes("Ewy Szymańskiej"))).toBe(true);
    expect(ex.paragraphs.flatMap((p) => p.runs).some((r) => r.f & F_INS)).toBe(true);
    expect(countForms(ex.text, ["Paweł Mazur"]).get("Paweł Mazur")).toBe(1); // 8 revisions + lastModifiedBy -> 1 line
    expect(ex.metadata.creator).toBe("Ewa Szymańska");
    expect(ex.metadata.commentAuthors).toEqual(["Barbara Wysocka"]);
    expect(ex.stories.map((s) => s.kind)).toEqual([
      "body",
      "header",
      "footer",
      "footnotes",
      "comments",
      "links",
      "metadata",
    ]);
  });
});

describe.skipIf(!hasCorpus)("rewrite (corpus)", () => {
  const ids = [
    "edge-05-docx-funkcje-pl",
    "edge-06-nda-tracked-changes-en",
    "ck-01-umowa-transportowa",
    "ck-04-korespondencja-email",
    "inv25-06-orion-termex",
    "scale-010p-docx",
  ];
  it.each(ids)(
    "%s: removes every GT mention, keeps all other text, stays a valid package",
    async (id) => {
      const bytes = loadDocx(id);
      const gt = loadGt(id);
      const doc = await openDocx(bytes);
      const reps = gtReplacements(doc.extraction.text, gt.mentions);
      const res = await rewriteDocx(doc, reps);
      expect(res.skipped).toEqual([]);
      expect(await validateDocxPackage(res.bytes)).toEqual([]);
      const doc2 = await openDocx(res.bytes);
      const core = [...new Set(gt.mentions.filter((m) => m.core).map((m) => m.text))];
      // nothing left: in the re-extracted text, in the XML text with tags stripped (split runs), in raw XML (attributes)
      expect([...countForms(doc2.extraction.text, core)]).toEqual([]);
      const { raw, stripped } = residueTexts(doc2.parts);
      expect([...countForms(stripped, core)]).toEqual([]);
      expect([...countForms(raw, core)]).toEqual([]);
      // the body/header/footer/notes/comments text equals the original text with the replacements applied
      const expected = partText({
        text: applyToString(doc.extraction.text, reps),
        stories: doc.extraction.stories.map((s) => ({
          ...s,
          end: s.end + reps.filter((r) => r.end <= s.end).reduce((d, r) => d + r.text.length - (r.end - r.start), 0),
        })),
      });
      // (the synthetic "; " between deleted and surviving words depends on the boundary characters, which a
      // replacement can change: compare modulo that separator)
      const noSep = (t: string) => t.replaceAll("; ", "");
      expect(noSep(partText(doc2.extraction))).toBe(noSep(expected));
      // an independent reader (mammoth) sees the replacements and no PII
      const mt = await mammothText(res.bytes);
      expect([...countForms(mt, core)]).toEqual([]);
      expect(mt).toContain(reps.find((r) => doc.extraction.stories[0].end > r.start)!.text);
    },
    120_000,
  );

  it("puts the replacement into the first run of a span crossing runs (keeps its formatting)", async () => {
    const doc = await openDocx(loadDocx("edge-05-docx-funkcje-pl"));
    const i = doc.extraction.text.indexOf("Janem Kowalskim");
    const res = await rewriteDocx(doc, [{ start: i, end: i + "Janem Kowalskim".length, text: "Adamem Nowakiem" }]);
    const xml = new TextDecoder().decode(new ZipArchive(res.bytes).readSync("word/document.xml"));
    expect(xml).toContain('<w:rPr><w:b/><w:bCs/></w:rPr><w:t xml:space="preserve">Adamem Nowakiem</w:t>');
    expect(xml).not.toContain("alskim");
  });

  it("a span crossing deleted and inserted text is replaced in both", async () => {
    const doc = await openDocx(loadDocx("edge-05-docx-funkcje-pl"));
    const t = "Wiśniewskiej-Sobczak; Piotra";
    const i = doc.extraction.text.indexOf(t);
    const res = await rewriteDocx(doc, [{ start: i, end: i + t.length, text: "X" }]);
    const xml = new TextDecoder().decode(new ZipArchive(res.bytes).readSync("word/document.xml"));
    expect(xml).toMatch(/<w:delText xml:space="preserve">Magdaleny X<\/w:delText>/);
    expect(xml).toMatch(/<w:t xml:space="preserve">X Nowaka<\/w:t>/);
  });
});

describe("fixtures: fields, content controls, AlternateContent, metadata, revisions", () => {
  const fx = buildTortureDocx();
  const mentions = fx.pii.map((p, i) => ({
    entityId: `X${i}`,
    label: p.label,
    text: p.text,
    part: p.story,
    start: 0,
    end: 0,
    core: true,
  }));

  it("extracts every PII string into the expected story, once per occurrence", async () => {
    const ex = await extractDocx(fx.bytes);
    for (const p of fx.pii) expect(located(ex, p.text, p.story).length, `${p.story}: ${p.text}`).toBeGreaterThan(0);
    // content-control alias and PAGE field instruction are not text; the text-box copy in mc:Fallback is not doubled
    expect(ex.text).not.toContain("PESEL klienta");
    expect(ex.text).not.toContain("PAGE");
    expect(countForms(partText(ex), ["600 100 200"]).get("600 100 200")).toBe(1);
    expect(ex.text).toContain("Anna Kowalska-Nowak"); // w:noBreakHyphen
    expect(ex.text).toContain("Druga strona:\tAnna"); // w:tab
    expect(ex.text).toContain("hyperlink: mailto:maria.zielinska@example.pl?subject=Sprawa Zielińska"); // URI-decoded
    expect(ex.warnings.some((w) => w.includes("mc:Fallback"))).toBe(true); // the mismatching fallback
    const tables = ex.stories[0].blocks.filter((b) => b.kind === "table");
    expect(tables.length).toBe(1);
  });

  it.each([{}, { acceptRevisions: true, removeComments: true }])(
    "rewrite %o: no PII or account data left anywhere, other text kept, valid package",
    async (opts) => {
      const doc = await openDocx(fx.bytes);
      const res = await rewriteDocx(doc, gtReplacements(doc.extraction.text, mentions), opts);
      expect(await validateDocxPackage(res.bytes)).toEqual([]);
      const doc2 = await openDocx(res.bytes);
      const { raw, stripped } = residueTexts(doc2.parts);
      for (const s of fx.mustVanish) {
        expect(raw.includes(s), `raw: ${s}`).toBe(false);
        expect(stripped.includes(s), `stripped: ${s}`).toBe(false);
      }
      for (const k of fx.keep) expect(doc2.extraction.text, k).toContain(k);
      expect(res.partsRemoved).toContain("docProps/thumbnail.jpeg");
      expect(raw).not.toContain("presenceInfo");
      expect(raw).toContain('Target="Kancelaria.dotm"');
      if (opts.acceptRevisions) {
        expect(raw).not.toMatch(/<w:(del|ins|moveFrom|moveTo|rPrChange)\b/);
        expect(res.partsRemoved).toEqual(expect.arrayContaining(["word/comments.xml", "word/commentsExtended.xml"]));
        expect(raw).not.toMatch(/commentRangeStart|commentReference/);
        expect(doc2.extraction.text).not.toContain("świadek"); // deleted table row removed
      } else {
        expect(doc2.extraction.metadata.commentAuthors.length).toBe(1);
      }
      expect([
        ...countForms(
          await mammothText(res.bytes),
          fx.pii.map((p) => p.text),
        ),
      ]).toEqual([]);
    },
  );

  it("scrubs metadata nobody replaced", async () => {
    const res = await rewriteDocx(fx.bytes, [], { authorLabel: "Autor" });
    const ex2 = await extractDocx(res.bytes);
    expect(ex2.metadata.creator).toMatch(/^Autor \d$/);
    expect(ex2.metadata.revisionAuthors.every((a) => /^Autor \d$/.test(a))).toBe(true);
    expect(ex2.metadata.title ?? "").toBe("");
    expect(ex2.metadata.company ?? "").toBe("");
    expect(ex2.text).not.toContain("kwojcik");
  });

  it("handles a non-'w' namespace prefix", async () => {
    const ex = await extractDocx(buildPrefixedDocx());
    expect(ex.text).toBe("Najemca: Jan Kowalczyk");
    const res = await rewriteDocx(buildPrefixedDocx(), [{ start: 9, end: 22, text: "Adam Nowak" }]);
    expect((await extractDocx(res.bytes)).text).toBe("Najemca: Adam Nowak");
  });

  it("rejects overlapping replacements", async () => {
    await expect(
      rewriteDocx(fx.bytes, [
        { start: 0, end: 5, text: "a" },
        { start: 3, end: 8, text: "b" },
      ]),
    ).rejects.toThrow(DocxError);
  });
});
