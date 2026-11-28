import { describe, expect, it } from "vitest";
import {
  type EntityLike,
  entityMatches,
  flattenRows,
  groupEntities,
  rangeIds,
  replacementPreview,
} from "../../src/app/features/entities/model";
import { buildReviewQueue, flattenQueue, type ReviewMention } from "../../src/app/features/review/model";
import { defaultSelection, groupHits, hitKey, regexError, suggestMode } from "../../src/app/features/search/model";
import { makeSettings, type PseudoSettings } from "../../src/core/pseudo/policy";
import type { LabelGroup } from "../../src/core/types";

const mention = (id: string, over: Partial<ReviewMention> = {}): ReviewMention => ({
  id,
  docId: "d1",
  start: 0,
  end: 3,
  label: "PERSON_NAME",
  text: "Jan",
  status: "auto",
  source: "model",
  score: 0.9,
  ...over,
});

describe("review queue", () => {
  it("collects suggested, ambiguous, low-score, entity and document items in a stable order", () => {
    const groups = buildReviewQueue(
      [
        mention("ok"),
        mention("low1", { score: 0.5, start: 10 }),
        mention("low2", { score: 0.3, start: 20 }),
        mention("sug1", { status: "suggested", label: "HEALTH_DATA", review: "health keyword" }),
        mention("sug2", { status: "suggested", label: "HEALTH_DATA", review: "health keyword", start: 5 }),
        mention("amb", { linkReason: "ambiguous" }),
        mention("acc", { status: "accepted", score: 0.1 }),
        mention("rej", { status: "rejected" }),
        mention("rule", { source: "rule", score: 0.2 }),
      ],
      [
        {
          id: "e1",
          label: "PERSON_NAME",
          canonical: "Jan",
          mentionCount: 3,
          docCount: 1,
          needsReview: true,
          reviewReasons: ["surname only"],
        },
      ],
      [
        { id: "d1", name: "a.pdf", needsOcrPages: [2], metadata: [{ field: "pdf.Info.Author", value: "Jan" }] },
        { id: "d2", name: "b.pdf", needsOcrPages: [0], redactFullPages: [0] },
      ],
    );
    expect(groups.map((g) => g.kind)).toEqual(["suggested", "ambiguous", "entity", "low-score", "ocr", "metadata"]);
    expect(groups[0].mentionIds).toEqual(["sug1", "sug2"]);
    expect(groups[3].items.map((i) => ("mention" in i ? i.mention.id : ""))).toEqual(["low2", "low1"]);
    expect(groups[4].items).toHaveLength(1); // d2's scanned page is already blacked out
  });

  it("drops dismissed items and flattens with collapsed groups", () => {
    const groups = buildReviewQueue(
      [mention("s", { status: "suggested" })],
      [{ id: "e1", label: "PERSON_NAME", canonical: "Jan", mentionCount: 3, docCount: 1, needsReview: true }],
      [],
      { dismissed: new Set(["e:e1"]) },
    );
    expect(groups).toHaveLength(1);
    expect(flattenQueue(groups, new Set()).map((r) => r.kind)).toEqual(["header", "item"]);
    expect(flattenQueue(groups, new Set([groups[0].key])).map((r) => r.kind)).toEqual(["header"]);
  });
});

const ent = (id: string, over: Partial<EntityLike> = {}): EntityLike => ({
  id,
  label: "PERSON_NAME",
  canonical: id,
  variants: [],
  pseudonym: "Adam Nowak",
  index: 1,
  mentionCount: 1,
  docCount: 1,
  ...over,
});

describe("entities model", () => {
  it("filters diacritics-insensitively over canonical and variants", () => {
    const e = ent("Jan Kowalski", { variants: ["jana kowalskiego", "Żaneta"] });
    expect(entityMatches(e, "kowalskiego")).toBe(true);
    expect(entityMatches(e, "zaneta")).toBe(true);
    expect(entityMatches(e, "nowak")).toBe(true); // pseudonym
    expect(entityMatches(e, "xyz")).toBe(false);
  });

  it("groups by label group in the given order, sorted by mention count", () => {
    const groups = groupEntities(
      [ent("A", { mentionCount: 1 }), ent("B", { mentionCount: 5 }), ent("Org", { label: "ORGANIZATION_NAME" })],
      "",
      ["org", "person"] as LabelGroup[],
    );
    expect(groups.map((g) => g.group)).toEqual(["org", "person"]);
    expect(groups[1].entities.map((e) => e.id)).toEqual(["B", "A"]);
    expect(groups[1].mentions).toBe(6);
    const rows = flattenRows(groups, new Set<LabelGroup>(["org"]), "A");
    expect(rows.map((r) => r.key)).toEqual(["g:org", "g:person", "B", "A"]);
    expect(rows[3].kind === "entity" && rows[3].expanded).toBe(true);
    expect(rangeIds(rows, "A", "B")).toEqual(["B", "A"]);
  });

  it("previews replacements per output mode", () => {
    const e = ent("Jan Kowalski", { index: 3 });
    // Default output (indexed): a numbered token, not editable; pseudonyms are what the user can edit.
    expect(replacementPreview(e, makeSettings())).toEqual({ text: "[PERSON_NAME_3]", editable: false });
    expect(replacementPreview(e, makeSettings({ mode: "pseudonym" }))).toEqual({ text: "Adam Nowak", editable: true });
    expect(replacementPreview(e, makeSettings({ mode: "indexed" })).text).toBe("[PERSON_NAME_3]");
    expect(replacementPreview(e, makeSettings({ mode: "label" })).text).toBe("[PERSON_NAME]");
    // Polish label names stored by older builds are ignored: the English token.
    const stored = { ...makeSettings({ mode: "label" }), labelNames: { PERSON_NAME: "OSOBA" } } as PseudoSettings;
    expect(replacementPreview(e, makeSettings(stored)).text).toBe("[PERSON_NAME]");
    expect(replacementPreview(e, makeSettings({ mode: "redact" })).text).toBe("███ ████████");
    expect(replacementPreview({ ...e, ignored: true }, makeSettings()).text).toBeNull();
    expect(replacementPreview(ent("x", { label: "DATE_TIME" }), makeSettings()).text).toBeNull(); // kept by default
    expect(replacementPreview(ent("x", { label: "HEALTH_DATA" }), makeSettings({ mode: "pseudonym" })).editable).toBe(
      false,
    );
  });
});

describe("search model", () => {
  it("groups hits per document and preselects unmarked ones", () => {
    const hits = [
      { docId: "b", start: 5, end: 8, overlaps: [] },
      { docId: "a", start: 9, end: 10, overlaps: ["m1"] },
      { docId: "b", start: 1, end: 3, overlaps: [] },
    ];
    const groups = groupHits(hits);
    expect(groups.map((g) => g.docId)).toEqual(["b", "a"]);
    expect(groups[0].hits.map((h) => h.start)).toEqual([1, 5]);
    expect(groups[1].unmarked).toBe(0);
    expect([...defaultSelection(hits)].sort()).toEqual([hitKey(hits[2]), hitKey(hits[0])].sort());
  });

  it("suggests inflected mode for capitalized names only", () => {
    expect(suggestMode("Jan Kowalski")).toBe("inflected");
    expect(suggestMode("Jan Kowalski", "EMAIL_ADDRESS")).toBe("literal");
    expect(suggestMode("72080718838")).toBe("literal");
    expect(suggestMode("ul. Hoża 9")).toBe("literal");
  });

  it("reports invalid regular expressions", () => {
    expect(regexError("a+b", false)).toBeNull();
    expect(regexError("(", false)).toBeTruthy();
  });
});
