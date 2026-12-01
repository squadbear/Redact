import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { startReview } from "../../packages/redact/src/server.mjs";
import { newRequest, openStore } from "../../packages/redact/src/store.mjs";
import { renderRequest } from "../../src/core/requests/index.ts";

const uiDir = process.env.REDACT_TEST_CLI
  ? join(dirname(process.env.REDACT_TEST_CLI), "ui")
  : fileURLToPath(new URL("../../packages/redact/dist/ui", import.meta.url));

test("reopen a saved request, restore its reply, and manage remembered identities", { timeout: 60_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "redact-dashboard-"));
  const store = openStore(dir);
  let server;
  let browser;
  t.after(async () => {
    await browser?.close();
    await server?.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  const modelDir = join(dir, "empty-model-directory");
  await mkdir(modelDir);
  const original = newRequest();
  const collection = store.collection("Editorial");
  const fileReview = newRequest();
  store.save({
    ...fileReview,
    text: "Saved file receipt",
    aliases: {},
    sources: [
      {
        id: "source",
        format: "pdf",
        sha256: "0".repeat(64),
        exported: { name: "Source-01.pdf", sha256: "1".repeat(64) },
      },
    ],
  });
  const rendered = renderRequest({
    ...original,
    collection,
    choices: { person: "new" },
    question: { text: "", mentions: [] },
    sources: [
      {
        text: "Robin finished.",
        mentions: [{ start: 0, end: 5, entityId: "person", label: "PERSON_NAME", canonical: "Robin" }],
      },
    ],
  });
  const [token] = Object.keys(rendered.aliases);
  store.save({
    ...original,
    ...rendered,
    collectionId: collection.id,
    sources: [{ id: "source-one", format: "txt", sha256: "0".repeat(64) }],
  });

  server = await startReview({
    uiDir,
    modelDir,
    store,
    request: { ...newRequest(), question: "", files: [], savedRequestId: fileReview.requestId },
    mode: "dashboard",
  });
  server.result.catch(() => {});
  browser = await chromium.launch({ proxy: { server: "http://127.0.0.1:1", bypass: "127.0.0.1,localhost" } });
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const origin = new URL(server.url).origin;
  await context.route(/^https?:/, (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  page.setDefaultTimeout(12_000);
  // A tab opened without the private launch link must stay in launcher mode.
  const unpaired = await context.newPage();
  await unpaired.goto(origin + "/app/");
  await unpaired
    .getByRole("alert")
    .filter({ hasText: /review link from the local Redact launcher/ })
    .waitFor({ timeout: 12000 });
  assert.deepEqual(await unpaired.evaluate(() => indexedDB.databases()), []);
  await unpaired.close();
  // Playwright navigation errors may include the URL and fragment. Keep the local pairing credential private.
  await page.goto(server.url).catch(() => {
    throw new Error("Could not open the paired local dashboard.");
  });
  await page.getByLabel("Paste AI reply").waitFor();
  assert.equal(new URL(page.url()).hash, "");
  const copies = page.locator("details").filter({ has: page.getByText("Files you shared", { exact: true }) });
  assert.equal(await copies.getAttribute("open"), null);
  await copies.locator("summary").click();
  await copies.getByText("Source-01.pdf", { exact: true }).waitFor();
  assert.equal(await page.getByText("Saved file receipt", { exact: true }).count(), 0);
  await page.getByRole("button", { name: "Back to start" }).click();
  await page.getByRole("button", { name: "Restore a reply", exact: true }).click();
  const openOriginal = () => page.getByRole("button", { name: new RegExp(original.requestId) }).click();
  await openOriginal();
  const unknown = "[OTHER_PERSON_NAME_99]";
  const reply = [
    "## Decision",
    "",
    `- **${token}** approved ${unknown}.`,
    "",
    "| Owner | Status |",
    "| --- | --- |",
    `| ${token} | Approved |`,
    "",
    "![Chart](https://example.invalid/image.png)",
    "",
    '<img src="https://example.invalid/tracker">',
  ].join("\n");
  const external = [];
  await context.route("https://example.invalid/**", async (route) => {
    external.push(route.request().url());
    await route.abort();
  });
  const input = page.getByLabel("Paste AI reply");
  const restore = page.getByRole("button", { name: "Restore original details" });
  await input.waitFor();
  assert.equal(await restore.isDisabled(), true);
  await context.grantPermissions(["clipboard-write"], { origin });
  await page.evaluate((text) => navigator.clipboard.writeText(text), reply);
  await input.focus();
  await page.keyboard.press("ControlOrMeta+v");
  assert.equal(await input.inputValue(), reply);
  await restore.click();
  const output = page.getByRole("article", { name: "Restored reply" });
  await output.getByRole("heading", { name: "Decision" }).waitFor();
  assert.equal(await output.locator("li strong").textContent(), "Robin");
  assert.equal(await output.getByRole("cell", { name: "Robin" }).count(), 1);
  assert.equal(await output.locator("img, iframe").count(), 0);
  assert.deepEqual(external, []);
  assert.equal(await input.inputValue(), reply);
  const raw = page.getByRole("textbox", { name: "Restored text" });
  await page.getByRole("radio", { name: "TXT", exact: true }).click();
  assert.equal(await raw.inputValue(), reply.replaceAll(token, "Robin"));
  await page.getByRole("radio", { name: "Markdown", exact: true }).click();
  await output.getByRole("heading", { name: "Decision" }).waitFor();
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "writeText", {
      value: async () => {
        throw new DOMException("Clipboard blocked", "NotAllowedError");
      },
    });
  });
  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await raw.waitFor();
  const selected = await raw.evaluate((field) => field.value.slice(field.selectionStart, field.selectionEnd));
  assert.equal(selected, reply.replaceAll(token, "Robin"));
  await page.getByText(/1 unknown placeholder left/).waitFor();
  await page.getByRole("list", { name: "Unknown placeholders" }).getByText(unknown, { exact: true }).waitFor();

  await page.getByRole("button", { name: "Review again" }).click();
  await page.getByLabel("Locate source 1").waitFor();
  await page.getByRole("button", { name: "Skip missing files" }).click();
  await page.getByRole("button", { name: "Review actions" }).click();
  await page.getByRole("menuitem", { name: "Cancel review" }).click();
  await page.getByRole("button", { name: "Restore a reply", exact: true }).click();
  await page.getByText("Reusable placeholders", { exact: true }).click();
  await page.getByRole("button", { name: "Manage saved names" }).click();
  await page.getByRole("combobox", { name: "Placeholder group", exact: true }).selectOption(collection.id);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByLabel("Preferred spelling").fill("Robin Ellis");
  await page.getByLabel("Private note").fill("editor");
  await page.getByRole("button", { name: "Save spelling" }).click();
  await page.getByText("Saved for future requests.").waitFor();
  assert.equal(store.getCollection(collection.id).identities[0].note, "editor");

  await page.getByRole("button", { name: "Forget group" }).click();
  await page.getByText(/currently contains 1 review/).waitFor();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Back to start" }).click();
  await page.getByRole("button", { name: "Restore a reply", exact: true }).click();
  await openOriginal();
  await input.fill(token);
  await restore.click();
  await output.getByText("Robin", { exact: true }).waitFor();
  await input.fill("");
  assert.equal(await output.count(), 0);
  assert.equal(await restore.isDisabled(), true);
});
