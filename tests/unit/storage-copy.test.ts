// Settings → Storage copy (added for storage breakdown / cleanup): only the parts the browser reports, where the
// documents figure comes from, removed model files the browser still counts, the delete-collection confirmation's
// wording for 0, 1, 2 and more documents, and the top-bar Incognito tooltip.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { deleteProjectText } from "@/app/features/projects/ProjectDialogs";
import { INCOGNITO_TOOLTIP } from "@/app/lib/incognito";
import { documentsSource, releasedText, storageParts } from "@/app/lib/storage";
import type { StorageBreakdown } from "@/services/contracts";

const breakdown = (reported: boolean): StorageBreakdown => ({
  usage: 1_000,
  quota: 10_000,
  persisted: false,
  model: { bytes: 600, groups: [] },
  documents: { bytes: reported ? 300 : 400, reported },
  detectionCache: { entries: 3 },
});

describe("storage copy", () => {
  it("shows two known parts: model files and documents and results", () => {
    expect(storageParts(breakdown(true)).map((p) => [p.id, p.label, p.bytes])).toEqual([
      ["model", "Model files", 600],
      ["documents", "Documents and results", 300],
    ]);
  });

  it("says where the documents figure comes from, in full sentences", () => {
    expect(documentsSource(breakdown(true))).toBe(
      "Your collections and the detection cache, as the browser reports them.",
    );
    expect(documentsSource(breakdown(false))).toBe(
      "The total minus the model files. This browser does not report it separately.",
    );
  });

  it("explains removed model files the browser still counts, in sentences, only when there are some", () => {
    expect(releasedText(breakdown(true))).toBeUndefined();
    const b = breakdown(true);
    b.model = { bytes: 0, groups: [], released: 650_000_000 };
    expect(releasedText(b)).toBe(
      "The browser still counts 620 MB of removed model files. It frees the space once no open tab uses them.",
    );
  });

  it("delete-collection confirmation counts documents in words", () => {
    expect(deleteProjectText(0)).toBe(
      "The collection and its restore mappings are deleted from this browser. This can't be undone.",
    );
    expect(deleteProjectText(1)).toMatch(/^Its document and everything derived from it, /);
    expect(deleteProjectText(2)).toMatch(/^Both documents and everything derived from them, /);
    expect(deleteProjectText(7)).toMatch(/^Its 7 documents and everything derived from them, /);
    for (const n of [0, 1, 2, 7]) expect(deleteProjectText(n)).not.toMatch(/All \d|Removes 0|·/);
  });

  it("the top-bar Incognito tooltip is two plain sentences, not an 'X — nothing is Y' fragment", () => {
    expect(INCOGNITO_TOOLTIP).toBe("Redact files in a new tab. Nothing from it is stored in the browser.");
    expect(INCOGNITO_TOOLTIP).not.toMatch(/[—·]/);
  });
});
