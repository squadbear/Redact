// Removing a document forgets what only it contributed to the collection's saved resolver state (added for cleanup);
// re-processing keeps entity ids. Uses the real entity service on synthetic text. Assertions only, nothing logged.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { EntityResolver } from "@/core/resolve/cluster";
import type { DetectedSpan, ProjectRecord } from "@/services/contracts";
import { PseudoanoDB } from "@/services/db";
import { createEntityService } from "@/services/entities";
import { defaultProjectSettings } from "@/services/project";

const D1 = "Jan Kowalski mieszka w Krakowie. Umowę podpisała Anna Wiśniewska.";
const D2 = "Pan Jan Kowalski wezwał do zapłaty.";

function spansOf(text: string, items: Array<[string, DetectedSpan["label"]]>, score = 0.95): DetectedSpan[] {
  return items.map(([t, label]) => {
    const start = text.indexOf(t);
    return { start, end: start + t.length, label, text: t, score, source: "model" as const };
  });
}

async function setup() {
  const db = new PseudoanoDB(`forget-${Math.random().toString(36).slice(2)}`);
  const svc = createEntityService(db);
  const project: ProjectRecord = {
    id: "p",
    name: "P",
    createdAt: 1,
    updatedAt: 1,
    settings: defaultProjectSettings(),
    secret: "s".repeat(64),
    allowList: [],
  };
  project.settings.output.mode = "pseudonym";
  await db.projects.put(project);
  for (const [id, text, addedAt] of [
    ["d1", D1, 1],
    ["d2", D2, 2],
  ] as const) {
    await db.documents.put({
      id,
      projectId: "p",
      name: `${id}.pdf`,
      format: "pdf",
      size: 1,
      sha256: id,
      addedAt,
      status: "ready",
    });
    await db.contents.put({ docId: id, text, segments: [{ index: 0, start: 0, end: text.length }] });
  }
  // A low-score span only in d1 makes "Krakowie" a weak surface form (stored in the resolver row).
  await svc.ingestDetections("p", "d1", D1, [
    ...spansOf(D1, [
      ["Jan Kowalski", "PERSON_NAME"],
      ["Anna Wiśniewska", "PERSON_NAME"],
    ]),
    ...spansOf(D1, [["Krakowie", "LOCATION"]], 0.3),
  ]);
  await svc.ingestDetections("p", "d2", D2, spansOf(D2, [["Jan Kowalski", "PERSON_NAME"]]));
  await svc.flushAll();
  return { db, svc };
}

const rowJson = async (db: PseudoanoDB) => JSON.stringify(await db.resolvers.get("p"));

describe("removeDocumentFromProject", () => {
  it("forget: drops entities found only in the removed document, their pseudonyms and weak forms", async () => {
    const { db, svc } = await setup();
    const before = await db.entities.where("projectId").equals("p").toArray();
    const jan = before.find((e) => e.canonical === "Jan Kowalski")!;
    expect(before.map((e) => e.canonical).sort()).toEqual(["Anna Wiśniewska", "Jan Kowalski", "Krakowie"].sort());
    expect(await rowJson(db)).toMatch(/Wiśniewsk/);
    expect(await rowJson(db)).toMatch(/Krakow/);

    await svc.removeDocumentFromProject("p", "d1", { forget: true });
    await db.documents.delete("d1");
    await db.contents.delete("d1");

    const json = await rowJson(db);
    expect(json).not.toMatch(/Wiśniewsk|wisniewsk|Krakow|krakow|"d1"/i);
    expect(json).toMatch(/Kowalski/); // still used by d2
    const after = await db.entities.where("projectId").equals("p").toArray();
    expect(after.map((e) => e.id)).toEqual([jan.id]);
    expect(after[0].pseudonym).toBe(jan.pseudonym); // the remaining entity keeps its id and pseudonym
    expect(await db.mentions.where("docId").equals("d1").count()).toBe(0);

    // the in-memory state was dropped and reloads from the cleaned row
    const resolver = EntityResolver.fromState(
      (await db.resolvers.get("p"))!.resolver as Parameters<typeof EntityResolver.fromState>[0],
    );
    expect(resolver.entities().map((e) => e.canonical)).toEqual(["Jan Kowalski"]);
    expect((await svc.computeReplacements("d2")).length).toBe(1);
    await svc.ingestDetections("p", "d2", D2, spansOf(D2, [["Jan Kowalski", "PERSON_NAME"]]));
    expect((await db.entities.where("projectId").equals("p").toArray()).map((e) => e.id)).toEqual([jan.id]);
  });

  it("without forget (re-processing): entity ids are kept for the document coming back", async () => {
    const { db, svc } = await setup();
    const anna = (await db.entities.toArray()).find((e) => e.canonical === "Anna Wiśniewska")!;
    await svc.removeDocumentFromProject("p", "d1");
    await svc.ingestDetections("p", "d1", D1, spansOf(D1, [["Anna Wiśniewska", "PERSON_NAME"]]));
    expect((await db.entities.toArray()).find((e) => e.canonical === "Anna Wiśniewska")?.id).toBe(anna.id);
  });
});

