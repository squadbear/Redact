import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { Document, Packer, Paragraph } from "docx";
import { strFromU8, unzipSync } from "fflate";
import { PDFDocument } from "pdf-lib";
import { chromium } from "playwright";

const cli =
  process.env.REDACT_TEST_CLI ?? fileURLToPath(new URL("../../packages/redact/dist/cli.mjs", import.meta.url));
const libraryPath = join(dirname(cli), "index.mjs");
const models = process.env.REDACT_MODEL_DIR ?? fileURLToPath(new URL("../../models", import.meta.url));

// The library keeps text and ZIP delivery. The CLI saves files in .redact/<id>/ or in --out DIR.
const library = (options) => `
const { prepare } = await import(${JSON.stringify(libraryPath)});
const result = await prepare({
  files: process.argv.slice(1),
  openBrowser: false,
  onReady: (url) => process.stderr.write(url + "\\n"),
  ...${JSON.stringify(options)},
});
process.stdout.write(result.text);
`;

for (const output of ["library text", "library zip", "files", "named files", "out folder", "kept-open files"])
  test(`review two documents, deliver ${output} and show the restored reply offline`, {
    timeout: 180000,
  }, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "redact-roundtrip-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const env = { ...process.env, REDACT_MODEL_DIR: models, REDACT_DATA_DIR: join(dir, "private") };
    const agreement = join(dir, "Agreement.docx");
    const amendment = join(dir, "Amendment.pdf");
    const email = "robin@example.com";
    const word = new Document({
      creator: "private-word-author",
      sections: [{ children: [new Paragraph(`Send the draft to ${email}. The code word is bluebird.`)] }],
    });
    const pdf = await PDFDocument.create();
    pdf.setTitle("private-pdf-title");
    pdf.addPage().drawText(`Confirm with ${email}, then send the draft.`, { x: 40, y: 600, size: 12 });
    await writeFile(agreement, await Packer.toBuffer(word));
    await writeFile(amendment, await pdf.save());

    const zipPath = join(dir, "agent-files.zip");
    const keepOpen = output === "kept-open files";
    const directoryMode = !output.startsWith("library");
    const named = output === "named files";
    const defaultFolder = directoryMode && output !== "out folder";
    const workspace = join(await realpath(dir), "agent-workspace");
    let folder = join(workspace, "reviewed");
    const cliArgs =
      output === "library text"
        ? ["--input-type=module", "-e", library({}), agreement, amendment]
        : output === "library zip"
          ? ["--input-type=module", "-e", library({ out: zipPath }), agreement, amendment]
          : [cli, "files", ...(named ? [agreement, amendment] : []), ...(defaultFolder ? [] : ["--out", folder])];
    if (keepOpen) cliArgs.push("--keep-open");
    const captureOpen = directoryMode && process.platform !== "win32";
    const opened = join(dir, "desktop-opened-url");
    if (directoryMode) await mkdir(workspace);
    if (captureOpen) {
      // Capture what the OS opener receives, separately from everything printed to the calling agent.
      const bin = join(dir, "bin");
      await mkdir(bin);
      await writeFile(
        join(bin, process.platform === "darwin" ? "open" : "xdg-open"),
        '#!/bin/sh\nprintf "%s" "$1" > "$REDACT_TEST_OPENED"\n',
        { mode: 0o700 },
      );
      env.PATH = bin + delimiter + process.env.PATH;
      env.REDACT_TEST_OPENED = opened;
    } else if (directoryMode) cliArgs.push("--no-open");
    const child = spawn(process.execPath, cliArgs, { env, cwd: directoryMode ? workspace : undefined });
    t.after(() => child.kill());
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
    });
    const finished = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    let link;
    if (captureOpen) {
      await expect
        .poll(
          async () => {
            link = await readFile(opened, "utf8").catch(() => "");
            return link.length > 0;
          },
          { timeout: 30000 },
        )
        .toBe(true);
    } else
      link = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Local review did not start.")), 30000);
        const check = () => {
          const match = /http:\/\/127\.0\.0\.1:\d+\/\S+(?=\n)/.exec(stderr);
          if (match) {
            clearTimeout(timer);
            child.stderr.off("data", check);
            resolve(match[0]);
          }
        };
        child.stderr.on("data", check);
        finished.then(() => {
          clearTimeout(timer);
          reject(new Error(stderr.replace(/http:\S+/g, "[private link]")));
        });
      });
    const origin = new URL(link).origin;
    const origins = new Set([origin]);
    const browser = await chromium.launch({ proxy: { server: "http://127.0.0.1:1", bypass: "127.0.0.1,localhost" } });
    t.after(() => browser.close());
    const context = await browser.newContext({ serviceWorkers: "block" });
    const external = [];
    const downloads = [];
    await context.route(/^https?:/, async (route) => {
      const target = new URL(route.request().url()).origin;
      if (origins.has(target)) return route.continue();
      external.push(target);
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(90000);
    const errors = [];
    page.on("download", (item) => downloads.push(item.suggestedFilename()));
    page.on("pageerror", (err) => errors.push(err.message));
    try {
      await page.goto(link);
      if (directoryMode && !named) {
        const [chooser] = await Promise.all([
          page.waitForEvent("filechooser"),
          page.getByText("Choose files", { exact: true }).click(),
        ]);
        await chooser.setFiles([agreement, amendment]);
      }
      await expect(page.getByRole("button", { name: "Export files" })).toBeEnabled({ timeout: 90000 });
      assert.equal(new URL(page.url()).pathname, "/app/");
      assert.equal(await page.getByRole("textbox", { name: "Your question" }).count(), 0);
      await expect(page.getByRole("button", { name: "Incognito", exact: true })).toHaveCount(0);
      await page.getByRole("option", { name: /Agreement.docx/ }).click();
      const toolbar = page.getByTestId("selection-toolbar");
      const passage = page.getByTestId("text-scroll").locator("[data-o]").filter({ hasText: "bluebird" }).first();
      // Double-click the word at its actual screen position in the document viewer.
      await expect(async () => {
        const point = await passage.evaluate((el) => {
          const range = new Range();
          const node = el.firstChild;
          const offset = node.textContent.indexOf("bluebird");
          range.setStart(node, offset);
          range.setEnd(node, offset + "bluebird".length);
          const rect = range.getBoundingClientRect();
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        });
        await page.mouse.dblclick(point.x, point.y);
        await expect(toolbar).toContainText("bluebird", { timeout: 1000 });
      }).toPass({ timeout: 10000 });
      await toolbar.locator("[data-quick-label]").first().click();
      await toolbar.waitFor({ state: "hidden" });
      assert.equal(stdout, "");
      assert.deepEqual(await page.evaluate(() => indexedDB.databases()), []);
      assert.equal(await page.evaluate(() => localStorage.getItem("pseudoano.ui.v1")), null);
      let preview;
      let emailToken;
      let codeWord;
      if (output === "library text") {
        await page.getByRole("button", { name: "Preview text" }).click();
        await expect(page.getByRole("dialog", { name: "Preview text" })).toBeVisible();
        preview = await page.getByLabel("Text to share").inputValue();
        assert.match(preview, /Source 1\n/);
        assert.match(preview, /Source 2\n/);
        assert.doesNotMatch(
          preview,
          /robin@example\.com|bluebird|Agreement\.docx|Amendment\.pdf|private-word-author|private-pdf-title/,
        );
        emailToken = /Send the draft to (\[EMAIL_ADDRESS_\d+\])/.exec(preview)?.[1];
        assert.equal(preview.split(emailToken).length - 1, 2);
        codeWord = /The code word is (\[[A-Z0-9_]+\])\./.exec(preview)?.[1];
        await page.getByRole("button", { name: "Approve and return to terminal" }).click();
        assert.equal(await finished, 0);
        assert.equal(stdout, preview);
      } else {
        await page.keyboard.press("ControlOrMeta+e");
        const dialog = page.getByRole("dialog", { name: "Export reviewed files" });
        await expect(dialog.getByText("Source-01.docx")).toBeVisible();
        await expect(dialog.getByText("Source-02.pdf")).toBeVisible();
        await expect(dialog.getByText("Reviewed.md", { exact: true })).toBeVisible();
        if (directoryMode) {
          if (defaultFolder) {
            folder = await dialog
              .locator("code")
              .filter({ hasText: /\.redact\/r_[A-Z0-9]+$/ })
              .textContent();
            assert.equal(dirname(folder), join(workspace, ".redact"));
            // The default parent ignores itself in Git before anything is approved.
            assert.deepEqual(await readdir(workspace), [".redact"]);
            assert.deepEqual(await readdir(dirname(folder)), [".gitignore"]);
            assert.match(await readFile(join(dirname(folder), ".gitignore"), "utf8"), /^\*$/m);
          } else assert.deepEqual(await readdir(workspace), []);
          await expect(dialog.getByText(folder, { exact: true })).toBeVisible();
          assert.equal(stdout, "");
        }
        await dialog
          .getByRole("button", { name: directoryMode ? "Approve and save files" : "Approve and save agent-files.zip" })
          .click();
        if (keepOpen) {
          await expect.poll(() => stdout).toBe(folder + "\n");
          assert.equal(child.exitCode, null);
        } else assert.equal(await finished, 0);
        let files;
        if (directoryMode) {
          assert.equal(stdout, folder + "\n");
          assert.deepEqual(downloads, []);
          if (captureOpen) assert.doesNotMatch(stderr, /127\.0\.0\.1|Agreement\.docx|Amendment\.pdf/);
          const names = (await readdir(folder)).sort();
          files = Object.fromEntries(
            await Promise.all(names.map(async (name) => [name, await readFile(join(folder, name))])),
          );
        } else files = unzipSync(await readFile(zipPath));
        assert.deepEqual(Object.keys(files).sort(), ["Reviewed.md", "Source-01.docx", "Source-02.pdf"]);
        const doc = unzipSync(files["Source-01.docx"]);
        const body = strFromU8(doc["word/document.xml"]);
        assert.doesNotMatch(body, /robin@example\.com|bluebird/);
        // Read the PDF as an agent would. The full token must sit between the same words and punctuation.
        const markdown = strFromU8(files["Reviewed.md"]);
        emailToken = /Confirm with (\[EMAIL_ADDRESS_\d+\]), then send the draft\./.exec(markdown)?.[1];
        assert.ok(emailToken);
        assert.ok(body.includes(emailToken));
        assert.ok(markdown.includes("Source-02.pdf"));
        assert.doesNotMatch(markdown, /robin@example\.com|Agreement\.docx|Amendment\.pdf|private-pdf-title|bluebird/);
        codeWord = [...body.matchAll(/\[[A-Z0-9_]+_\d+\]/g)].map((m) => m[0]).find((token) => token !== emailToken);
        const pdf = await PDFDocument.load(files["Source-02.pdf"]);
        assert.equal(pdf.getPageCount(), 1);
        assert.notEqual(pdf.getTitle(), "private-pdf-title");
      }
      assert.ok(emailToken);
      assert.ok(codeWord);
      assert.notEqual(codeWord, emailToken);
      assert.deepEqual(external, []);
      assert.deepEqual(errors, []);
      const id = /Saved request (r_[A-Z0-9]+)/.exec(stderr)?.[1];
      assert.ok(id);
      if (directoryMode) {
        if (defaultFolder) assert.equal(basename(folder), id);
        assert.ok(
          stderr.includes(` open ${id} ${join(folder, "reply.md")}\n`),
          "the hint names the reply by absolute path",
        );
      }

      // The reply view needs no model or originals and prints counts only. Restored text appears in the browser.
      await Promise.all([unlink(agreement), unlink(amendment)]);
      const offline = { ...env, REDACT_MODEL_DIR: join(dir, "absent-model") };
      const unknown = "[OTHER_REQUEST_PERSON_NAME_99]";
      const reply = join(dir, "reply.md");
      await writeFile(
        reply,
        `**${emailToken}** confirms ${codeWord}. Ask ${unknown}. [Mail](https://example.net/?to=${emailToken})\n`,
      );
      const reveal = spawn(process.execPath, [cli, "open", id, reply, "--no-open"], { env: offline });
      t.after(() => reveal.kill());
      let revealOut = "";
      let revealErr = "";
      reveal.stdout.setEncoding("utf8").on("data", (chunk) => {
        revealOut += chunk;
      });
      reveal.stderr.setEncoding("utf8").on("data", (chunk) => {
        revealErr += chunk;
      });
      const revealed = new Promise((resolve) => reveal.once("close", resolve));
      await expect.poll(() => /http:\/\/127\.0\.0\.1:\d+\/\S+(?=\n)/.test(revealErr), { timeout: 30000 }).toBe(true);
      assert.match(revealErr, /^3 placeholders restored, 1 not from this review\./);
      assert.doesNotMatch(revealErr, /robin@example\.com|bluebird/);
      const revealLink = /http:\/\/127\.0\.0\.1:\d+\/\S+(?=\n)/.exec(revealErr)[0];
      origins.add(new URL(revealLink).origin);
      const replyPage = await context.newPage();
      replyPage.on("pageerror", (err) => errors.push(err.message));
      await replyPage.goto(revealLink);
      const article = replyPage.getByRole("article", { name: "Restored reply" });
      await expect(article).toContainText(`${email} confirms bluebird. Ask ${unknown}.`);
      // Links are shown as text with their address, so no click can send a restored value to a website.
      await expect(article.getByRole("link")).toHaveCount(0);
      await expect(article).toContainText(`Mail (https://example.net/?to=${email})`);
      await expect(replyPage.getByRole("list", { name: "Unknown placeholders" })).toContainText(unknown);
      await replyPage.close();
      reveal.kill("SIGINT");
      assert.equal(await revealed, 0);
      assert.equal(revealOut, "");
      assert.deepEqual(external, []);
      assert.deepEqual(errors, []);
      if (keepOpen) {
        await page.getByRole("button", { name: "Paste AI reply" }).click();
        await page.getByLabel("Paste AI reply").fill(`Send this to ${emailToken}.`);
        await page.getByRole("button", { name: "Restore original details" }).click();
        await expect(page.getByRole("article", { name: "Restored reply" })).toContainText(email);
        child.kill("SIGINT");
        assert.equal(await finished, 0);
        assert.equal(stdout, folder + "\n");
      }
    } catch (err) {
      const visible = await page
        .locator("body")
        .textContent({ timeout: 3000 })
        .catch(() => "");
      t.diagnostic((visible ?? "").slice(0, 3000));
      for (const message of errors) t.diagnostic(message);
      if (err instanceof Error && err.message.includes(link)) throw new Error(err.message.replaceAll(link, origin));
      throw err;
    }
  });
