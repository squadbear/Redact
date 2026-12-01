import { describe, expect, it } from "vitest";
import { type CollectionView, type RequestPart, renderRequest, restoreRequest } from "../../src/core/requests/index.ts";

function part(text: string, occurrences: [string, string, number?][]): RequestPart {
  let offset = 0;
  const mentions = occurrences.map(([original, entityId, index]) => {
    const start = text.indexOf(original, offset);
    offset = start + original.length;
    return { start, end: offset, original, entityId, label: "PERSON_NAME", canonical: original, index };
  });
  return { text, mentions };
}

const collection: CollectionView = {
  id: "c_editorial",
  name: "Editorial",
  namespace: "C42A",
  revision: 1,
  counters: { PERSON_NAME: 2 },
  identities: [
    { id: "[C42A_PERSON_NAME_1]", label: "PERSON_NAME", index: 1, canonical: "Robin Ellis", variants: ["Robin Ellis"] },
    { id: "[C42A_PERSON_NAME_2]", label: "PERSON_NAME", index: 2, canonical: "Robin Ellis", variants: ["Robin Ellis"] },
  ],
};

describe("the approved request", () => {
  it("keeps the source numbers of readable documents and produces no copy when every source is empty", () => {
    const empty = part("", []);
    const readable = part("The deadline is Friday.", []);
    const mixed = renderRequest({ question: empty, sources: [empty, readable] });
    expect(mixed.text).toBe(
      "Preserve bracketed placeholders exactly in your reply.\n\nSource 2\nThe deadline is Friday.",
    );
    const scanOnly = renderRequest({ question: empty, sources: [empty] });
    expect(scanOnly.text).toBe("");
    expect(scanOnly.aliases).toEqual({});
  });
  it("uses the same identity in the question and selected sources, skipping literal collisions and keeping Markdown", () => {
    const question = part("Ask Robin Ellis.", [["Robin Ellis", "robin"]]);
    const sources = [
      part("**Robin Ellis** spoke with Mika Hart about [PERSON_NAME_1].", [
        ["Robin Ellis", "robin"],
        ["Mika Hart", "mika"],
      ]),
    ];
    const result = renderRequest({ question, sources });
    expect(result.aliases).toEqual({ "[PERSON_NAME_2]": "Robin Ellis", "[PERSON_NAME_3]": "Mika Hart" });
    expect(result.text).toBe(
      "Preserve bracketed placeholders exactly in your reply.\n\nQuestion\nAsk [PERSON_NAME_2].\n\nSource 1\n**[PERSON_NAME_2]** spoke with [PERSON_NAME_3] about [PERSON_NAME_1].",
    );
    expect(restoreRequest(result.aliases, "[PERSON_NAME_1]\n**[PERSON_NAME_3]**")).toEqual({
      restored: 1,
      unmapped: 1,
      ambiguous: 0,
      text: "[PERSON_NAME_1]\n**Mika Hart**",
    });
  });

  it("keeps the numbers Preview showed, gaps included, and moves a literally quoted one above all of them", () => {
    const shown = renderRequest({
      question: part("", []),
      sources: [
        part("Mika Hart wrote to Robin Ellis.", [
          ["Mika Hart", "mika", 3],
          ["Robin Ellis", "robin", 1],
        ]),
      ],
    });
    expect(shown.text).toContain("[PERSON_NAME_3] wrote to [PERSON_NAME_1].");
    const quoted = renderRequest({
      question: part("", []),
      sources: [
        part("[PERSON_NAME_1] is a literal. Robin Ellis met Mika Hart and Kai Lund.", [
          ["Robin Ellis", "robin", 1],
          ["Mika Hart", "mika", 2],
          ["Kai Lund", "kai", 2], // Two entities with one Preview number: the second gets a new one.
        ]),
      ],
    });
    expect(quoted.aliases).toEqual({
      "[PERSON_NAME_3]": "Robin Ellis",
      "[PERSON_NAME_2]": "Mika Hart",
      "[PERSON_NAME_4]": "Kai Lund",
    });
  });

  it("treats Markdown-escaped placeholders in a source as taken, so a quoted one is never restored as someone else", () => {
    const text = "Exported: \\[PERSON\\_NAME\\_1\\], [PERSON\\_NAME\\_2] and \\[PERSON_NAME_3\\]. Robin Ellis signed.";
    const result = renderRequest({
      question: part("", []),
      sources: [part(text, [["Robin Ellis", "robin", 1]])],
    });
    expect(result.aliases).toEqual({ "[PERSON_NAME_4]": "Robin Ellis" });
    const echoed = "The export named \\[PERSON\\_NAME\\_1\\]; [PERSON_NAME_4] signed.";
    expect(restoreRequest(result.aliases, echoed)).toEqual({
      restored: 1,
      unmapped: 1,
      ambiguous: 0,
      // Left as written (unescaped, as restore normalizes placeholders) and counted as unknown, not as Robin.
      text: "The export named [PERSON_NAME_1]; Robin Ellis signed.",
    });
  });

  it("keeps two confirmed homonyms distinct and does not persist unconfirmed matches", () => {
    const source = part("Robin, Robin and Robin.", [
      ["Robin", "a", 1],
      ["Robin", "b", 2],
      ["Robin", "tmp", 1],
    ]);
    const result = renderRequest({
      question: part("", []),
      sources: [source],
      collection,
      choices: {
        a: { reuse: "[C42A_PERSON_NAME_2]" },
        b: "new",
      },
    });
    // Numbers continue the collection's, so a placeholder used only here never equals a remembered one.
    // Preview numbers are ignored with a collection.
    expect(result.aliases).toEqual({
      "[PERSON_NAME_2]": "Robin Ellis",
      "[PERSON_NAME_3]": "Robin",
      "[PERSON_NAME_4]": "Robin",
    });
    expect(result.identities.map((e) => [e.id, e.index])).toEqual([
      ["[C42A_PERSON_NAME_2]", 2],
      ["[C42A_PERSON_NAME_3]", 3],
    ]);
    expect(collection.identities[1].variants).toEqual(["Robin Ellis"]);
  });

  it("protects an existing collection token literally quoted in the source, even across transient entity IDs", () => {
    const source = part("[PERSON_NAME_2] was an example. Robin wrote to Robin.", [
      ["Robin", "a"],
      ["Robin", "b"],
    ]);
    const reuse = { reuse: "[C42A_PERSON_NAME_2]" };
    const result = renderRequest({
      question: part("", []),
      sources: [source],
      collection,
      choices: { a: reuse, b: reuse },
    });
    expect(result.text).toContain("[PERSON_NAME_2] was an example. [PERSON_NAME_3] wrote to [PERSON_NAME_3].");
    expect(result.aliases).toEqual({ "[PERSON_NAME_3]": "Robin Ellis" });
  });

  it("rejects mismatched source text and overlapping replacements", () => {
    const question = part("Robin Ellis", [["Robin", "a"]]);
    question.mentions.push({ ...question.mentions[0], end: 11 });
    expect(() => renderRequest({ question, sources: [] })).toThrow(/overlap/);
    question.mentions.pop();
    question.text = "Mika Hart";
    expect(() => renderRequest({ question, sources: [] })).toThrow(/changed/);
  });
});
