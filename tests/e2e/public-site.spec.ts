import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/app";

async function exportSample(page: Page, filename: string) {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export sample" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(filename);
  return readFile((await download.path())!, "utf8");
}

test("the guide shows chat attachments first and offers file mentions as an alternative", async ({ page }) => {
  await page.goto("/guides/");
  await page.getByRole("link", { name: /Review two documents in ChatGPT, Claude or Gemini/ }).click();
  const step = page.locator("#send-to-agent");
  await expect(step.getByRole("heading")).toHaveText("Attach the two files in a new chat");
  await expect(step).toContainText("Agreement.anon.txt");
  await expect(step).toContainText("Amendment.anon.txt");
  await expect(step).toContainText(".anon.pdf");
  await expect(step).toContainText(".anon.docx");
  await expect(step.getByText(/Who sends the draft to whom/)).toBeVisible();
  const mention = step.getByText("@Agreement.anon.txt", { exact: true });
  await expect(mention).toBeHidden();
  await step.getByText("Already using Codex or Claude Code?").click();
  await expect(mention).toBeVisible();
  await expect(step.getByText("@Amendment.anon.txt", { exact: true })).toBeVisible();
  const restore = page.locator("#restore-the-reply");
  await expect(restore).toContainText("Current collection.");
  await expect(restore).toContainText("pseudonymization-key.csv");
  await restore.getByText("Read the reply as text").click();
  const bullets = restore.locator("details").getByRole("listitem");
  await expect(bullets).toHaveCount(2);
  await expect(bullets.first()).toContainText("12 June to 19 June");
  await expect(bullets.last()).toContainText("[PERSON_NAME_2] must return comments within five working days");
  await page.goto("/guides/review-two-documents-with-a-local-model/#export-files-and-key");
  await expect(page).toHaveURL(/review-documents-with-a-hosted-ai-agent\/#export-files-and-key$/);
  await expect(page.locator(":target")).toContainText("Export only the copies");
  await expect(page.getByRole("article")).toContainText("Restore original details");
});

test("guide screenshots open in place and return focus after all three dismissal methods", async ({ page }) => {
  const route = "/guides/review-documents-with-a-hosted-ai-agent/#export-files-and-key";
  await page.goto(route);
  const thumbnails = page.getByRole("button", { name: /^Enlarge screenshot/ });
  const viewer = page.getByRole("dialog", { name: "Enlarged screenshot" });
  const close = viewer.getByRole("button", { name: "Close screenshot" });

  const exportShot = thumbnails.nth(1);
  await exportShot.focus();
  const scrollPosition = await page.evaluate(() => window.scrollY);
  await exportShot.press("Enter");
  await expect(close).toBeFocused();
  await expect(viewer.getByRole("img")).toHaveAttribute("alt", /Export dialog/);
  await viewer.getByRole("img").click();
  await expect(viewer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(exportShot).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollPosition);

  await page.setViewportSize({ width: 390, height: 844 });
  await thumbnails.first().click();
  await expect(viewer.getByRole("img")).toHaveAttribute("alt", /amendment preview/);
  await close.click();
  await expect(thumbnails.first()).toBeFocused();
  const chatShot = page.locator("#send-to-agent").getByRole("button", { name: /Enlarge screenshot.*ChatGPT/ });
  await chatShot.click();
  const chatImage = viewer.getByRole("img", { name: /ChatGPT/ });
  await expect.poll(() => chatImage.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await close.click();
  await expect(chatShot).toBeFocused();
  await thumbnails.last().click();
  await expect(viewer.getByRole("img")).toHaveAttribute("alt", /Restore agent reply/);
  await viewer.click({ position: { x: 4, y: 4 } });
  await expect(viewer).toBeHidden();
  await expect(thumbnails.last()).toBeFocused();
  expect(new URL(page.url()).pathname + new URL(page.url()).hash).toBe(route);
});

test("a visitor can try the sample, read a guide and open the workspace", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Live demo", exact: true }).click();
  const demo = page.locator("[data-redact-demo]");
  const panel = demo.getByRole("tabpanel", { name: /Agreement|Amendment/ });
  await expect(panel.getByRole("article", { name: "Original of consulting agreement" })).toContainText("Robin Ellis");
  await expect(panel.getByRole("article", { name: "Copy for your agent of consulting agreement" })).toContainText(
    "[PERSON_NAME_1]",
  );
  await expect(panel.getByRole("article")).toHaveCount(2);
  await expect(demo.getByRole("button", { name: /^(Highlights|Preview|Compare)$/ })).toHaveCount(0);
  await demo.getByRole("tab", { name: /Agreement/ }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(demo.getByRole("tab", { name: /Amendment/ })).toBeFocused();
  await expect(panel.getByRole("article", { name: "Copy for your agent of delivery amendment" })).toContainText(
    "19 June",
  );
  const answer = demo.locator("#rd-answer-text");
  await expect(answer).toContainText("[PERSON_NAME_1] must send the draft to [PERSON_NAME_2]");
  await demo.getByRole("button", { name: "Restore names locally" }).click();
  await expect(answer).toContainText("Robin Ellis must send the draft to Mika Hart");

  const style = demo.getByRole("combobox", { name: "Output style" });
  await style.selectOption("pseudonym");
  await expect(answer).toContainText("Alex Ward must send the draft to Sam Morris");
  await demo.getByRole("tab", { name: /^Entities/ }).click();
  const replaceEditor = demo.getByRole("checkbox", { name: "Replace Mika Hart" });
  await replaceEditor.uncheck();
  await expect(answer).toContainText("Alex Ward must send the draft to Mika Hart");
  const sample = await exportSample(page, "Amendment.anon.txt");
  expect(sample).toContain("Alex Ward will send the draft report to Mika Hart");
  expect(sample).toContain("Willow Works");
  expect(sample).not.toContain("Robin Ellis");
  await replaceEditor.check();
  await style.selectOption("boxes");
  await expect(panel.getByRole("img", { name: "Redacted person name" })).toHaveCount(2);
  await expect(answer).toContainText("The consultant must send the draft to the editor");
  await expect(demo.getByRole("button", { name: "Restore names locally" })).toHaveCount(0);

  await page.getByRole("link", { name: "All guides" }).click();
  await page.getByRole("link", { name: /How to redact a PDF in your browser/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("How to redact a PDF in your browser");
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Open app" }).click();
  await expect(page).toHaveURL(/\/app\/$/);
  await expect(page.getByRole("button", { name: "Switch collection" })).toContainText("My first collection");
});

test("reviewing a suggested name changes only that occurrence in the shared document and export", async ({ page }) => {
  await page.goto("/#demo");
  const demo = page.locator("[data-redact-demo]");
  const review = demo.getByRole("tab", { name: /^Review/ });
  const original = demo.getByRole("article", { name: "Original of consulting agreement" });
  const shared = demo.getByRole("article", { name: "Copy for your agent of consulting agreement" });
  const accept = demo.getByRole("button", { name: "Accept", exact: true });
  const undo = demo.getByRole("button", { name: "Undo", exact: true });

  await expect(review).toHaveAttribute("aria-selected", "true");
  await expect(review).toContainText("1");
  await demo.getByRole("tab", { name: "Amendment.docx", exact: true }).click();
  await demo.getByRole("button", { name: "Show R. Ellis in Agreement.pdf" }).click();
  await expect(demo.getByRole("tab", { name: "Agreement.pdf", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(shared).toContainText("[PERSON_NAME_1] (the consultant)");
  await expect(shared).toContainText("return comments to R. Ellis.");
  await demo.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(review).toContainText("0");
  expect(await exportSample(page, "Agreement.anon.txt")).toContain("return comments to R. Ellis.");
  await undo.click();

  await accept.click();
  await expect(original).toContainText("return comments to R. Ellis.");
  await expect(shared).toContainText("return comments to [PERSON_NAME_1].");
  const style = demo.getByRole("combobox", { name: "Output style" });
  await style.selectOption("pseudonym");
  expect(await exportSample(page, "Agreement.anon.txt")).toContain("return comments to Alex Ward.");

  await demo.getByRole("tab", { name: /^Entities/ }).click();
  const robin = demo.getByRole("checkbox", { name: "Replace Robin Ellis" });
  await robin.uncheck();
  await expect(shared).toContainText("return comments to R. Ellis.");
  await robin.check();
  await review.click();
  await style.selectOption("boxes");
  await expect(shared.getByRole("img", { name: "Redacted person name" })).toHaveCount(3);
  await undo.click();
  await expect(review).toContainText("1");
  await expect(shared.getByRole("img", { name: "Redacted person name" })).toHaveCount(2);
  await expect(shared).toContainText("return comments to R. Ellis.");
});

test("phone visitors can review the suggestion and compare it with the original", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/#demo");
  const demo = page.locator("[data-redact-demo]");
  const shared = demo.getByRole("article", { name: "Copy for your agent of consulting agreement" });
  await expect(shared).toBeVisible();
  await expect(demo.getByRole("button", { name: "Preview", exact: true })).toHaveCount(0);
  await expect(demo.getByRole("tab", { name: /^Review/ })).toHaveAttribute("aria-selected", "true");
  await demo.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(shared).toContainText("return comments to [PERSON_NAME_1].");
  await demo.getByRole("button", { name: "Original", exact: true }).click();
  await expect(shared).toBeHidden();
  await expect(demo.getByRole("article", { name: "Original of consulting agreement" })).toContainText("R. Ellis");
  await page.setViewportSize({ width: 390, height: 844 });
  await demo.getByRole("button", { name: "Agent copy", exact: true }).click();
  await expect(shared).toContainText("return comments to [PERSON_NAME_1].");
});
