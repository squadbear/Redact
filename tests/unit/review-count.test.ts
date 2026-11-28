// countReviewQueue feeds the review badges while the Review tab is closed; it must always equal the queue size.
import { describe, expect, it } from "vitest";
import {
  buildReviewQueue,
  countReviewQueue,
  type ReviewDoc,
  type ReviewEntity,
  type ReviewMention,
} from "../../src/app/features/review/model";
import type { MentionSource, MentionStatus } from "../../src/core/types";

const total = (m: ReviewMention[], e: ReviewEntity[], d: ReviewDoc[], dismissed?: Set<string>) =>
  buildReviewQueue(m, e, d, { dismissed }).reduce((n, g) => n + g.items.length, 0);

/** Deterministic pseudo-random generator (mulberry32) so failures are reproducible. */
function rng(seed: number): () => number {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("countReviewQueue", () => {
  it("is 0 for an empty collection", () => {
    expect(countReviewQueue([], [], [])).toBe(0);
  });

  it("counts every kind once: suggested, ambiguous, low-score, hint, entity, scanned page, metadata", () => {
    const m: ReviewMention[] = [
      { id: "s", docId: "d", start: 0, end: 1, label: "HEALTH_DATA", text: "x", status: "suggested", source: "rule" },
      {
        id: "a",
        docId: "d",
        start: 0,
        end: 1,
        label: "PERSON_NAME",
        text: "x",
        status: "auto",
        source: "model",
        score: 0.9,
        linkReason: "ambiguous",
      },
      {
        id: "l",
        docId: "d",
        start: 0,
        end: 1,
        label: "PERSON_NAME",
        text: "x",
        status: "auto",
        source: "model",
        score: 0.3,
      },
      {
        id: "h",
        docId: "d",
        start: 0,
        end: 1,
        label: "PERSON_NAME",
        text: "x",
        status: "auto",
        source: "propagated",
        review: "inflected",
      },
      {
        id: "ok",
        docId: "d",
        start: 0,
        end: 1,
        label: "PERSON_NAME",
        text: "x",
        status: "auto",
        source: "model",
        score: 0.99,
      },
      {
        id: "acc",
        docId: "d",
        start: 0,
        end: 1,
        label: "PERSON_NAME",
        text: "x",
        status: "accepted",
        source: "model",
        score: 0.1,
      },
    ];
    const e: ReviewEntity[] = [
      { id: "e1", label: "PERSON_NAME", canonical: "x", mentionCount: 1, docCount: 1, needsReview: true },
      {
        id: "e2",
        label: "PERSON_NAME",
        canonical: "x",
        mentionCount: 1,
        docCount: 1,
        needsReview: true,
        ignored: true,
      },
    ];
    const d: ReviewDoc[] = [
      { id: "d", name: "a.pdf", needsOcrPages: [1, 2], metadata: [{ field: "Author", value: "x" }] },
      { id: "d2", name: "b.pdf", needsOcrPages: [0], redactFullPages: [0] },
    ];
    expect(countReviewQueue(m, e, d)).toBe(7);
    expect(countReviewQueue(m, e, d)).toBe(total(m, e, d));
    const dismissed = new Set(["e:e1", "meta:d", "m:l"]);
    expect(countReviewQueue(m, e, d, { dismissed })).toBe(4);
    expect(countReviewQueue(m, e, d, { dismissed })).toBe(total(m, e, d, dismissed));
  });

  it("matches buildReviewQueue on 300 random collections", () => {
    const next = rng(42);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)];
    const statuses: MentionStatus[] = ["auto", "accepted", "rejected", "suggested"];
    const sources: MentionSource[] = ["model", "rule", "manual", "search", "propagated"];
    for (let round = 0; round < 300; round++) {
      const m: ReviewMention[] = Array.from({ length: Math.floor(next() * 40) }, (_, i) => ({
        id: `m${i}`,
        docId: `d${i % 3}`,
        start: i,
        end: i + 1,
        label: "PERSON_NAME",
        text: "x",
        status: pick(statuses),
        source: pick(sources),
        ...(next() < 0.8 ? { score: next() } : {}),
        ...(next() < 0.15 ? { linkReason: "ambiguous" } : {}),
        ...(next() < 0.2 ? { review: "hint" } : {}),
      }));
      const e: ReviewEntity[] = Array.from({ length: Math.floor(next() * 8) }, (_, i) => ({
        id: `e${i}`,
        label: "PERSON_NAME",
        canonical: "x",
        mentionCount: 1,
        docCount: 1,
        needsReview: next() < 0.5,
        ignored: next() < 0.2,
      }));
      const d: ReviewDoc[] = Array.from({ length: 3 }, (_, i) => ({
        id: `d${i}`,
        name: `${i}.pdf`,
        ...(next() < 0.4 ? { needsOcrPages: [0, 1] } : {}),
        ...(next() < 0.4 ? { redactFullPages: next() < 0.5 ? [0] : [0, 1] } : {}),
        ...(next() < 0.4 ? { metadata: [{ field: "Author", value: "x" }] } : {}),
      }));
      const keys = [
        ...m.map((x) => `m:${x.id}`),
        ...e.map((x) => `e:${x.id}`),
        ...d.flatMap((x) => [`ocr:${x.id}`, `meta:${x.id}`]),
      ];
      const dismissed = new Set(keys.filter(() => next() < 0.2));
      expect(countReviewQueue(m, e, d, { dismissed })).toBe(total(m, e, d, dismissed));
    }
  });
});
