import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures/app";

async function openSample(page: Page, filename: string) {
  await page.getByRole("button", { name: "Export sample" }).click();
  const document = page.getByRole("region", { name: filename, exact: true });
  await expect(document).toBeVisible();
  return document;
}

const installCommand = "npx @squadbear/redact skill";
const slashCommand = "/redact Compare the two documents I select. Which deadline changed?";

async function captureClipboard(page: Page) {
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text: string) => sessionStorage.setItem("copied-command", text) },
    });
  });
}

async function copyExample(page: Page, block: Locator, expected: string) {
  const copy = block.locator("[data-copy-button]");
  await copy.press("Enter");
  await expect(copy).toHaveAttribute("data-copied", /.*/);
  expect(await page.evaluate(() => sessionStorage.getItem("copied-command"))).toBe(expected);
}

test.describe("agent documentation", () => {
  test.use({ javaScriptEnabled: false });

  test("the homepage and documentation index lead to plain Markdown without JavaScript", async ({ page, request }) => {
    await page.goto("/");
    await expect(page.getByRole("contentinfo").getByRole("link", { name: "For agents" })).toHaveAttribute(
      "href",
      "/agent-guide.md",
    );
    await expect(page.locator('head link[rel="describedby"]')).toHaveAttribute("href", "/llms.txt");
    const index = await request.get("/llms.txt");
    expect(index.status()).toBe(200);
    expect(index.headers()["content-type"]).toMatch(/^text\/plain\b/i);
    const contents = await index.text();
    expect(contents).toMatch(/^# SquadBear Redact\b/);
    expect(contents).toContain("(https://redact.squadbear.com/agent-guide.md)");

    const quickstart = await request.get("/agent-guide.md");
    expect(quickstart.status()).toBe(200);
    expect(quickstart.headers()["content-type"]).toMatch(/^text\/markdown\b/i);
    const instructions = await quickstart.text();
    expect(instructions).toMatch(/^# .+/);
    expect(instructions).toMatch(/^npx @squadbear\/redact files$/m);
    expect(instructions).toContain("Approve and save files");

    for (const path of ["/guides/redact-documents-from-your-terminal/", "/poradniki/jak-zanonimizowac-pdf/"]) {
      const markdown = `${path}index.md`;
      expect(contents).toContain(`(https://redact.squadbear.com${markdown})`);
      await page.goto(path);
      await expect(page.locator("[data-copy-button]:visible")).toHaveCount(0);
      if (path.startsWith("/guides/")) await expect(page.getByText(installCommand, { exact: true })).toBeVisible();
      await expect(page.locator('head link[rel="alternate"][type="text/markdown"]')).toHaveAttribute("href", markdown);
      await expect(page.getByRole("link", { name: /View as Markdown|Wersja Markdown/ })).toHaveAttribute(
        "href",
        markdown,
      );
      const response = await request.get(markdown);
      expect(response.status()).toBe(200);
      expect(response.headers()["content-type"]).toMatch(/^text\/markdown\b/i);
      const title = await page.getByRole("heading", { level: 1 }).textContent();
      expect((await response.text()).split("\n")[0]).toBe(`# ${title}`);
      const head = await request.head(markdown);
      expect(head.status()).toBe(200);
      expect(head.headers().link).toContain(`<https://redact.squadbear.com${path}>; rel="canonical"`);
    }
  });
});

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
  const skillLink = step.getByRole("link", { name: /start a review in Claude Code/ });
  await expect(skillLink).toHaveAttribute("href", "/guides/redact-documents-from-your-terminal/#claude-code");
  const restore = page.locator("#restore-the-reply");
  await expect(restore).toContainText("Current collection.");
  await expect(restore).toContainText("restoration-key.csv");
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
  await expect(page.locator("#send-to-agent img")).toHaveCount(0);
  const chatShot = page
    .locator("#restore-the-reply")
    .getByRole("button", { name: /Enlarge screenshot.*ChatGPT’s reply/ });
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
  await expect(page.getByRole("link", { name: "Open in browser", exact: true })).toHaveAttribute("href", "/app/");
  await page.getByRole("link", { name: "Try the demo", exact: true }).click();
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
  await expect(answer).toContainText("[PERSON_NAME_1] must send the draft to [PERSON_NAME_3]");
  await demo.getByRole("button", { name: "Restore names locally" }).click();
  await expect(answer).toContainText("Robin Ellis must send the draft to Mika Hart");

  const style = demo.getByRole("combobox", { name: "Output style" });
  await expect(style.locator("option")).toHaveText(["Indexed placeholders", "Black boxes"]);
  await demo.getByRole("button", { name: "Show agent reply" }).click();
  await demo.getByRole("tab", { name: /^Entities/ }).click();
  const replaceEditor = demo.getByRole("checkbox", { name: "Replace Mika Hart" });
  await replaceEditor.uncheck();
  await expect(answer).toContainText("[PERSON_NAME_1] must send the draft to Mika Hart");
  const downloads: string[] = [];
  page.on("download", (file) => downloads.push(file.suggestedFilename()));
  const sample = await openSample(page, "Amendment.anon.txt");
  await expect(sample).toContainText("[PERSON_NAME_1] will send the draft report to Mika Hart");
  await expect(sample).toContainText("[ORGANIZATION_NAME_1]");
  await expect(sample).not.toContainText("Robin Ellis");
  await replaceEditor.check();
  await expect(sample).toContainText("[PERSON_NAME_1] will send the draft report to [PERSON_NAME_3]");
  await demo.getByRole("button", { name: "Back to review" }).click();
  await expect(demo.getByRole("button", { name: "Export sample" })).toBeFocused();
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
  await expect(page.getByRole("link", { name: "Use Redact with npx" })).toHaveAttribute(
    "href",
    "/guides/redact-documents-from-your-terminal/",
  );
  expect(downloads).toEqual([]);
});

