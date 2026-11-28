import { describe, expect, it } from "vitest";
import { buildInline } from "../../src/app/features/viewer/model/inline";
import {
  bucketByRanges,
  indexAtOffset,
  isMentionVisible,
  type MentionLike,
  mentionsOverlapping,
  pageRangesFromText,
  pageStartsFromText,
  primaryMention,
  rangeIndexAt,
  stepMention,
  topLabels,
  visibleSorted,
} from "../../src/app/features/viewer/model/mentions";
import {
  boxStyle,
  hitTestCss,
  pageCssSize,
  pageTransform,
  quadToBox,
  spanBoxes,
  trimRange,
  wordAt,
} from "../../src/app/features/viewer/model/overlay";
import { buildPageText, type RawLine } from "../../src/core/pdf/pagetext";
import type { LabelGroup } from "../../src/core/types";

const m = (id: string, start: number, end: number, over: Partial<MentionLike> = {}): MentionLike => ({
  id,
  start,
  end,
  label: "PERSON_NAME",
  status: "auto",
  ...over,
});

describe("mention helpers", () => {
  it("filters by hidden groups and rejected status", () => {
    const hidden = new Set<LabelGroup>(["org"]);
    expect(isMentionVisible(m("a", 0, 1), { hiddenGroups: hidden, showRejected: false })).toBe(true);
    expect(
      isMentionVisible(m("b", 0, 1, { label: "ORGANIZATION_NAME" }), { hiddenGroups: hidden, showRejected: false }),
    ).toBe(false);
    expect(
      isMentionVisible(m("c", 0, 1, { status: "rejected" }), { hiddenGroups: new Set(), showRejected: false }),
    ).toBe(false);
    expect(
      isMentionVisible(m("c", 0, 1, { status: "rejected" }), { hiddenGroups: new Set(), showRejected: true }),
    ).toBe(true);
    const sorted = visibleSorted([m("x", 5, 9), m("y", 1, 3), m("z", 1, 8)], {
      hiddenGroups: new Set(),
      showRejected: false,
    });
    expect(sorted.map((s) => s.id)).toEqual(["z", "y", "x"]);
  });

  it("splits PDF text into pages on form feeds", () => {
    const text = "page one\fpage two\f\fp4";
    expect(pageStartsFromText(text)).toEqual([0, 9, 18, 19]);
    expect(pageRangesFromText(text)).toEqual([
      { start: 0, end: 8 },
      { start: 9, end: 17 },
      { start: 18, end: 18 },
      { start: 19, end: 21 },
    ]);
    expect(indexAtOffset([0, 9, 18, 19], 10)).toBe(1);
    expect(indexAtOffset([0, 9, 18, 19], 0)).toBe(0);
    expect(rangeIndexAt(pageRangesFromText(text), 20)).toBe(3);
  });

  it("buckets mentions into every range they touch", () => {
    const ranges = [
      { start: 0, end: 10 },
      { start: 11, end: 20 },
      { start: 21, end: 30 },
    ];
    const b = bucketByRanges([m("a", 2, 4), m("b", 8, 13), m("c", 25, 27), m("d", 10, 11)], ranges);
    expect(b.get(0)?.map((x) => x.id)).toEqual(["a", "b"]);
    expect(b.get(1)?.map((x) => x.id)).toEqual(["b"]);
    expect(b.get(2)?.map((x) => x.id)).toEqual(["c"]);
    // "d" covers only the separator between ranges 0 and 1
    expect([...b.values()].flat().filter((x) => x.id === "d")).toHaveLength(0);
  });

  it("finds overlapping mentions with a binary search", () => {
    const sorted = [m("a", 0, 5), m("b", 3, 20), m("c", 10, 12), m("d", 30, 35)];
    expect(mentionsOverlapping(sorted, 11, 15).map((x) => x.id)).toEqual(["b", "c"]);
    expect(mentionsOverlapping(sorted, 20, 30).map((x) => x.id)).toEqual([]);
  });

  it("steps through mentions with wrap-around", () => {
    const sorted = [m("a", 0, 5), m("b", 10, 12), m("c", 30, 35)];
    expect(stepMention(sorted, 1, "a")?.id).toBe("b");
    expect(stepMention(sorted, 1, "c")?.id).toBe("a");
    expect(stepMention(sorted, -1, "a")?.id).toBe("c");
    expect(stepMention(sorted, 1, undefined, 11)?.id).toBe("c");
    expect(stepMention(sorted, -1, undefined, 11)?.id).toBe("b");
    expect(stepMention([], 1)).toBeUndefined();
  });

  it("prefers applied and shorter mentions when they overlap", () => {
    expect(primaryMention([m("long", 0, 10), m("short", 2, 4)])?.id).toBe("short");
    expect(primaryMention([m("sugg", 2, 4, { status: "suggested" }), m("auto", 0, 10)])?.id).toBe("auto");
    expect(primaryMention([m("auto", 2, 4), m("acc", 0, 10, { status: "accepted" })])?.id).toBe("acc");
  });

  it("ranks labels by frequency and pads with fallbacks", () => {
    const ms = [m("a", 0, 1, { label: "EMAIL_ADDRESS" }), m("b", 0, 1, { label: "EMAIL_ADDRESS" }), m("c", 0, 1)];
    expect(topLabels(ms, 3, ["PERSON_NAME", "ORGANIZATION_NAME", "POSTAL_ADDRESS"])).toEqual([
      "EMAIL_ADDRESS",
      "PERSON_NAME",
      "ORGANIZATION_NAME",
    ]);
  });
});

