import { describe, expect, it } from "vitest";
import {
  applyMatrix,
  charQuad,
  hitTest,
  invertMatrix,
  LINE_STRIDE,
  type Matrix,
  mergeRects,
  multiplyMatrix,
  type PageGeometry,
  type Quad,
  quadBounds,
  rectIoU,
  spanToQuads,
  transformQuad,
  transformRect,
  viewportMatrix,
} from "../../src/core/pdf/geometry.ts";
import { inkSnap } from "../../src/core/pdf/ink-snap.ts";
import {
  buildPageText,
  joinPages,
  locate,
  mergeBaselineLines,
  mergeCombRuns,
  type RawLine,
} from "../../src/core/pdf/pagetext.ts";

/** One horizontal line at baseline y with fixed-width (5 pt) glyphs starting at x. */
function line(text: string, x: number, y: number, block = 0, size = 10, w = 5): RawLine {
  const chars = [...text];
  const u: number[] = [];
  chars.forEach((_, i) => u.push(i * w, (i + 1) * w));
  return { ox: x, oy: y, dx: 1, dy: 0, vMin: -2, vMax: 8, chars, u, block, size };
}

const close = (a: number[], b: number[], eps = 1e-6) => {
  expect(a.length).toBe(b.length);
  a.forEach((v, i) => expect(Math.abs(v - b[i])).toBeLessThan(eps));
};

describe("buildPageText", () => {
  it("joins lines with \\n, blocks with \\n\\n and maps every char to its line", () => {
    const g = buildPageText([line("Jan Kowalski", 50, 700), line("ul. Hoża 9", 50, 688), line("Wyrok", 50, 650, 1)]);
    expect(g.text).toBe("Jan Kowalski\nul. Hoża 9\n\nWyrok");
    expect(g.lines.length).toBe(3 * LINE_STRIDE);
    expect(g.charLine[0]).toBe(0);
    expect(g.charLine[12]).toBe(-1); // "\n"
    expect(g.charLine[13]).toBe(1);
    expect(g.charLine[g.text.indexOf("W")]).toBe(2);
  });

  it("inserts a synthetic space for a wide gap and collapses whitespace runs", () => {
    const l = line("AB", 0, 0);
    l.chars.push("C");
    (l.u as number[]).push(30, 35); // gap of 20 pt after B (> 0.2 em)
    const g = buildPageText([l, { ...line("x  y ", 0, -12) }]);
    expect(g.text).toBe("AB C\nx y");
    expect(g.charLine[2]).toBe(-1); // synthetic space
  });

  it("de-hyphenates soft line-break hyphens but keeps real ones", () => {
    const soft = buildPageText([line("Pietr-", 0, 100), line("zaka i", 0, 88)]);
    expect(soft.text).toBe("Pietrzaka i");
    const digits = buildPageText([line("61-", 0, 100), line("309 Poznań", 0, 88)]);
    expect(digits.text).toBe("61-309 Poznań");
    const upper = buildPageText([line("Kowalska-", 0, 100), line("Nowak", 0, 88)]);
    expect(upper.text).toBe("Kowalska-Nowak");
    const dash = buildPageText([line("koszty -", 0, 100), line("zwrot", 0, 88)]);
    expect(dash.text).toBe("koszty -\nzwrot");
    const otherBlock = buildPageText([line("Pietr-", 0, 100, 0), line("zaka", 0, 88, 1)]);
    expect(otherBlock.text).toBe("Pietr-\n\nzaka");
    const off = buildPageText([line("Pietr-", 0, 100), line("zaka", 0, 88)], { dehyphenate: false });
    expect(off.text).toBe("Pietr-\nzaka");
  });

  it("a de-hyphenated word yields one quad per line piece", () => {
    const g = buildPageText([line("Pietr-", 0, 100), line("zaka", 0, 88)]);
    const q = spanToQuads(g, 0, g.text.length);
    expect(q.length).toBe(2);
    close(quadBounds(q[0]), [0, 98, 25, 108]); // "Pietr" without the dropped hyphen
    close(quadBounds(q[1]), [0, 86, 20, 96]);
  });

  it("splits multi-unit glyphs (ligatures) evenly and keeps surrogate pairs together", () => {
    const l: RawLine = {
      ox: 0,
      oy: 0,
      dx: 1,
      dy: 0,
      vMin: -2,
      vMax: 8,
      chars: ["fi", "x", "\u{1D400}"],
      u: [0, 10, 10, 15, 15, 25],
      block: 0,
      size: 10,
    };
    const g = buildPageText([l]);
    expect(g.text).toBe("fix\u{1D400}");
    close([g.charU[0], g.charU[1], g.charU[2], g.charU[3]], [0, 5, 5, 10]);
    close([g.charU[6], g.charU[7], g.charU[8], g.charU[9]], [15, 25, 15, 25]);
  });

  it("drops mid-line soft hyphens and maps control characters to spaces", () => {
    const g = buildPageText([line("ab\u00ADc\u0000d", 0, 0)]);
    expect(g.text).toBe("abc d");
  });
});

