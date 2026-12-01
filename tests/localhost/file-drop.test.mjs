import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { chromium } from "playwright";
import { modelId } from "../../packages/redact/src/models.mjs";
import { startReview } from "../../packages/redact/src/server.mjs";
import { newRequest, openStore } from "../../packages/redact/src/store.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const files = [
  "edge-03-pdf-tylko-obraz-pl.pdf",
  "ck-02-faktura-fv-2023-05-012.pdf",
  "ck-05-wezwanie-do-zaplaty.pdf",
  "ck-07-odpowiedz-na-pozew.pdf",
  "ck-08-wyrok-z-uzasadnieniem.pdf",
  "edge-01-uklad-dwukolumnowy-pl.pdf",
].map((name) => join(root, "tests/corpus/out/pdf", name));

test("review an image-only PDF, drop five readable PDFs, and share only their text", {
  timeout: 360000,
}, async (t) => {
  if (
    !(await access(files[0]).then(
      () => true,
      () => false,
    ))
  )
    return t.skip("Generate the PDF fixtures with pnpm run corpus.");
  const dir = await mkdtemp(join(tmpdir(), "redact-file-drop-"));
  const store = openStore(dir);
  let server;
  let browser;
  t.after(async () => {
    await browser?.close();
    await server?.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  let models = process.env.REDACT_MODEL_DIR ?? join(root, "models");
  if (
    !(await access(join(models, "config.json")).then(
      () => true,
      () => false,
    ))
  )
    models = join(models, modelId);
  const uiDir = process.env.REDACT_TEST_CLI
    ? join(dirname(process.env.REDACT_TEST_CLI), "ui")
    : join(root, "packages/redact/dist/ui");
  server = await startReview({
    uiDir,
    modelDir: models,
    store,
    request: { ...newRequest(), question: "", files: [] },
    mode: "dashboard",
  });
  browser = await chromium.launch({ proxy: { server: "http://127.0.0.1:1", bypass: "127.0.0.1,localhost" } });
  const context = await browser.newContext({ viewport: { width: 1440, height: 940 }, serviceWorkers: "block" });
  const page = await context.newPage();
  const client = await context.newCDPSession(page);
  const drop = async (paths, x, y) => {
    // Chromium supplies disk-backed File objects through its external drag pipeline.
    const data = { items: [], files: paths, dragOperationsMask: 1 };
    for (const type of ["dragEnter", "dragOver", "drop"])
      await client.send("Input.dispatchDragEvent", { type, x, y, data });
  };
  page.setDefaultTimeout(30000);
  await page.goto(server.url).catch(() => {
    throw new Error("Could not open the paired dashboard.");
  });
  await page.getByRole("heading", { name: "Redact documents" }).waitFor();
  await drop(files.slice(0, 1), 14, 18);
  await page.getByRole("option", { name: new RegExp(basename(files[0])) }).waitFor();
  await page.getByTestId("pdf-scroll").waitFor();
  await page.getByRole("button", { name: "Export files" }).click();
  const fileDialog = page.getByRole("dialog", { name: "Export reviewed files" });
  await expect(fileDialog.getByRole("button", { name: "Approve and download ZIP" })).toHaveCount(0);
  await fileDialog.getByRole("button", { name: "Include scans I reviewed" }).click();
  await expect(fileDialog.getByText("Source-01.pdf", { exact: true })).toBeVisible({ timeout: 30000 });
  await fileDialog.getByRole("button", { name: "Back to documents" }).click();
  assert.equal(store.requests().length, 0);
  const preview = page.getByRole("button", { name: "Preview text" });
  const dialog = page.getByRole("dialog", { name: "Preview text" });
  const scanWarning = dialog.getByText("Image-only PDF. Skipped in the text copy.", { exact: true });
  await preview.click();
  await expect(dialog.getByText("There’s no text to share yet.", { exact: true })).toBeVisible();
  await expect(scanWarning).toHaveCount(1);
  await expect(dialog.getByRole("button", { name: /Approve/, disabled: false })).toHaveCount(0);
  const textField = dialog.getByLabel("Text to share");
  if (await textField.count()) assert.equal(await textField.inputValue(), "");
  assert.equal(store.requests().length, 0);
  await dialog.getByRole("button", { name: "Back to documents" }).click();
  await drop(files.slice(1), 550, 270);
  await expect(page.getByRole("listbox", { name: "Documents in this review" }).getByRole("option")).toHaveCount(6, {
    timeout: 60000,
  });
  await expect(preview).toBeEnabled({ timeout: 210000 });
  for (const path of files) {
    await page.getByRole("option", { name: new RegExp(basename(path)) }).click();
    const canvas = page.getByTestId("pdf-scroll").locator("canvas").first();
    await expect
      .poll(
        () =>
          canvas.evaluate((el) => {
            if (el.width <= 300) return false;
            const pixels = el.getContext("2d").getImageData(0, 0, el.width, el.height).data;
            for (let i = 0; i < pixels.length; i += 16) {
              if (pixels[i + 3] === 255 && pixels[i] < 100 && pixels[i + 1] < 100 && pixels[i + 2] < 100) return true;
            }
            return false;
          }),
        { timeout: 15000, message: "The original PDF page must paint its contents beneath the review highlights." },
      )
      .toBe(true);
  }
  if (process.env.REDACT_TEST_SCREENSHOTS) {
    await mkdir(process.env.REDACT_TEST_SCREENSHOTS, { recursive: true });
    await page.screenshot({ path: join(process.env.REDACT_TEST_SCREENSHOTS, "workspace.png") });
  }
  await preview.click();
  await expect(scanWarning).toHaveCount(1);
  await expect(scanWarning).toBeVisible();
  const output = await textField.inputValue();
  assert.deepEqual(
    [...output.matchAll(/^Source (\d+)$/gm)].map((m) => Number(m[1])),
    [2, 3, 4, 5, 6],
  );
  const sections = output.split(/^Source \d+$/gm).slice(1);
  for (const section of sections)
    assert.ok(section.trim().length > 250, "Each of the five PDFs contributes substantial reviewed text.");
  assert.doesNotMatch(
    output,
    /jankowalski49@transport-kowalski\.pl|edge-03-pdf-tylko-obraz-pl|Image-only PDF|no readable text|Page \d+ omitted/i,
  );
  await page.getByRole("button", { name: "Approve and copy" }).click();
  await page.getByRole("heading", { name: "Review saved" }).waitFor();
  const saved = store.get(store.requests()[0].requestId);
  assert.equal(saved.text, output);
  const hashes = await Promise.all(
    files.map(async (path) =>
      createHash("sha256")
        .update(await readFile(path))
        .digest("hex"),
    ),
  );
  assert.deepEqual(
    saved.sources.map((s) => s.sha256),
    hashes,
  );
});
