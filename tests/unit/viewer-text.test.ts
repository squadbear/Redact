// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { BitmapLru } from "../../src/app/features/viewer/pdf/bitmapCache";
import { domPointToOffset, offsetToDomPoint, rangeForOffsets } from "../../src/app/features/viewer/text/dom";
import {
  blockRange,
  contentRanges,
  docxRows,
  estimateRowHeight,
  pdfTextRows,
  plainRows,
} from "../../src/app/features/viewer/text/rows";
import type { DocxViewerModel } from "../../src/core/docx";

class FakeBitmap {
  closed = false;
  close() {
    this.closed = true;
  }
}

describe("BitmapLru", () => {
  it("evicts and closes the least recently used bitmap", () => {
    const lru = new BitmapLru<FakeBitmap>(2);
    const a = new FakeBitmap(),
      b = new FakeBitmap(),
      c = new FakeBitmap();
    lru.set("a", a);
    lru.set("b", b);
    expect(lru.get("a")).toBe(a); // a is now most recent
    lru.set("c", c);
    expect(b.closed).toBe(true);
    expect(a.closed).toBe(false);
    expect(lru.size).toBe(2);
    lru.deleteWhere((k) => k === "a");
    expect(a.closed).toBe(true);
    lru.clear();
    expect(c.closed).toBe(true);
    expect(lru.size).toBe(0);
  });

  it("closes a replaced bitmap under the same key", () => {
    const lru = new BitmapLru<FakeBitmap>(2);
    const a1 = new FakeBitmap(),
      a2 = new FakeBitmap();
    lru.set("a", a1);
    lru.set("a", a2);
    expect(a1.closed).toBe(true);
    expect(lru.get("a")).toBe(a2);
  });
});

const vm: DocxViewerModel = {
  text: "Title\nBody text\nCell A\nCell B\nHeader line",
  paragraphs: [
    { start: 0, end: 5, story: 0, runs: [], heading: 0 },
    { start: 6, end: 15, story: 0, runs: [] },
    { start: 16, end: 22, story: 0, runs: [] },
    { start: 23, end: 29, story: 0, runs: [] },
    { start: 30, end: 41, story: 1, runs: [], note: "1" },
  ],
  stories: [
    {
      kind: "body",
      part: "word/document.xml",
      start: 0,
      end: 29,
      blocks: [
        { kind: "p", p: 0 },
        { kind: "p", p: 1 },
        { kind: "break" },
        { kind: "table", rows: [[[{ kind: "p", p: 2 }], [{ kind: "p", p: 3 }]]] },
      ],
    },
    { kind: "header", part: "word/header1.xml", start: 30, end: 41, blocks: [{ kind: "p", p: 4 }] },
  ],
  metadata: { revisionAuthors: [], commentAuthors: [] },
  warnings: [],
};

describe("text view rows", () => {
  it("builds one row per top-level block plus a header per non-body story", () => {
    const rows = docxRows(vm);
    expect(rows.map((r) => r.kind)).toEqual(["block", "block", "block", "block", "story", "block"]);
    const table = rows[3];
    expect(table.kind === "block" && [table.start, table.end]).toEqual([16, 29]);
    const header = rows[5];
    expect(header.kind === "block" && header.noteStart).toBe("1");
    expect(blockRange({ kind: "break" }, vm.paragraphs)).toBeNull();
    const { ranges, rowIndex } = contentRanges(rows);
    expect(ranges).toEqual([
      { start: 0, end: 5 },
      { start: 6, end: 15 },
      { start: 16, end: 29 },
      { start: 30, end: 41 },
    ]);
    expect(rowIndex).toEqual([0, 1, 3, 5]);
  });

  it("builds PDF page rows and plain paragraphs", () => {
    expect(
      pdfTextRows([
        { start: 0, end: 4 },
        { start: 5, end: 9 },
      ]).map((r) => r.kind),
    ).toEqual(["page", "text", "page", "text"]);
    const rows = plainRows("a b\n\nc\n\n\nd");
    expect(rows.map((r) => (r.kind === "text" ? [r.start, r.end] : null))).toEqual([
      [0, 3],
      [5, 6],
      [9, 10],
    ]);
    expect(estimateRowHeight(rows[0], 15, 90)).toBeGreaterThan(0);
  });
});

describe("DOM offset mapping", () => {
  const html = `<p><span data-o="10">Hello </span><mark data-mid="m1"><span data-o="16">Jan</span></mark><span data-o="19"> Kowalski</span></p>`;

  it("maps text-node boundary points to document offsets and back", () => {
    document.body.innerHTML = html;
    const spans = document.querySelectorAll("span");
    expect(domPointToOffset(spans[0].firstChild!, 2)).toBe(12);
    expect(domPointToOffset(spans[1].firstChild!, 3)).toBe(19);
    expect(domPointToOffset(spans[2].firstChild!, 1)).toBe(20);
    const p = document.querySelector("p")!;
    expect(domPointToOffset(p, 1)).toBe(16); // before the <mark>
    expect(domPointToOffset(p, 3)).toBe(28); // after the last piece
    const pt = offsetToDomPoint(document.body, 17)!;
    expect(pt[0]).toBe(spans[1].firstChild);
    expect(pt[1]).toBe(1);
    const r = rangeForOffsets(document.body, 16, 19)!;
    expect(r.toString()).toBe("Jan");
  });

  it("returns null outside mapped text", () => {
    document.body.innerHTML = `<div><b>x</b></div>`;
    expect(domPointToOffset(document.querySelector("b")!.firstChild!, 0)).toBeNull();
  });
});