describe("mergeBaselineLines", () => {
  it("merges word-per-line justified text on one baseline and keeps real line breaks", () => {
    const words = [
      line("Zeznania", 50, 700),
      line("świadka", 100, 700),
      line("Natalii", 145, 700),
      line("Wskazała", 50, 686),
    ];
    const merged = mergeBaselineLines(words);
    expect(merged.length).toBe(2);
    const g = buildPageText(merged);
    expect(g.text).toBe("Zeznania świadka Natalii\nWskazała");
    const q = spanToQuads(g, g.text.indexOf("świadka"), g.text.indexOf("świadka") + 7);
    close(quadBounds(q[0]), [100, 698, 135, 708]);
  });

  it("does not merge when the next run starts left of the previous end (new column / line)", () => {
    expect(mergeBaselineLines([line("abc", 300, 700), line("def", 50, 700)]).length).toBe(2);
  });
});

describe("mergeCombRuns (boxed form fields)", () => {
  /** One character per box at `pitch`, each its own line and block, given in `order`. */
  const boxes = (value: string, x: number, y: number, pitch: number, order: number[], block0 = 10): RawLine[] =>
    order.map((n, j) => line(value[n], x + n * pitch, y, block0 + j));
  const SCRAMBLED = [9, 7, 5, 10, 8, 6, 4, 2, 0, 1, 3];

  it("puts the characters of one field back in reading order and joins them without spaces", () => {
    const raw = [
      line("PESEL", 50, 700, 0),
      ...boxes("44051401359", 120, 700, 15, SCRAMBLED),
      line("Nazwisko", 50, 680, 30),
    ];
    const merged = mergeBaselineLines(mergeCombRuns(raw));
    expect(merged.map((l) => l.chars.join(""))).toEqual(["PESEL", "44051401359", "Nazwisko"]);
    const g = buildPageText(merged);
    expect(g.text).toBe("PESEL\n\n44051401359\n\nNazwisko");
    // geometry still points at each box: the whole number covers the row, the 3rd digit only its own glyph
    const at = g.text.indexOf("44051401359");
    close(quadBounds(spanToQuads(g, at, at + 11)[0]), [120, 698, 120 + 10 * 15 + 5, 708]);
    close(quadBounds(spanToQuads(g, at + 2, at + 3)[0]), [150, 698, 155, 708]);
  });

  it("keeps groups of boxes apart (a wider step becomes one space)", () => {
    // DD MM RRRR: pitch 15 inside a group, 30 between groups
    const xs = [0, 15, 45, 60, 90, 105, 120, 135];
    const raw = [...xs.entries()].reverse().map(([n, x]) => line("12061991"[n], 100 + x, 500, n));
    expect(buildPageText(mergeCombRuns(raw)).text).toBe("12 06 1991");
  });

  it("leaves ordinary text, short runs, distant characters and other baselines alone", () => {
    const words = [line("Zeznania", 50, 700), line("świadka", 100, 700)];
    expect(mergeCombRuns(words)).toBe(words);
    const two = [line("1", 50, 600, 0), line("2", 65, 600, 1)];
    expect(mergeCombRuns(two)).toBe(two);
    const far = [line("1", 50, 600, 0), line("2", 150, 600, 1), line("3", 250, 600, 2)]; // table columns, not boxes
    expect(mergeCombRuns(far)).toBe(far);
    const rows = [line("1", 50, 600, 0), line("2", 65, 588, 1), line("3", 80, 576, 2)]; // a numbered list
    expect(mergeCombRuns(rows)).toBe(rows);
  });

  it("merges each field of a row on its own when they are far apart", () => {
    const raw = [...boxes("123", 50, 400, 15, [2, 0, 1], 0), ...boxes("4567", 300, 400, 15, [3, 1, 0, 2], 5)];
    expect(mergeCombRuns(raw).map((l) => l.chars.join(""))).toEqual(["123", "4567"]);
  });
});