describe("buildInline", () => {
  it("returns plain runs when there are no mentions", () => {
    expect(
      buildInline(
        0,
        10,
        [
          { start: 0, end: 4, f: 1 },
          { start: 4, end: 10, f: 0 },
        ],
        [],
      ),
    ).toEqual([
      { kind: "text", start: 0, end: 4, f: 1 },
      { kind: "text", start: 4, end: 10, f: 0 },
    ]);
  });

  it("wraps mentions into marks that keep formatting parts", () => {
    const a = m("a", 2, 8);
    const nodes = buildInline(
      0,
      10,
      [
        { start: 0, end: 5, f: 1 },
        { start: 5, end: 10, f: 2 },
      ],
      [a],
    );
    expect(nodes).toEqual([
      { kind: "text", start: 0, end: 2, f: 1 },
      {
        kind: "mark",
        start: 2,
        end: 8,
        mention: a,
        head: true,
        parts: [
          { start: 2, end: 5, f: 1 },
          { start: 5, end: 8, f: 2 },
        ],
      },
      { kind: "text", start: 8, end: 10, f: 2 },
    ]);
  });

  it("flattens overlapping mentions and marks the head piece", () => {
    const outer = m("outer", 0, 10),
      inner = m("inner", 3, 5, { status: "accepted" });
    const nodes = buildInline(0, 10, undefined, [outer, inner]);
    expect(
      nodes.map((n) => [
        n.kind,
        n.start,
        n.end,
        n.kind === "mark" ? n.mention.id : "",
        n.kind === "mark" ? n.head : null,
      ]),
    ).toEqual([
      ["mark", 0, 3, "outer", true],
      ["mark", 3, 5, "inner", true],
      ["mark", 5, 10, "outer", false],
    ]);
  });

  it("clips mentions that start before the range (not head)", () => {
    const a = m("a", 0, 20);
    const nodes = buildInline(10, 15, undefined, [a]);
    expect(nodes).toEqual([
      { kind: "mark", start: 10, end: 15, mention: a, head: false, parts: [{ start: 10, end: 15, f: 0 }] },
    ]);
  });

  it("handles runs with gaps", () => {
    expect(buildInline(0, 6, [{ start: 2, end: 4, f: 8 }], [])).toEqual([
      { kind: "text", start: 0, end: 2, f: 0 },
      { kind: "text", start: 2, end: 4, f: 8 },
      { kind: "text", start: 4, end: 6, f: 0 },
    ]);
  });
});

/** Fixed-width (5 pt) glyph line at baseline y. */
function line(text: string, x: number, y: number, block = 0): RawLine {
  const chars = [...text];
  const u: number[] = [];
  chars.forEach((_, i) => u.push(i * 5, (i + 1) * 5));
  return { ox: x, oy: y, dx: 1, dy: 0, vMin: -2, vMax: 8, chars, u, block, size: 10 };
}

describe("overlay geometry", () => {
  const g = buildPageText([line("Jan Kowalski", 50, 700), line("ul. Hoza 9", 50, 688)]);
  const box: [number, number, number, number] = [0, 0, 600, 800];

  it("sizes pages with rotation", () => {
    expect(pageCssSize(box, 0, 1)).toEqual({ width: 600, height: 800 });
    expect(pageCssSize(box, 90, 2)).toEqual({ width: 1600, height: 1200 });
  });

  it("maps a span to an upright box at the right place", () => {
    const t = pageTransform(box, 0, 1);
    const [b] = spanBoxes(g, 4, 12, t.m, {});
    // "Kowalski" = chars 4..12 -> u 20..60 on the line at x=50, ascent 8 above baseline 700 -> top = 800-708
    expect(b).toEqual({ x: 70, y: 92, w: 40, h: 10, angle: 0 });
    expect(boxStyle(b)).toEqual({ left: 70, top: 92, width: 40, height: 10 });
  });

  it("rotates boxes on /Rotate 90 pages", () => {
    const t = pageTransform(box, 90, 1);
    const [b] = spanBoxes(g, 4, 12, t.m, {});
    expect(Math.abs(b.angle - Math.PI / 2)).toBeLessThan(1e-9);
    expect(b.w).toBeCloseTo(40);
    expect(b.h).toBeCloseTo(10);
    expect(boxStyle(b).transform).toMatch(/^rotate\(/);
  });

  it("hit-tests viewport points back to characters", () => {
    const t = pageTransform(box, 0, 1.5);
    // center of "K" (u 20..25 -> x 70..75, baseline 700 -> y = (800-703)*1.5)
    expect(hitTestCss(g, t, 72.5 * 1.5, 97 * 1.5)).toBe(4);
    expect(hitTestCss(g, t, 5, 5)).toBe(-1);
    const r = pageTransform(box, 90, 1);
    const [b] = spanBoxes(g, 4, 5, r.m, {});
    // a point just inside the rotated box of "K"
    const cx = b.x - (Math.sin(b.angle) * b.h) / 2 + (Math.cos(b.angle) * b.w) / 2;
    const cy = b.y + (Math.cos(b.angle) * b.h) / 2 + (Math.sin(b.angle) * b.w) / 2;
    expect(hitTestCss(g, r, cx, cy)).toBe(4);
  });

  it("quadToBox snaps near-zero angles", () => {
    expect(quadToBox([0, 0, 10, 0.000001, 0, 5, 10, 5]).angle).toBe(0);
  });

  it("selects words and trims ranges", () => {
    const text = "Pan Jan Kowalski, e-mail jan.k@x.pl.";
    expect(text.slice(...wordAt(text, 9))).toBe("Kowalski");
    expect(text.slice(...wordAt(text, 27))).toBe("jan.k@x.pl");
    expect(trimRange("  ab ", 0, 5)).toEqual([2, 4]);
  });
});
