import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import type { KeyFileData } from "../../src/services/entity-output";
import { expect, persistentState, snapshot, test } from "./fixtures/app";

const name = "Jan Kowalski";
const agreement = `Consultant: ${name}. Draft due in June.`;

async function prepareCollection(page: Page) {
  await page.goto("/app/");
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByText("Choose files").click()]);
  await chooser.setFiles([
    { name: "agreement.txt", mimeType: "text/plain", buffer: Buffer.from(agreement) },
    { name: "amendment.txt", mimeType: "text/plain", buffer: Buffer.from(`Consultant: ${name}. Draft due in July.`) },
  ]);
  await expect
    .poll(async () => (await snapshot(page)).docs.filter((d) => d.status === "ready").length, { timeout: 180000 })
    .toBe(2);

  // Review the known fictional name explicitly so the round trip is independent of detector recall.
  await page.evaluate(
    async ({ svcPath, dbPath, name }) => {
      const { services } = (await import(svcPath)) as typeof import("../../src/services");
      const { db } = (await import(dbPath)) as typeof import("../../src/services/db");
      for (const { id } of await db.documents.toArray()) {
        const content = await services.getContent(id);
        const start = content!.text.indexOf(name);
        await services.markText({ docId: id, label: "PERSON_NAME", start, end: start + name.length });
      }
    },
    { svcPath: "/src/services/index.ts", dbPath: "/src/services/db.ts", name },
  );
}

async function exportFiles(page: Page, mode: "indexed" | "pseudonym", keyFormat: "JSON" | "CSV", passphrase = "") {
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Export", exact: true });
  await dialog.getByRole("combobox", { name: "Output mode" }).click();
  await page.getByRole("option", { name: mode === "pseudonym" ? "Pseudonym" : "Indexed", exact: true }).click();
  await dialog.getByRole("radio", { name: keyFormat, exact: true }).click();
  await dialog.getByPlaceholder(/^Passphrase/).fill(passphrase);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "Export 2", exact: true }).click(),
  ]);
  const files = unzipSync(await readFile((await download.path())!));
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  return files;
}

test("restore an agent's Markdown from two files using the same settings as the export", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await prepareCollection(page);
  for (const mode of ["indexed", "pseudonym"] as const) {
    const files = await exportFiles(page, mode, "JSON");
    const key: { data: KeyFileData } = JSON.parse(strFromU8(files["pseudonymization-key.json"]));
    const row = key.data.mappings.find((m) => m.original === name && m.label === "PERSON_NAME");
    expect(row?.documents).toBe(2);
    expect(row!.replacement).not.toBe(name);
    for (const file of ["agreement.anon.txt", "amendment.anon.txt"]) {
      expect(strFromU8(files[file])).toContain(row!.replacement);
      expect(strFromU8(files[file])).not.toContain(name);
    }
    await page.getByRole("button", { name: "Restore agent reply", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Restore agent reply" });
    const input = dialog.getByRole("textbox", { name: "Agent reply", exact: true });
    await expect(input).toHaveValue("");
    const reply = (person: string) => `## Review\n\n- **${person}** delivers in July.\n- Check [PERSON_NAME_999].`;
    await input.fill(reply(row!.replacement));
    if (mode === "pseudonym") {
      await dialog.getByRole("combobox", { name: "Replacement used for export" }).click();
      await page.getByRole("option", { name: "Pseudonyms", exact: true }).click();
    }
    await dialog.getByRole("button", { name: "Restore original details", exact: true }).click();
    await expect(dialog.getByRole("textbox", { name: "Restored reply", exact: true })).toHaveValue(reply(name));
    await dialog.getByRole("button", { name: "Copy restored reply", exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(reply(name));
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }
});

test("restore with exported keys in a fresh browser without importing the source collection", async ({
  page,
  browser,
}) => {
  await prepareCollection(page);
  const recipient = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await recipient.goto(page.url());
    await expect(recipient.getByText("Choose files")).toBeVisible();
    const before = await persistentState(recipient);
    expect(before.app?.documents).toEqual([]);

    const more = recipient.getByRole("button", { name: "More actions" });
    await more.tap();
    await recipient.getByRole("menuitem", { name: "Restore agent reply", exact: true }).tap();
    const dialog = recipient.getByRole("dialog", { name: "Restore agent reply", exact: true });
    await dialog.getByRole("radio", { name: "Key file", exact: true }).click();
    await dialog.getByRole("heading", { name: "Restore agent reply", exact: true }).drop({
      files: { name: "sample-note.txt", mimeType: "text/plain", buffer: Buffer.from("A sample clause.") },
    });
    await expect(recipient).toHaveURL(page.url());
    expect((await snapshot(recipient)).docs).toEqual([]);
    const key = dialog.getByLabel("Exported key file", { exact: true });
    const input = dialog.getByRole("textbox", { name: "Agent reply", exact: true });
    const restore = dialog.getByRole("button", { name: "Restore original details", exact: true });
    const output = dialog.getByRole("textbox", { name: "Restored reply", exact: true });
    await input.fill("[PERSON_NAME_1]");
    await key.setInputFiles({
      name: "unrelated.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("unrelated,column\na,b"),
    });
    await restore.click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(output).toHaveCount(0);

    for (const sample of [
      { format: "JSON", mode: "indexed", filename: "pseudonymization-key.json", passphrase: "" },
      { format: "CSV", mode: "pseudonym", filename: "pseudonymization-key.csv", passphrase: "" },
      {
        format: "CSV",
        mode: "indexed",
        filename: "pseudonymization-key.csv.encrypted.json",
        passphrase: "sample-only-passphrase",
      },
    ] as const) {
      const files = await exportFiles(page, sample.mode, sample.format, sample.passphrase);
      const excerpt = strFromU8(files["agreement.anon.txt"]);
      expect(excerpt).not.toContain(name);
      await key.setInputFiles({
        name: sample.filename,
        mimeType: sample.filename.endsWith(".json") ? "application/json" : "text/csv",
        buffer: Buffer.from(files[sample.filename]),
      });
      await expect(output).toHaveCount(0);
      const reply = (text: string) => `**Excerpt**\n\n${text}\n\nCheck [PERSON_NAME_999].`;
      await input.fill(reply(excerpt));
      if (sample.passphrase) {
        const passphrase = dialog.getByLabel("Key passphrase");
        await passphrase.fill("wrong-passphrase");
        await restore.click();
        await expect(dialog.getByRole("alert")).toBeVisible();
        await expect(output).toHaveCount(0);
        await passphrase.fill(sample.passphrase);
      }
      await restore.click();
      await expect(output).toHaveValue(reply(agreement));
    }
    await dialog.getByRole("radio", { name: "Current collection", exact: true }).click();
    await expect(output).toHaveCount(0);
    await dialog.getByRole("radio", { name: "Key file", exact: true }).click();
    await expect(key).toHaveValue("");
    await expect(restore).toBeDisabled();
    await recipient.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(more).toBeFocused();
    expect((await persistentState(recipient)).app).toEqual(before.app);
  } finally {
    await recipient.close();
  }
});
