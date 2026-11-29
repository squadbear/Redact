import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { type ReplyAlias, restoreAliases } from "@/core/pseudo/restore";
import type { ProjectRecord } from "@/services/contracts";
import { PseudoanoDB } from "@/services/db";
import { createEntityService } from "@/services/entities";
import { defaultProjectSettings } from "@/services/project";
import { restoreReplyWithKey } from "@/services/restore-key";

const alias = (replacement: string, original: string, entityId: string, reversible = true): ReplyAlias => ({
  replacement,
  original,
  canonical: original,
  entityId,
  reversible,
});

function projectRecord(): ProjectRecord {
  return {
    id: "p",
    name: "Example",
    createdAt: 1,
    updatedAt: 1,
    settings: defaultProjectSettings(),
    secret: "12".repeat(32),
    allowList: [],
  };
}

async function addDocument(db: PseudoanoDB, id: string, text: string) {
  await db.documents.put({
    id,
    projectId: "p",
    name: "example.txt",
    format: "txt",
    size: text.length,
    sha256: id,
    addedAt: 1,
    status: "ready",
  });
  await db.contents.put({ docId: id, text, segments: [{ index: 0, start: 0, end: text.length }] });
}

describe("restoring an agent reply", () => {
  it("matches longest exact aliases in one pass, preserving Markdown, originals and unknown tokens", () => {
    const rows = [alias("Mira", "Jan", "1"), alias("Mira Scott", "Mira", "2"), alias("[PERSON_NAME_2]", "Kasia", "3")];
    const text =
      "## **Mira Scott**\r\n_Mira_ / MiRA / Miraż / sub.Mira / Mira@example.org / `[PERSON_NAME_2]` / [PERSON_NAME_12]";
    const result = restoreAliases(text, rows);
    expect(result).toEqual({
      text: "## **Mira**\r\n_Jan_ / MiRA / Miraż / sub.Mira / Mira@example.org / `Kasia` / [PERSON_NAME_12]",
      restored: 3,
      ambiguous: 0,
      unmapped: 1,
    });
  });

  it("keeps different email addresses and compound surnames intact while preserving quotes and possessives", () => {
    const rows = [alias("sam@example.com", "jane@example.org", "1"), alias("Connor", "Ellis", "2")];
    const input = "team+sam@example.com / sam@example.com / O’Connor / 'Connor' / Connor’s / Connor'Dell";
    expect(restoreAliases(input, rows)).toEqual({
      text: "team+sam@example.com / jane@example.org / O’Connor / 'Ellis' / Ellis’s / Connor'Dell",
      restored: 3,
      ambiguous: 0,
      unmapped: 0,
    });
  });

  it("never guesses between shared aliases, partial matches inside them, or anonymous labels", () => {
    const rows = [
      alias("Lee", "Maria", "1"),
      alias("Lee Gray", "A", "2"),
      alias("Lee Gray", "B", "3"),
      alias("[PERSON_NAME]", "A", "2", false),
      alias("[PERSON_NAME]", "B", "3", false),
    ];
    expect(restoreAliases("Lee Gray / Lee / [PERSON_NAME]", rows)).toEqual({
      text: "Lee Gray / Maria / [PERSON_NAME]",
      restored: 1,
      ambiguous: 1,
      unmapped: 0,
    });
  });

  it("restores actual collection exports and their grammatical forms, honors overrides, and never persists the reply", async () => {
    const db = new PseudoanoDB("restore-reply-" + crypto.randomUUID());
    try {
      const svc = createEntityService(db);
      const project = projectRecord();
      project.settings.output.mode = "pseudonym";
      project.settings.output.indexedTemplate = "<{label}:{n}>";
      project.settings.output.perLabel = { EMAIL_ADDRESS: "indexed" };
      await db.projects.put(project);
      await db.projects.put({ ...project, id: "other", name: "Another" });
      const name = "Jan Kowalski",
        genitive = "Jana Kowalskiego",
        email = "jan@example.org";
      const texts = [`${name} podpisał dokument. ${email}`, `Dla ${genitive}.`];
      for (const [i, text] of texts.entries()) {
        const id = "d" + i;
        await addDocument(db, id, text);
        const person = i === 0 ? name : genitive;
        const start = text.indexOf(person);
        const spans = [
          {
            label: "PERSON_NAME" as const,
            text: person,
            start,
            end: start + person.length,
            score: 1,
            source: "model" as const,
          },
        ];
        await svc.ingestDetections("p", id, text, spans);
        if (i === 0)
          await svc.markText({ docId: id, start: text.indexOf(email), end: text.length, label: "EMAIL_ADDRESS" });
      }
      await svc.flushAll();
      const key = await svc.exportKeyData("p");
      const [nameAlias, emailAlias] = await svc.computeReplacements("d0");
      const [genitiveAlias] = await svc.computeReplacements("d1");
      expect(nameAlias.replacement).not.toBe(name);
      expect(emailAlias.replacement).toBe("<EMAIL_ADDRESS:1>");
      expect(key.mappings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ original: genitive, replacement: genitiveAlias.replacement }),
        ]),
      );
      const reply = `**${nameAlias.replacement}** / dla ${genitiveAlias.replacement} / ${emailAlias.replacement} / [PERSON_NAME_99]`;
      const before = await Promise.all(db.tables.map((t) => t.toArray()));
      expect(await svc.restoreAgentReply("p", reply)).toEqual({
        text: `**${name}** / dla ${genitive} / ${email} / [PERSON_NAME_99]`,
        restored: 3,
        ambiguous: 0,
        unmapped: 1,
      });
      const file = new File([JSON.stringify({ kind: "pseudoano.key", v: 1, data: key })], "export.json");
      expect(await restoreReplyWithKey(file, reply)).toEqual(await svc.restoreAgentReply("p", reply));
      expect(await svc.restoreAgentReply("other", reply)).toEqual({
        text: reply,
        restored: 0,
        ambiguous: 0,
        unmapped: 1,
      });
      const [indexed] = await svc.computeReplacements("d1", "indexed");
      expect(await svc.restoreAgentReply("p", indexed.replacement, "indexed")).toMatchObject({
        text: name,
        restored: 1,
      });
      expect(await Promise.all(db.tables.map((t) => t.toArray()))).toEqual(before);
      await db.resolvers.delete("p");
      // Older collections can keep a canonical alias and stable indices without enough data to prove inflected aliases.
      expect(await svc.restoreAgentReply("p", reply)).toMatchObject({
        text: `**${name}** / dla ${genitiveAlias.replacement} / ${email} / [PERSON_NAME_99]`,
        restored: 2,
      });
      expect(await db.resolvers.get("p")).toBeUndefined();
      await db.projects.update("p", { "settings.output.mode": "redact", "settings.output.perLabel": {} });
      expect(await svc.restoreAgentReply("p", "████ [PERSON_NAME]")).toEqual({
        text: "████ [PERSON_NAME]",
        restored: 0,
        ambiguous: 0,
        unmapped: 0,
      });
    } finally {
      await db.delete();
    }
  });

  it("leaves a locked alias ambiguous when an ignored, excluded or kept real mention exposes that same spelling", async () => {
    const db = new PseudoanoDB("restore-collision-" + crypto.randomUUID());
    try {
      const svc = createEntityService(db);
      await db.projects.put(projectRecord());
      const name = "Jan Kowalski",
        alias = "Mika Hart";
      await addDocument(db, "first", name);
      const first = await svc.markText({ docId: "first", start: 0, end: name.length, label: "PERSON_NAME" });
      await svc.setPseudonym(first.entityId!, alias);
      await addDocument(db, "second", alias);
      const second = await svc.markText({ docId: "second", start: 0, end: alias.length, label: "ORGANIZATION_NAME" });
      await svc.setEntityIgnored(second.entityId!, true);
      const expected = { text: alias, restored: 0, ambiguous: 1, unmapped: 0 };
      expect((await svc.computeReplacements("first", "pseudonym"))[0].replacement).toBe(alias);
      expect(await svc.computeReplacements("second", "pseudonym")).toEqual([]);
      expect(await svc.restoreAgentReply("p", alias, "pseudonym")).toEqual(expected);
      const collision = await svc.exportKeyData("p", "pseudonym");
      expect(await restoreReplyWithKey(new File([JSON.stringify(collision)], "key.json"), alias)).toEqual(expected);
      await svc.setEntityIgnored(second.entityId!, false);
      await db.projects.update("p", { "settings.output.perLabel": { ORGANIZATION_NAME: "keep" } });
      expect(await svc.restoreAgentReply("p", alias, "pseudonym")).toEqual(expected);
      await db.projects.update("p", {
        "settings.output.perLabel": {},
        "settings.detection.enabledLabels": ["PERSON_NAME"],
      });
      await db.mentions.update(second.id, { source: "model" });
      expect(await svc.restoreAgentReply("p", alias, "pseudonym")).toEqual(expected);
      // An applied mark now covers the disabled mention, so the real spelling is no longer exposed.
      const overlapping = await svc.markText({ docId: "second", start: 0, end: alias.length, label: "PERSON_NAME" });
      await svc.setPseudonym(overlapping.entityId!, "Morgan Sims");
      expect(await svc.restoreAgentReply("p", alias, "pseudonym")).toMatchObject({ text: name, restored: 1 });
      const key = await svc.exportKeyData("p", "pseudonym");
      expect(key.mappings.some((row) => row.entityId === second.entityId)).toBe(false);
    } finally {
      await db.delete();
    }
  });
});