describe("spanToQuads", () => {
  const g = buildPageText([line("Jan Kowalski", 50, 700), line("ul. Hoża 9", 50, 688)]);

  it("covers exactly the span's glyphs on one line", () => {
    const s = g.text.indexOf("Kowalski");
    const q = spanToQuads(g, s, s + 8);
    expect(q.length).toBe(1);
    close(quadBounds(q[0]), [70, 698, 110, 708]);
  });

  it("applies padding along the baseline and vertically", () => {
    const s = g.text.indexOf("Kowalski");
    const [q] = spanToQuads(g, s, s + 8, { padU: 1, padV: 0.5, padVRel: 0.1 });
    close(quadBounds(q), [69, 698 - 1.5, 111, 708 + 1.5]);
  });

  it("multi-line spans give one quad per line and skip the synthetic newline", () => {
    const q = spanToQuads(g, 0, g.text.length);
    expect(q.length).toBe(2);
    close(quadBounds(q[1]), [50, 686, 100, 696]);
  });

  it("empty and out-of-range spans", () => {
    expect(spanToQuads(g, 5, 5)).toEqual([]);
    expect(spanToQuads(g, -10, 2).length).toBe(1);
    expect(spanToQuads(g, 0, 10_000).length).toBe(2);
  });

  it("handles rotated (vertical) text with real quads", () => {
    // baseline going up the page (dir 0,1): glyph boxes extend to the left (normal = -1,0)
    const l: RawLine = {
      ox: 100,
      oy: 100,
      dx: 0,
      dy: 1,
      vMin: -2,
      vMax: 8,
      chars: ["A", "B"],
      u: [0, 5, 5, 10],
      block: 0,
      size: 10,
    };
    const rg = buildPageText([l]);
    const [q] = spanToQuads(rg, 1, 2);
    close(q, [92, 105, 92, 110, 102, 105, 102, 110]);
    close(quadBounds(q), [92, 105, 102, 110]);
    expect(charQuad(rg, 0)).not.toBeNull();
  });
});

describe("matrices and viewport", () => {
  const box: [number, number, number, number] = [0, 0, 595, 842];
  const corners = (m: Matrix) => [applyMatrix(m, 0, 0), applyMatrix(m, 595, 842)];

  it("rotate 0: y flipped, origin top-left", () => {
    const m = viewportMatrix(box, 0, 2);
    expect(corners(m)).toEqual([
      [0, 1684],
      [1190, 0],
    ]);
  });

  it("rotate 90/180/270 match pdf.js PageViewport conventions", () => {
    expect(corners(viewportMatrix(box, 90, 1))).toEqual([
      [0, 0],
      [842, 595],
    ]);
    expect(corners(viewportMatrix(box, 180, 1))).toEqual([
      [595, 0],
      [0, 842],
    ]);
    expect(corners(viewportMatrix(box, 270, 1))).toEqual([
      [842, 595],
      [0, 0],
    ]);
  });

  it("handles a cropbox not at the origin", () => {
    const m = viewportMatrix([10, 20, 110, 220], 0, 1);
    expect(applyMatrix(m, 10, 220)).toEqual([0, 0]);
    expect(applyMatrix(m, 110, 20)).toEqual([100, 200]);
  });

  it("invert / multiply round-trip and transformRect", () => {
    const m: Matrix = [0, 1.5, 1.5, 0, 12, -7];
    const id = multiplyMatrix(m, invertMatrix(m));
    close(id, [1, 0, 0, 1, 0, 0]);
    close(transformRect([1, 0, 0, -1, 0, 100], [10, 10, 20, 30]), [10, 70, 20, 90]);
    const q: Quad = [0, 10, 10, 10, 0, 0, 10, 0];
    close(transformQuad(invertMatrix(m), transformQuad(m, q)), q);
  });
});