test("a visitor can approve the two terminal files, review them with an agent and restore the reply", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/#demo");
  const demo = page.locator("#demo");
  const browser = demo.getByRole("tab", { name: /^Browser\b/i });
  const terminalTab = demo.getByRole("tab", { name: /^Terminal\b/i });
  const terminal = demo.getByRole("tabpanel", { name: /^Terminal\b/i });
  const approve = terminal.getByRole("button", { name: "Approve and save files" });
  const review = terminal.getByRole("button", { name: "Review with agent" });
  const restore = terminal.getByRole("button", { name: "Restore names locally" });
  const add = terminal.getByRole("button", { name: "Add sample documents" });
  const command = "npx @squadbear/redact files";

  await expect(browser).toHaveAttribute("aria-selected", "true");
  await browser.press("ArrowRight");
  await expect(terminalTab).toBeFocused();
  await expect(terminalTab).toHaveAttribute("aria-selected", "true");
  await expect(terminal.getByRole("button", { name: "Run example" })).toHaveCount(0);
  await expect(add).toBeVisible();
  await expect(terminal.getByText(command, { exact: true })).toBeVisible();
  await captureClipboard(page);
  await copyExample(page, terminal.locator("[data-copy-block]").filter({ hasText: command }), command);

  await add.press("Enter");
  const amendment = terminal.getByRole("tab", { name: "Amendment.docx" });
  await amendment.click();
  await expect(terminal.getByRole("article", { name: "Copy for your agent of delivery amendment" })).toContainText(
    "19 June",
  );
  await terminal.getByRole("tab", { name: "Agreement.pdf" }).click();
  const copy = terminal.getByRole("article", { name: "Copy for your agent of consulting agreement" });
  await expect(copy).toContainText("return comments to [PERSON_NAME_2].");
  await terminal.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(copy).toContainText(/return comments to \[[^\]]*PERSON_NAME_1\]/);
  await expect(review).toBeHidden();
  await expect(restore).toBeHidden();
  await expect(terminal.getByRole("heading", { name: /agent reply/i })).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await approve.press("Enter");
  await expect(terminal.getByText(/^\.redact\/r_[A-F0-9]{20}\/$/)).toBeVisible();
  const agreementFile = terminal.locator("details").filter({ has: page.getByText("Source-01.pdf", { exact: true }) });
  const amendmentFile = terminal.locator("details").filter({ has: page.getByText("Source-02.docx", { exact: true }) });
  await agreementFile.locator("summary").click();
  await amendmentFile.locator("summary").click();
  const agreementText = (await agreementFile.locator("p").textContent()) ?? "";
  const people = [...new Set(agreementText.match(/\[[^\]]*PERSON_NAME_\d+\]/g))];
  expect(people).toEqual(["[PERSON_NAME_1]", "[PERSON_NAME_3]"]);
  expect(agreementText).not.toMatch(/Robin Ellis|Mika Hart|R\. Ellis/);
  for (const person of people) await expect(amendmentFile.locator("p")).toContainText(person);
  await expect(amendmentFile.locator("p")).not.toContainText(/Robin Ellis|Mika Hart/);
  await expect(terminal.getByText("Reviewed.md", { exact: true })).toBeVisible();
  await expect(copy).toBeHidden();
  await expect(restore).toBeHidden();
  await review.press("Enter");
  await expect(restore).toBeVisible();
  const answerId = await restore.getAttribute("aria-controls");
  expect(answerId).toBeTruthy();
  const answer = terminal.locator(`[id="${answerId}"]`);
  for (const person of people) await expect(answer).toContainText(person);
  await expect(answer).toContainText("19 June");
  await expect(answer).not.toContainText(/Robin Ellis|Mika Hart/);
  await restore.click();
  await expect(answer).toContainText("Robin Ellis");
  await expect(answer).toContainText("Mika Hart");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await terminal.getByRole("button", { name: "Edit review" }).click();
  await expect(copy).toBeVisible();
  await expect(review).toBeHidden();
  await expect(answer).toBeHidden();
  await expect(approve).toBeVisible();
  await browser.click();
  await expect(demo.getByRole("button", { name: "Export sample" })).toBeVisible();
  await expect(demo.getByRole("heading", { name: "Sample agent reply" })).toBeVisible();
});

