import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { db } from "@/services/db";
import { markText } from "@/services/entities";
import { buildKeyCsv } from "@/services/export";
import { createProject } from "@/services/project";
import { KeyPassphraseRequiredError, restoreReplyWithKey } from "@/services/restore-key";
import { encrypt, keyFileJson } from "@/services/vault";

const header = "original,replacement,label,entity_id,entity_pseudonym,documents";
const file = (body: string) => new File([body], "renamed-key");

describe("restoring with a private key", () => {
  it("uses actual JSON and CSV exports, including multiline CSV fields, quotes and spreadsheet-sensitive strings", async () => {
    const project = await createProject("Private");
    const docId = crypto.randomUUID();
    const original = '\'+Alpha,\r\n"Beta"';
    const alias = "[ORGANIZATION_NAME_1]";
    await db.documents.add({
      id: docId,
      projectId: project.id,
      name: "sample.txt",
      format: "txt",
      size: original.length,
      sha256: docId,
      addedAt: 1,
      status: "ready",
    });
    await db.contents.add({ docId, text: original, segments: [{ index: 0, start: 0, end: original.length }] });
    const mark = await markText({ docId, start: 0, end: original.length, label: "ORGANIZATION_NAME" });
    const canonical = (await db.entities.get(mark.entityId!))!.canonical;
    const csv = await buildKeyCsv(project.id, "indexed");
    expect(csv).toContain("''+Alpha,\r\n");
    const json = await keyFileJson(project.id, "indexed");
    for (const key of [csv, json]) {
      expect(await restoreReplyWithKey(file(key), `**${alias}**`)).toEqual({
        text: `**${canonical}**`,
        restored: 1,
        ambiguous: 0,
        unmapped: 0,
      });
      const sealed = file(JSON.stringify(await encrypt(key, "kept locally", 100_000)));
      await expect(restoreReplyWithKey(sealed, alias)).rejects.toBeInstanceOf(KeyPassphraseRequiredError);
      await expect(restoreReplyWithKey(sealed, alias, "wrong")).rejects.toThrow("Wrong passphrase");
      expect((await restoreReplyWithKey(sealed, alias, "kept locally")).text).toBe(canonical);
    }
  });

  it("reads historical CSVs without guessing a missing canonical spelling or a formula guard", async () => {
    const csv = [
      header,
      "Robin,[PERSON_NAME_1],PERSON_NAME,a,Jay,2",
      "Mika,[PERSON_NAME_2],PERSON_NAME,b,Casey,2",
      "M. Hart,[PERSON_NAME_2],PERSON_NAME,b,Casey,2",
      "'+123,[PHONE_NUMBER_1],PHONE_NUMBER,c,'+456,1",
      "Robin,Jay,PERSON_NAME,a,Jay,2",
      "Robin,[PERSON_NAME],PERSON_NAME,a,Jay,2",
    ].join("\r\n");
    const reply = "[PERSON_NAME_1] / [PERSON_NAME_2] / [PHONE_NUMBER_1] / Jay / [PERSON_NAME]";
    expect(await restoreReplyWithKey(file("\uFEFF" + csv), reply)).toEqual({
      text: "Robin / [PERSON_NAME_2] / [PHONE_NUMBER_1] / Robin / [PERSON_NAME]",
      restored: 2,
      ambiguous: 2,
      unmapped: 0,
    });
  });

  it("uses an old JSON key's canonical spelling and skips generic replacements", async () => {
    const data = {
      version: 1,
      entities: [{ id: "1", canonical: "Robin Ellis", pseudonym: "Morgan Gray" }],
      mappings: [
        { original: "R. Ellis", replacement: "[PERSON_NAME_1]", label: "PERSON_NAME", entityId: "1" },
        { original: "Robin Ellis", replacement: "Morgan Gray", label: "PERSON_NAME", entityId: "1" },
        { original: "Robin Ellis", replacement: "[PERSON_NAME]", label: "PERSON_NAME", entityId: "1" },
      ],
    };
    for (const key of [data, { v: 1, kind: "pseudoano.key", data }]) {
      expect(
        (await restoreReplyWithKey(file(JSON.stringify(key)), "[PERSON_NAME_1] / Morgan Gray / [PERSON_NAME]")).text,
      ).toBe("Robin Ellis / Robin Ellis / [PERSON_NAME]");
    }
  });

  it("rejects a report, a broken row, a malformed quoted cell and an unsupported wrapper version", async () => {
    for (const input of [
      "file,status\na.txt,ok",
      header + "\nonly,two",
      header + '\n"unterminated',
      '{"version":1,"mappings":[{}]}',
    ]) {
      await expect(restoreReplyWithKey(file(input), "example")).rejects.toThrow(/key exported by Redact/);
    }
    await expect(restoreReplyWithKey(file('{"kind":"pseudoano.key","v":2,"data":{}}'), "test")).rejects.toThrow(
      /Unsupported/,
    );
  });
});