describe("rect helpers", () => {
  it("mergeRects merges touching rects on one line only", () => {
    const r = mergeRects([
      [0, 0, 10, 10],
      [10.3, 0, 20, 10],
      [0, 20, 5, 30],
    ]);
    expect(r).toEqual([
      [0, 0, 20, 10],
      [0, 20, 5, 30],
    ]);
  });

  it("rectIoU", () => {
    expect(rectIoU([0, 0, 10, 10], [0, 0, 10, 10])).toBe(1);
    expect(rectIoU([0, 0, 10, 10], [5, 0, 15, 10])).toBeCloseTo(1 / 3);
    expect(rectIoU([0, 0, 1, 1], [2, 2, 3, 3])).toBe(0);
  });
});

describe("hitTest", () => {
  const g = buildPageText([line("Jan Kowalski", 50, 700), line("ul. Hoża 9", 50, 688)]);
  it("finds the character under the pointer and -1 far away", () => {
    expect(g.text[hitTest(g, 72, 702)]).toBe("K");
    expect(g.text[hitTest(g, 51, 690)]).toBe("u");
    expect(hitTest(g, 400, 400)).toBe(-1);
  });
});

describe("joinPages / locate", () => {
  it("maps document offsets back to pages", () => {
    const { text, pageStart } = joinPages([{ text: "abc" }, { text: "" }, { text: "de" }]);
    expect(text).toBe("abc\f\fde");
    expect(pageStart).toEqual([0, 4, 5]);
    expect(locate(pageStart, 2)).toEqual([0, 2]);
    expect(locate(pageStart, 5)).toEqual([2, 0]);
    expect(locate(pageStart, 6)).toEqual([2, 1]);
  });
});

describe("geometry size", () => {
  it("about 12 bytes per char plus 24 per line", () => {
    const g: PageGeometry = buildPageText([line("x".repeat(100), 0, 0)]);
    expect(g.charLine.byteLength + g.charU.byteLength).toBe(100 * 12);
    expect(g.lines.byteLength).toBe(24);
  });
});

describe("inkSnap", () => {
  /** White W×H canvas with black ink columns [x0, x1) over rows [y0, y1). */
  function canvas(W: number, H: number, inks: [number, number, number, number][]) {
    const px = new Uint8ClampedArray(W * H * 4).fill(255);
    for (const [x0, x1, y0, y1] of inks)
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) px.fill(0, (y * W + x) * 4, (y * W + x) * 4 + 3);
    const read = (x: number, y: number, w: number, h: number) => {
      const out = new Uint8ClampedArray(w * h * 4);
      for (let r = 0; r < h; r++) out.set(px.subarray(((y + r) * W + x) * 4, ((y + r) * W + x + w) * 4), r * w * 4);
      return out;
    };
    return read;
  }
  // word "AB" = glyph ink at x 20..26 and 27..33 (1 px letter gap), then a 6 px word gap, next word at 39..45
  const read = canvas(100, 40, [
    [20, 26, 10, 30],
    [27, 33, 10, 30],
    [39, 45, 10, 30],
  ]);

  it("extends a box that ends inside a glyph to the end of the word, not into the next word", () => {
    expect(inkSnap(read, [20, 8, 29, 32], 100, 40)).toEqual([20, 8, 33, 32]);
  });
  it("extends the left edge the same way", () => {
    expect(inkSnap(read, [24, 8, 33, 32], 100, 40)).toEqual([20, 8, 33, 32]);
  });
  it("never shrinks and leaves a box that already ends in a word gap", () => {
    expect(inkSnap(read, [18, 8, 35, 32], 100, 40)).toEqual([18, 8, 35, 32]);
  });
  it("works along y for vertical text", () => {
    // transpose: ink rows
    const W = 40,
      H = 100;
    const px = new Uint8ClampedArray(W * H * 4).fill(255);
    for (const [y0, y1] of [
      [20, 26],
      [27, 33],
      [39, 45],
    ])
      for (let y = y0; y < y1; y++) for (let x = 10; x < 30; x++) px.fill(0, (y * W + x) * 4, (y * W + x) * 4 + 3);
    const rd = (x: number, y: number, w: number, h: number) => {
      const out = new Uint8ClampedArray(w * h * 4);
      for (let r = 0; r < h; r++) out.set(px.subarray(((y + r) * W + x) * 4, ((y + r) * W + x + w) * 4), r * w * 4);
      return out;
    };
    expect(inkSnap(rd, [8, 20, 32, 29], W, H, { vertical: true })).toEqual([8, 20, 32, 33]);
  });
});
