// Viewer maths for area boxes: user space <-> viewport CSS on rotated pages with a CropBox that does not start at
// 0,0, the drag maths (draw, move, resize) clamped to the page, ordering / stepping, and text pieces under a box.
import { describe, expect, it } from "vitest";
import { SHORTCUTS } from "../../src/app/features/command/keymap";
import {
  areasByPage,
  areaToCss,
  cssToArea,
  minCssSide,
  moveRect,
  rectFromPoints,
  resizeRect,
  sortAreas,
  stepArea,
} from "../../src/app/features/viewer/model/areas";
import { splitByRanges } from "../../src/app/features/viewer/model/inline";
import { pageCssSize, pageTransform, spanBoxes } from "../../src/app/features/viewer/model/overlay";
import type { Rect } from "../../src/core/pdf/geometry";
import { buildPageText, type RawLine } from "../../src/core/pdf/pagetext";
import type { AreaRedaction } from "../../src/services/contracts";

/** Fixed-width (5 pt) glyph line at baseline (x, y). */
function line(text: string, x: number, y: number): RawLine {
  const chars = [...text];
  const u: number[] = [];
  chars.forEach((_, i) => u.push(i * 5, (i + 1) * 5));
  return { ox: x, oy: y, dx: 1, dy: 0, vMin: -2, vMax: 8, chars, u, block: 0, size: 10 };
}

const close = (a: Rect, b: Rect) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 6));

describe("area boxes: user space <-> CSS", () => {
  // CropBox from (50, 40): user-space origin is off the visible page
  const box: Rect = [50, 40, 550, 800];
  const g = buildPageText([line("Jan Kowalski", 100, 700)]);

  for (const rotate of [0, 90, 180, 270]) {
    it(`round-trips and lands on the text it covers (/Rotate ${rotate})`, () => {
      const t = pageTransform(box, rotate, 1.5);
      const size = pageCssSize(box, rotate, 1.5);
      // "Kowalski" = chars 4..12 at x 120..160, y 698..708
      const word: Rect = [120, 698, 160, 708];
      const css = areaToCss(word, t);
      close(cssToArea(css, t), word);
      // the CSS rect is the same place the viewer draws the word's highlight
      const [b] = spanBoxes(g, 4, 12, t.m, {});
      const bx = [b.x, b.x + Math.cos(b.angle) * b.w - Math.sin(b.angle) * b.h];
      const by = [b.y, b.y + Math.sin(b.angle) * b.w + Math.cos(b.angle) * b.h];
      expect(css.x).toBeCloseTo(Math.min(...bx), 6);
      expect(css.y).toBeCloseTo(Math.min(...by), 6);
      expect(css.w).toBeCloseTo(Math.abs(bx[1] - bx[0]), 6);
      expect(css.h).toBeCloseTo(Math.abs(by[1] - by[0]), 6);
      // the whole visible page maps to the CropBox
      close(cssToArea({ x: 0, y: 0, w: size.width, h: size.height }, t), box);
    });
  }

  it("needs 2 pt per side, scaled to CSS", () => {
    expect(minCssSide(pageTransform(box, 0, 1))).toBeCloseTo(2);
    expect(minCssSide(pageTransform(box, 90, 2))).toBeCloseTo(4);
  });
});

describe("area boxes: drag maths", () => {
  it("draws from any corner and clamps to the page", () => {
    expect(rectFromPoints(50, 60, 10, 20, 100, 100)).toEqual({ x: 10, y: 20, w: 40, h: 40 });
    expect(rectFromPoints(-20, 90, 30, 140, 100, 100)).toEqual({ x: 0, y: 90, w: 30, h: 10 });
  });

  it("moves without leaving the page or changing size", () => {
    const r = { x: 10, y: 10, w: 30, h: 20 };
    expect(moveRect(r, 5, -3, 100, 100)).toEqual({ x: 15, y: 7, w: 30, h: 20 });
    expect(moveRect(r, -50, 200, 100, 100)).toEqual({ x: 0, y: 80, w: 30, h: 20 });
  });

  it("resizes from each corner with the opposite one fixed, never below the minimum", () => {
    const r = { x: 20, y: 20, w: 40, h: 40 };
    expect(resizeRect(r, "se", 90, 70, 100, 100, 4)).toEqual({ x: 20, y: 20, w: 70, h: 50 });
    expect(resizeRect(r, "nw", 0, 10, 100, 100, 4)).toEqual({ x: 0, y: 10, w: 60, h: 50 });
    expect(resizeRect(r, "ne", 200, -5, 100, 100, 4)).toEqual({ x: 20, y: 0, w: 80, h: 60 });
    // dragged past the fixed corner: stops at the minimum size
    expect(resizeRect(r, "sw", 90, 0, 100, 100, 4)).toEqual({ x: 56, y: 20, w: 4, h: 4 });
  });
});

describe("area boxes: order and stepping", () => {
  const a = (id: string, page: number, createdAt: number): AreaRedaction => ({
    id,
    page,
    rect: [0, 0, 10, 10],
    createdAt,
  });
  const list = [a("c", 2, 1), a("b", 0, 5), a("a", 0, 2)];

  it("orders by page, then in drawing order", () => {
    expect(sortAreas(list).map((x) => x.id)).toEqual(["a", "b", "c"]);
    expect([...areasByPage(list)].map(([p, xs]) => [p, xs.map((x) => x.id)])).toEqual([
      [0, ["a", "b"]],
      [2, ["c"]],
    ]);
  });

  it("steps through the boxes with wrap-around", () => {
    expect(stepArea(list, undefined, 1)?.id).toBe("a");
    expect(stepArea(list, undefined, -1)?.id).toBe("c");
    expect(stepArea(list, "b", 1)?.id).toBe("c");
    expect(stepArea(list, "c", 1)?.id).toBe("a");
    expect(stepArea(list, "a", -1)?.id).toBe("c");
    expect(stepArea([], undefined, 1)).toBeUndefined();
  });
});

describe("text view pieces under a box", () => {
  it("cuts a range at the covered ranges", () => {
    expect(splitByRanges(10, 30, [])).toEqual([{ start: 10, end: 30, covered: false }]);
    expect(
      splitByRanges(10, 30, [
        [0, 12],
        [15, 18],
        [28, 40],
      ]),
    ).toEqual([
      { start: 10, end: 12, covered: true },
      { start: 12, end: 15, covered: false },
      { start: 15, end: 18, covered: true },
      { start: 18, end: 28, covered: false },
      { start: 28, end: 30, covered: true },
    ]);
    expect(splitByRanges(10, 20, [[30, 40]])).toEqual([{ start: 10, end: 20, covered: false }]);
  });
});

describe("shortcuts", () => {
  it("lists the box tool", () => {
    expect(SHORTCUTS.find((s) => s.keys.join("+") === "B")?.group).toBe("Viewer");
  });
});