test("the /redact skill waits for approval and returns a reply to restore locally", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/#demo");
  const demo = page.locator("#demo");
  const browser = demo.getByRole("tab", { name: "Browser", exact: true });
  const terminalTab = demo.getByRole("tab", { name: /^Terminal/ });
  const skillTab = demo.getByRole("tab", { name: /^Skill.*slash command/i });
  const skill = demo.getByRole("tabpanel", { name: /^Skill/ });
  const approve = skill.getByRole("button", { name: "Approve and save files" });
  const reply = skill.getByRole("heading", { name: "Sample agent reply · reply.md" });
  const answer = skill.locator("#rd-answer-text");

  await expect(browser).toHaveAttribute("aria-selected", "true");
  await browser.press("ArrowRight");
  await terminalTab.press("ArrowRight");
  await expect(skillTab).toBeFocused();
  await expect(skill).toContainText("Claude Code");
  const install = skill.getByText(installCommand, { exact: true });
  await expect(install).toBeVisible();
  await captureClipboard(page);
  await copyExample(page, skill.locator("[data-copy-block]").first(), installCommand);
  await copyExample(page, skill.locator("[data-copy-block]").filter({ hasText: slashCommand }), slashCommand);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await skill.getByRole("button", { name: "Try /redact" }).press("Enter");
  await expect(install).toBeVisible();
  await expect(skill.getByRole("tab", { name: "Agreement.pdf" })).toBeVisible();
  await expect(reply).toBeHidden();
  await approve.click();
  await expect(reply).toBeVisible();
  await expect(install).toBeVisible();
  await expect(answer).toContainText("[PERSON_NAME_1] must send the draft to [PERSON_NAME_3]");
  await skill.getByRole("button", { name: "Restore names locally" }).click();
  await expect(answer).toContainText("Robin Ellis must send the draft to Mika Hart");
  await skill.getByRole("button", { name: "Edit review" }).click();
  await expect(answer).toBeHidden();
  await approve.click();
  await expect(reply).toBeVisible();
  await expect(answer).not.toContainText("Robin Ellis");

  await terminalTab.click();
  const terminal = demo.getByRole("tabpanel", { name: /^Terminal/ });
  await terminal.getByRole("button", { name: "Add sample documents" }).click();
  await terminal.getByRole("button", { name: "Accept", exact: true }).click();
  await skillTab.click();
  await expect(approve).toBeVisible();
  await expect(answer).toBeHidden();
});

