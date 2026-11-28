// The line and paragraph rule (src/core/pdf/paragraphs.ts, src/core/pdf/pdfium/text.ts): each layout case on
// synthetic lines, and the line-formation cases through PDFium. Texts are invented.
import { beforeAll, describe, expect, it } from "vitest";
import type { RawLine } from "../../src/core/pdf/pagetext";
import { assignParagraphs } from "../../src/core/pdf/paragraphs";
import { extractPage, type Pdfium, withDocument } from "../../src/core/pdf/pdfium";
import { lit, simplePage } from "./pdfium-fixtures";
import { pdfiumEngine } from "./pdfium-helpers";

const SIZE = 10;
/** A horizontal line at (x, y): every character 0.5 em wide, a space 0.3 em; "|" stands for a 4 em gap. */
function line(x: number, y: number, text: string, size = SIZE): RawLine {
  const chars: string[] = [];
  const u: number[] = [];
  let pen = 0;
  for (const c of text) {
    if (c === "|") {
      pen += 4 * size;
      continue;
    }
    const w = (c === " " ? 0.3 : 0.5) * size;
    chars.push(c);
    u.push(pen, pen + w);
    pen += w;
  }
  return { ox: x, oy: y, dx: 1, dy: 0, vMin: -0.2 * size, vMax: 0.8 * size, chars, u, block: 0, size };
}
/** Lines from the top, 1.2 em apart unless `gap` says otherwise; returns the block of every line. */
function blocks(rows: ([number, string] | [number, string, number])[], start = 700): number[] {
  let y = start;
  const lines = rows.map(([x, t, gap]) => {
    const l = line(x, y, t);
    y -= (gap ?? 1.2) * SIZE;
    return l;
  });
  return assignParagraphs(lines).map((l) => l.block);
}
const FULL = "Sad ustalil nastepujacy stan faktyczny sprawy i zwazyl co nastepuje"; // one full line of the column

describe("assignParagraphs", () => {
  it("first-line indent: an indented line opens a paragraph, the lines under the indented one continue it", () => {
    expect(
      blocks([
        [85, FULL.slice(0, 64)],
        [70, FULL],
        [70, "krotka ostatnia linia."],
        [85, FULL.slice(0, 64)],
        [70, FULL],
      ]),
    ).toEqual([0, 0, 0, 1, 1]);
  });

  it("a line that ends short (the next word would have fitted) closes its paragraph", () => {
    expect(
      blocks([
        [70, FULL],
        [70, FULL],
        [70, "Koniec akapitu."],
        [70, FULL],
        [70, FULL],
      ]),
    ).toEqual([0, 0, 0, 1, 1]);
  });

  it("a wider gap between baselines than the page's usual spacing opens a paragraph", () => {
    expect(
      blocks([
        [70, FULL],
        [70, FULL],
        [70, FULL, 2],
        [70, FULL],
        [70, FULL],
      ]),
    ).toEqual([0, 0, 0, 1, 1]);
  });

  it("list items open paragraphs; their hanging continuation lines do not", () => {
    // "1. " is 1.3 em wide: the continuation starts under the item text, at 70 + 13
    expect(
      blocks([
        [70, `1. ${FULL.slice(0, 64)}`],
        [83, FULL.slice(0, 64)],
        [70, `2. ${FULL.slice(0, 64)}`],
        [83, "dalszy ciag punktu."],
        [70, "a) krotki punkt"],
      ]),
    ).toEqual([0, 0, 1, 1, 2]);
  });

  it("a section sign starts a reference, not an item: 'art. 123' / '§ 1 pkt 1' continues the sentence", () => {
    expect(
      blocks([
        [70, `${FULL.slice(0, 60)} art. 123`],
        [70, "§ 1 pkt 1 k.c. oraz dalsze przepisy ustawy"],
      ]),
    ).toEqual([0, 0]);
  });

  it("right-aligned lines (shared right edge, ragged left) are separate paragraphs", () => {
    // each ends at x = 500: start = 500 - width
    const r = (t: string): [number, string] => {
      const u = line(0, 0, t).u;
      return [500 - u[u.length - 1], t];
    };
    expect(
      blocks([
        r("Data wystawienia: 14.01.2025"),
        r("Data sprzedazy i wykonania uslugi: 14.01.2025"),
        r("Miejsce: Lodz"),
      ]),
    ).toEqual([0, 1, 2]);
  });

  it("table rows are separate paragraphs; a cell wrapped onto the next line stays with its row", () => {
    // header "Nr faktury | Data" (wide gap); "wystawienia" sits under the second cell; then a data row
    const header = line(70, 700, "Nr faktury|Data");
    const second = header.u[2 * "Nr faktury".length];
    expect(
      blocks([
        [70, "Nr faktury|Data"],
        [70 + second, "wystawienia"],
        [70, "FV 12/2025|14.01.2025"],
        [70, "FV 13/2025|15.01.2025"],
      ]),
    ).toEqual([0, 0, 1, 2]);
  });

  it("a larger or smaller font opens a paragraph (headings)", () => {
    const lines = [line(70, 720, "UZASADNIENIE", 14), line(70, 700, FULL), line(70, 688, FULL)];
    expect(assignParagraphs(lines).map((l) => l.block)).toEqual([0, 1, 1]);
  });

  it("a word broken across lines continues even where the line ends short", () => {
    expect(
      blocks([
        [70, FULL],
        [70, "w dziale przed-"],
        [70, "siebiorstwa pozwanej oraz"],
      ]),
    ).toEqual([0, 0, 0]);
  });

  it("a new column continues a sentence when the previous line is full and does not end it", () => {
    const left = (t: string, y: number) => line(70, y, t);
    const right = (t: string, y: number) => line(330, y, t);
    const col = FULL.slice(0, 40);
    const go = (lastLeft: string) =>
      assignParagraphs([left(col, 700), left(col, 688), left(lastLeft, 676), right(col, 700), right(col, 688)]).map(
        (l) => l.block,
      );
    expect(go(col)).toEqual([0, 0, 0, 0, 0]);
    expect(go(`${col.slice(0, 39)}.`)).toEqual([0, 0, 0, 1, 1]);
  });

  it("a change of text direction opens a paragraph", () => {
    const up = { ...line(30, 100, "Pionowy napis na marginesie"), dx: 0, dy: 1 };
    expect(assignParagraphs([line(70, 700, FULL), up]).map((l) => l.block)).toEqual([0, 1]);
  });
});