// Regressions (storage fixer): forgetting one document must only drop what that document alone kept. Entities waiting
// for a document being re-processed, and entities a rejected mention still points at, keep their ids, numbers and
// the pseudonyms the user typed.
describe("forget keeps what other documents still need", () => {
  const annaOf = async (db: PseudoanoDB) =>
    (await db.entities.toArray()).find((e) => e.canonical === "Anna Wiśniewska");
  const removeD2 = async (db: PseudoanoDB, svc: ReturnType<typeof createEntityService>) => {
    await svc.removeDocumentFromProject("p", "d2", { forget: true });
    await db.documents.delete("d2");
    await db.contents.delete("d2");
  };

  it("an entity of a document being re-processed survives removing another document", async () => {
    const { db, svc } = await setup();
    const anna = (await annaOf(db))!;
    await svc.setPseudonym(anna.id, "Zofia Nowak");
    await svc.removeDocumentFromProject("p", "d1"); // re-processing d1: its mentions are gone for now
    await removeD2(db, svc); // the user removes d2 meanwhile
    await svc.ingestDetections("p", "d1", D1, spansOf(D1, [["Anna Wiśniewska", "PERSON_NAME"]])); // d1 is back
    await svc.flushAll();
    const after = (await annaOf(db))!;
    expect(after.id).toBe(anna.id);
    expect(after.index).toBe(anna.index);
    expect(after.pseudonym).toBe("Zofia Nowak");
  });

  it("an entity whose only mention was rejected survives removing another document; accept restores it", async () => {
    const { db, svc } = await setup();
    const anna = (await annaOf(db))!;
    await svc.setPseudonym(anna.id, "Zofia Nowak");
    const m = (await db.mentions.where("docId").equals("d1").toArray()).find((x) => x.text === "Anna Wiśniewska")!;
    await svc.setMentionStatus(m.id, "rejected");
    await removeD2(db, svc);
    await svc.setMentionStatus(m.id, "accepted");
    await svc.flushAll();
    expect((await db.mentions.get(m.id))?.entityId).toBe(anna.id);
    const after = (await annaOf(db))!;
    expect(after.id).toBe(anna.id);
    expect(after.index).toBe(anna.index);
    expect(after.pseudonym).toBe("Zofia Nowak");
  });

  it("a document deleted while it waits to be re-processed takes its own entities with it", async () => {
    const { db, svc } = await setup();
    await svc.removeDocumentFromProject("p", "d1"); // re-processing d1 (cancelled, never back)
    await svc.removeDocumentFromProject("p", "d1", { forget: true });
    const json = await rowJson(db);
    expect(json).not.toMatch(/Wiśniewsk|wisniewsk|Krakow|krakow|"d1"/i);
    expect(json).toMatch(/Kowalski/);
  });

  it("resolver: only entities the document emptied go (with their merged aliases); waiting survives a reload", () => {
    const r = new EntityResolver();
    r.addMentions([
      { id: "a1", docId: "A", label: "EMAIL_ADDRESS", text: "a@example.com" },
      { id: "b1", docId: "B", label: "EMAIL_ADDRESS", text: "b@example.com" },
      { id: "c1", docId: "C", label: "EMAIL_ADDRESS", text: "c@example.com" },
      { id: "c2", docId: "C", label: "EMAIL_ADDRESS", text: "c2@example.com" },
    ]);
    const [a, b, c, c2] = ["a1", "b1", "c1", "c2"].map((m) => r.entityOf(m)!);
    r.merge(c, [c2]); // c2's entity becomes an alias of c
    r.removeMention("b1"); // empty, but not because of C
    r.removeDocument("A"); // A is being re-processed: a waits for it
    const reloaded = EntityResolver.fromState(r.exportState());
    const dropped = reloaded.forgetDocument("C");
    expect(dropped.sort()).toEqual([c, c2].sort());
    expect(reloaded.hasEntity(a)).toBe(true);
    expect(reloaded.hasEntity(b)).toBe(true);
    // once A is back (settled) and then deleted, a goes too
    expect(reloaded.settleDocument("A")).toBe(true);
    expect(reloaded.forgetDocument("A")).toEqual([]); // no longer waiting and no mention in A: nothing touched
    reloaded.removeDocument("B");
    expect(reloaded.hasEntity(b)).toBe(true);
  });
});