test("changing a replacement in Browser requires approval again before an agent can review the copies", async ({
  page,
}) => {
  await page.goto("/#demo");
  const demo = page.locator("#demo");
  const browser = demo.getByRole("tab", { name: "Browser", exact: true });
  const terminalTab = demo.getByRole("tab", { name: /^Terminal\b/i });
  const terminal = demo.getByRole("tabpanel", { name: /^Terminal\b/i });
  const approve = terminal.getByRole("button", { name: "Approve and save files" });
  const review = terminal.getByRole("button", { name: "Review with agent" });
  const skillTab = demo.getByRole("tab", { name: /^Skill/ });
  const skill = demo.getByRole("tabpanel", { name: /^Skill/ });
  await skillTab.click();
  await skill.getByRole("button", { name: "Try /redact" }).click();
  await skill.getByRole("button", { name: "Approve and save files" }).click();
  await terminalTab.click();
  await terminal.getByRole("button", { name: "Add sample documents" }).click();
  await approve.click();
  await browser.click();
  await terminalTab.click();
  await expect(review).toBeVisible();
  await browser.click();
  await demo.getByRole("tab", { name: "Entities", exact: true }).click();
  await demo.getByRole("checkbox", { name: "Replace Mika Hart" }).uncheck();
  await skillTab.click();
  await expect(skill.getByRole("button", { name: "Approve and save files" })).toBeVisible();
  await expect(skill.getByRole("button", { name: "Restore names locally" })).toBeHidden();
  await terminalTab.click();
  await expect(review).toBeHidden();
  await expect(approve).toBeVisible();
  await expect(terminal.getByRole("article", { name: "Copy for your agent of consulting agreement" })).toContainText(
    "Mika Hart",
  );
  await approve.click();
  const approved = terminal.locator("details").filter({ has: page.getByText("Source-01.pdf", { exact: true }) });
  await approved.locator("summary").click();
  await expect(approved.locator("p")).toContainText("Mika Hart");
  await expect(approved.locator("p")).toContainText("return comments to [PERSON_NAME_2].");
  await expect(approved.locator("p")).not.toContainText(/Robin Ellis|R\. Ellis|PERSON_NAME_3\]/);
  await review.click();
  const restore = terminal.getByRole("button", { name: "Restore names locally" });
  const answerId = await restore.getAttribute("aria-controls");
  expect(answerId).toBeTruthy();
  const answer = terminal.locator(`[id="${answerId}"]`);
  await expect(answer).toContainText(/PERSON_NAME_1\]/);
  await expect(answer).toContainText("Mika Hart");
  await expect(answer).not.toContainText("Robin Ellis");
  await restore.click();
  await expect(answer).toContainText("Robin Ellis");
  await terminal.getByRole("button", { name: "Edit review" }).click();
  await approve.click();
  await review.click();
  await expect(answer).not.toContainText("Robin Ellis");
  await expect(restore).toBeVisible();
});