describe("line formation through PDFium", { timeout: 30_000 }, () => {
  let pdfium: Pdfium;
  beforeAll(async () => {
    pdfium = await pdfiumEngine();
  });
  const text = (content: string) =>
    withDocument(pdfium, simplePage(content).pdf.save(), (d) => d.withPage(0, (p) => extractPage(pdfium, p).geom.text));

  it("a superscript (raised by 0.64 of its own size) and a subscript stay on their line", () => {
    expect(
      text(
        `BT /F1 11 Tf 72 700 Td ${lit("Przypis koncowy")} Tj /F1 7 Tf 4.5 Ts ${lit("1")} Tj /F1 11 Tf 0 Ts ${lit(" zamyka uzasadnienie.")} Tj ET`,
      ),
    ).toBe("Przypis koncowy1 zamyka uzasadnienie.");
    expect(
      text(
        `BT /F1 11 Tf 72 700 Td ${lit("Woda H")} Tj /F1 7 Tf -2.5 Ts ${lit("2")} Tj /F1 11 Tf 0 Ts ${lit("O")} Tj ET`,
      ),
    ).toBe("Woda H2O");
  });

  it("lines set solid (1 em apart) stay apart", () => {
    expect(
      text(`BT /F1 11 Tf 11 TL 72 700 Td ${lit("Pierwsza linia tekstu")} Tj T* ${lit("druga linia tekstu")} Tj ET`),
    ).toBe("Pierwsza linia tekstu\ndruga linia tekstu");
  });

  it("a glyph overprinted 0.03 em to the right (fake bold) is read once (PDFium drops it); double letters stay", () => {
    // each glyph of "Kowalski" twice: TJ moves back by its Helvetica width less 27/1000 em
    const widths: Record<string, number> = { K: 667, o: 556, w: 722, a: 556, l: 222, s: 500, k: 500, i: 222 };
    const bold = [..."Kowalski"].map((c) => `(${c}) ${widths[c] - 27} (${c})`).join(" ");
    expect(text(`BT /F1 11 Tf 72 700 Td [${bold}] TJ ${lit(" Wallace Mississippi")} Tj ET`)).toBe(
      "Kowalski Wallace Mississippi",
    );
  });
});
