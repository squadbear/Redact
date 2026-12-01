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

  it("restores indexed tokens across source spellings, honors overrides, and never persists the reply", async () => {
    const db = new PseudoanoDB("restore-reply-" + crypto.randomUUID());
    try {
      const svc = createEntityService(db);
      const project = projectRecord();
      project.settings.output.mode = "indexed";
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
        text: `**${name}** / dla ${name} / ${email} / [PERSON_NAME_99]`,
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
      // The persisted entity index and canonical name are sufficient even without a resolver.
      expect(await svc.restoreAgentReply("p", reply)).toMatchObject({
        text: `**${name}** / dla ${name} / ${email} / [PERSON_NAME_99]`,
        restored: 3,
      });
      expect(await db.resolvers.get("p")).toBeUndefined();
      // A numbered-looking token is only reversible when the chosen export policy actually issued it.
      await db.projects.update("p", { "settings.output.perLabel": { PERSON_NAME: "redact" } });
      const [explicit] = await svc.computeReplacements("d1", "indexed");
      expect(await svc.restoreAgentReply("p", explicit.replacement)).toMatchObject({
        text: explicit.replacement,
        restored: 0,
      });
      expect(await svc.restoreAgentReply("p", explicit.replacement, "indexed")).toMatchObject({
        text: name,
        restored: 1,
      });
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

  it("leaves an indexed token ambiguous when an ignored, excluded or kept real mention exposes that same spelling", async () => {
    const db = new PseudoanoDB("restore-collision-" + crypto.randomUUID());
    try {
      const svc = createEntityService(db);
      await db.projects.put(projectRecord());
      const name = "Jan Kowalski",
        alias = "[PERSON_NAME_1]";
      await addDocument(db, "first", name);
      await svc.markText({ docId: "first", start: 0, end: name.length, label: "PERSON_NAME" });
      await addDocument(db, "second", alias);
      const second = await svc.markText({ docId: "second", start: 0, end: alias.length, label: "ORGANIZATION_NAME" });
      await svc.setEntityIgnored(second.entityId!, true);
      const expected = { text: alias, restored: 0, ambiguous: 1, unmapped: 0 };
      expect((await svc.computeReplacements("first", "indexed"))[0].replacement).toBe(alias);
      expect(await svc.computeReplacements("second", "indexed")).toEqual([]);
      expect(await svc.restoreAgentReply("p", alias)).toEqual(expected);
      const collision = await svc.exportKeyData("p", "indexed");
      expect(await restoreReplyWithKey(new File([JSON.stringify(collision)], "key.json"), alias)).toEqual(expected);
      await svc.setEntityIgnored(second.entityId!, false);
      await db.projects.update("p", { "settings.output.perLabel": { ORGANIZATION_NAME: "keep" } });
      expect(await svc.restoreAgentReply("p", alias)).toEqual(expected);
      await db.projects.update("p", {
        "settings.output.perLabel": {},
        "settings.detection.enabledLabels": ["PERSON_NAME"],
      });
      await db.mentions.update(second.id, { source: "model" });
      expect(await svc.restoreAgentReply("p", alias)).toEqual(expected);
      // An applied mark now covers the disabled mention, so the real spelling is no longer exposed.
      await svc.markText({ docId: "second", start: 0, end: alias.length, label: "PERSON_NAME" });
      expect(await svc.restoreAgentReply("p", alias)).toMatchObject({ text: name, restored: 1 });
      const key = await svc.exportKeyData("p", "indexed");
      expect(key.mappings.some((row) => row.entityId === second.entityId)).toBe(false);
    } finally {
      await db.delete();
    }
  });
});

describe("restoreAliases: escaped placeholders", () => {
  const rows = [
    alias("[PERSON_NAME_1]", "Lee Gray", "e1"),
    alias("[EMAIL_ADDRESS_1]", "lee@example.com", "e2"),
    alias("[USERNAME_1]", "lgray", "e3"),
  ];

  it("restores placeholders that a Markdown writer escaped", () => {
    expect(restoreAliases("Ask \\[PERSON\\_NAME\\_1\\] or [EMAIL\\_ADDRESS\\_1].", rows)).toEqual({
      text: "Ask Lee Gray or lee@example.com.",
      restored: 2,
      ambiguous: 0,
      unmapped: 0,
    });
  });

  it("counts an escaped unknown placeholder and leaves the reply untouched", () => {
    const input = "See \\[PERSON\\_NAME\\_9\\] and \\[not a token\\].";
    expect(restoreAliases(input, rows)).toEqual({ text: input, restored: 0, ambiguous: 0, unmapped: 1 });
  });

  it("keeps a literal backslash before a placeholder", () => {
    expect(restoreAliases("C:\\Users\\[USERNAME_1]\\Desktop", rows).text).toBe("C:\\Users\\lgray\\Desktop");
  });

  it("restores placeholders in prose right after a link", () => {
    expect(restoreAliases("请访问https://example.com。联系[PERSON_NAME_1]", rows).text).toBe(
      "请访问https://example.com。联系Lee Gray",
    );
  });
});