test("the terminal guide offers a working Claude Code deep link on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("link", { name: "Read the terminal guide" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Redact documents from your terminal");
  const article = page.getByRole("article");
  await expect(article.getByText("npx @squadbear/redact files", { exact: true })).toBeVisible();
  await expect(article).not.toContainText(/\bzip\b/i);
  await article.getByRole("button", { name: /^Enlarge screenshot/ }).click();
  const enlarged = page.getByRole("dialog", { name: "Enlarged screenshot" });
  await expect
    .poll(() => enlarged.getByRole("img").evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  await enlarged.getByRole("button", { name: "Close screenshot" }).click();
  await page
    .getByRole("navigation", { name: "Article contents" })
    .getByRole("link", { name: /Claude Code/ })
    .click();
  await expect(page).toHaveURL(/\/guides\/redact-documents-from-your-terminal\/#claude-code$/);
  await captureClipboard(page);
  for (const command of [installCommand, slashCommand]) {
    const example = page.locator(":target [data-copy-block]").filter({ hasText: command });
    await copyExample(page, example, command);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("the inline export follows the selected document and review choices", async ({ page }) => {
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
  await expect(shared).toContainText("return comments to [PERSON_NAME_2].");
  await demo.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(review).toContainText("0");
  const sample = await openSample(page, "Agreement.anon.txt");
  const back = demo.getByRole("button", { name: "Back to review" });
  await expect(back).toHaveAttribute("aria-expanded", "true");
  await expect(back).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(sample).toContainText("return comments to [PERSON_NAME_2].");
  await demo.getByRole("tab", { name: /^Entities/ }).click();
  const robin = demo.getByRole("checkbox", { name: "Replace Robin Ellis" });
  await robin.uncheck();
  await expect(sample).toContainText("Robin Ellis (the consultant)");
  await expect(sample).toContainText("return comments to [PERSON_NAME_2].");
  await review.click();
  await undo.click();
  await expect(sample).toContainText("return comments to [PERSON_NAME_2].");
  await accept.click();
  await expect(sample).toContainText("return comments to R. Ellis.");
  await demo.getByRole("tab", { name: /^Entities/ }).click();
  await robin.check();
  await expect(sample).toContainText("return comments to [PERSON_NAME_1].");

  await demo.getByRole("tab", { name: "Amendment.docx" }).click();
  await expect(sample).toBeHidden();
  await expect(demo.getByRole("region", { name: "Amendment.anon.txt" })).toContainText("19 June");
  await demo.getByRole("tab", { name: "Agreement.pdf" }).click();
  await expect(sample).toContainText("12 June");

  await review.click();
  await demo.getByRole("combobox", { name: "Output style" }).selectOption("boxes");
  await expect(sample).toContainText("████");
  await expect(sample).not.toContainText(/PERSON_NAME|Robin Ellis|R\. Ellis/);

  await back.click();
  await expect(sample).toBeHidden();
  await expect(demo.getByRole("button", { name: "Export sample" })).toHaveAttribute("aria-expanded", "false");
  await expect(original).toContainText("return comments to R. Ellis.");
  await expect(shared.getByRole("img", { name: "Redacted person name" })).toHaveCount(3);
  await undo.click();
  await expect(review).toContainText("1");
  await expect(shared.getByRole("img", { name: "Redacted person name" })).toHaveCount(3);
  await expect(shared).not.toContainText("R. Ellis");
  await demo.getByRole("combobox", { name: "Output style" }).selectOption("indexed");
  await expect(shared).toContainText("return comments to [PERSON_NAME_2].");
});

test("phone visitors can review the suggestion and compare it with the original", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/#demo");
  const demo = page.locator("[data-redact-demo]");
  const shared = demo.getByRole("article", { name: "Copy for your agent of consulting agreement" });
  await expect(shared).toBeVisible();
  await expect(demo.getByRole("button", { name: "Preview", exact: true })).toHaveCount(0);
  await expect(demo.getByRole("tab", { name: /^Review/ })).toHaveAttribute("aria-selected", "true");
  await expect(shared).toContainText("return comments to [PERSON_NAME_2].");
  await demo.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(shared).toContainText("return comments to [PERSON_NAME_1].");
  await demo.getByRole("button", { name: "Original", exact: true }).click();
  await expect(shared).toBeHidden();
  await expect(demo.getByRole("article", { name: "Original of consulting agreement" })).toContainText("R. Ellis");
  const sample = await openSample(page, "Agreement.anon.txt");
  await expect(sample).toContainText("return comments to [PERSON_NAME_1].");
  await demo.getByRole("tab", { name: /^Terminal/ }).click();
  await demo.getByRole("tab", { name: "Browser", exact: true }).click();
  await expect(sample).toBeHidden();
  await expect(demo.getByRole("button", { name: "Export sample" })).toHaveAttribute("aria-expanded", "false");
  await page.setViewportSize({ width: 390, height: 844 });
  await demo.getByRole("button", { name: "Agent copy", exact: true }).click();
  await expect(shared).toContainText("return comments to [PERSON_NAME_1].");
});
