// Incognito (one-off) sessions, end to end with the real model and workers:
//   PDF:  main app -> "Incognito" -> new tab -> drop ck-08 -> auto-opened -> mark one more word -> "Download redacted"
//         -> bare *.redacted.pdf -> re-extracted with PDFium in Node: no applied GT mention left, black boxes (no
//         replacement text) -> nothing persisted (IndexedDB, detection cache, local/session storage) -> reload = empty.
//         ck-08 has suggested health / criminal-record phrases: the button asks first and "Redact them too" applies them.
//   DOCX: "/?incognito" -> ck-01 -> *.redacted.docx with █ replacements -> + edge-05 (comments, tracked changes) ->
//         "Download all (.zip)" -> comments removed -> "End session" (confirm, Cancel focused) -> the normal app.
//   Scan: edge-02 (page 2 is an image): blacked out by default; switched off, the button asks first; "Download as is"
//         keeps the image and says so; "Black out page 2 and download" removes it (checked with PDFium in Node).
//
//   node scripts/with-lock.mjs pnpm exec playwright test tests/e2e/incognito.spec.ts
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Download, Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import {
  type AppSnapshot,
  CORPUS,
  checkExportAgainstGt,
  docData,
  dragSelectPdf,
  expect,
  extractExportedText,
  loadGt,
  markSelectionAsPerson,
  noWsIndex,
  occurrences,
  type PersistentState,
  pdfPageStats,
  persistentState,
  pickUnmarked,
  projectOutput,
  screenshotter,
  snapshot,
  test,
} from "./fixtures/app";

const PDF = "pdf/ck-08-wyrok-z-uzasadnieniem.pdf";
/** Page 2 is a scanned image (no text layer); pages 1 and 3 have text. */
const SCAN_PDF = "pdf/edge-02-zeskanowana-strona-pl.pdf";
const DOCX = "docx/ck-01-umowa-transportowa.docx";
/** Has comments, tracked insertions / deletions and comment authors (DOCX features corpus document). */
const DOCX_COMMENTS = "docx/edge-05-docx-funkcje-pl.docx";
const PROCESS_TIMEOUT = 5 * 60_000;

const gtIdOf = (name: string) => name.replace(/^.*\//, "").replace(/\.(pdf|docx)$/i, "");
const fileOf = (path: string) => path.replace(/^.*\//, "");

function collectErrors(page: Page, into: string[]): void {
  page.on("pageerror", (e) => into.push(`pageerror: ${e.message.slice(0, 300)}`));
  page.on("console", (m) => {
    // transformers.js probes optional model files; that 404 is expected.
    if (m.type() === "error" && !/Failed to load resource.*404/.test(m.text()))
      into.push(`console: ${m.text().slice(0, 300)}`);
  });
}

/** Waits until every document of the page's (only) project is processed. */
async function waitReady(page: Page, count: number): Promise<AppSnapshot> {
  let last: AppSnapshot | undefined;
  await expect
    .poll(
      async () => {
        const s = await snapshot(page);
        if (s.model.status === "error") throw new Error(`model failed: ${s.model.error}`);
        const failed = s.docs.find((d) => d.status === "error");
        if (failed) throw new Error(`${failed.name}: ${failed.error}`);
        last = s;
        return s.docs.length === count && s.docs.every((d) => d.status === "ready");
      },
      { timeout: PROCESS_TIMEOUT, intervals: [250] },
    )
    .toBe(true);
  return last!;
}

async function save(download: Download, path: string): Promise<Uint8Array> {
  await download.saveAs(path);
  return new Uint8Array(readFileSync(path));
}

/** The in-memory database is what the incognito page's services use. */
async function dbName(page: Page): Promise<string> {
  return page.evaluate(
    async (url) => ((await import(url)) as typeof import("../../src/services/db")).db.name,
    "/src/services/db.ts",
  );
}

function expectNothingPersisted(before: PersistentState, after: PersistentState, docNames: string[]): void {
  expect(after.databases, "no new IndexedDB database").toEqual(before.databases);
  expect(after.databases).not.toContain("pseudoano-incognito");
  expect(after.app, "app database rows unchanged").toEqual(before.app);
  for (const n of docNames) expect(after.app?.documents ?? []).not.toContain(n);
  expect(after.cacheRows, "detection cache rows unchanged").toBe(before.cacheRows);
  expect(after.localStorage, "localStorage unchanged").toEqual(before.localStorage);
  expect(after.persisted).toBe(false);
}

test("incognito: quick-redact a PDF from the main app, nothing persisted", async ({
  page,
  context,
  backend,
}, testInfo) => {
  const errors: string[] = [];
  collectErrors(page, errors);
  let inc!: Page;
  let before!: PersistentState;

  await test.step("main app: a fresh profile with the default collection", async () => {
    await page.goto("/app/");
    await expect(page.getByRole("button", { name: "Switch collection" })).toContainText("My first collection");
    await expect(page.getByText("Choose files")).toBeVisible();
    before = await persistentState(page);
    expect(before.app?.projects).toEqual(["My first collection"]);
    expect(before.app?.documents).toEqual([]);
  });

  await test.step("top bar 'Incognito' opens a new incognito tab", async () => {
    [inc] = await Promise.all([
      context.waitForEvent("page"),
      page.getByRole("button", { name: "Incognito", exact: true }).click(),
    ]);
    collectErrors(inc, errors);
    await inc.waitForLoadState("domcontentloaded");
    expect(new URL(inc.url()).search).toBe("?incognito");
    // Opened with "noopener": its own browsing context group, like a browser incognito window.
    expect(await inc.evaluate(() => window.opener === null)).toBe(true);
    await expect(inc.getByTestId("incognito-pill")).toBeVisible();
    await expect(inc.getByTestId("incognito-pill")).toHaveText("Incognito");
    await expect(inc).toHaveTitle("Incognito · SquadBear Redact");
    await expect(inc.getByRole("heading", { name: "Quick redact" })).toBeVisible();
    await expect(inc.getByRole("button", { name: "Switch collection" })).toHaveCount(0);
    expect(await dbName(inc)).toBe("pseudoano-incognito");
    await expect.poll(async () => (await snapshot(inc)).projects.map((p) => p.name)).toEqual(["Incognito session"]);
    expect((await projectOutput(inc)).output.mode).toBe("redact");
    await expect(inc.getByTestId("quick-download")).toHaveAttribute("data-state", "empty");
    await screenshotter(inc, testInfo, "pdf-")("01-empty");
  });
  const shot = screenshotter(inc, testInfo, "pdf-");

  let docId = "";
  await test.step("drop the PDF: processing starts and the document opens by itself", async () => {
    const [chooser] = await Promise.all([inc.waitForEvent("filechooser"), inc.getByText("Choose files").click()]);
    await chooser.setFiles(resolve(CORPUS, PDF));
    await expect(inc.getByTestId("quick-download")).toHaveAttribute("data-state", /processing|ready/);
    const s = await waitReady(inc, 1);
    docId = s.docs[0].id;
    expect(s.model.info?.backend).toBe(backend);
    await expect(inc.getByTestId("document-viewer")).toHaveAttribute("data-doc", docId);
    await expect(inc.locator('[data-page="0"] .pii-box').first()).toBeVisible();
    // Suggested special-category phrases are not applied: the one-click download asks first.
    const suggested = (await docData(inc, docId)).mentions.filter((m) => m.status === "suggested").length;
    expect(suggested, "ck-08 has suggested health / criminal-record phrases").toBeGreaterThan(0);
    await expect(inc.getByTestId("quick-download")).toHaveAttribute("data-state", "attention");
    await expect(inc.getByTestId("quick-download")).toHaveText("Download redacted");
    await shot("02-ready");
  });

  let target: { start: number; end: number; text: string } | null = null;
  await test.step("review works as in collections: mark one more word", async () => {
    const d = await docData(inc, docId);
    target = pickUnmarked(
      d,
      loadGt(gtIdOf(PDF))
        .mentions.filter((m) => m.label === "PERSON_NAME" && m.core)
        .map((m) => m.text),
    );
    expect(target, "an unmarked word to select").toBeTruthy();
    await dragSelectPdf(inc, docId, target!);
    await expect(inc.getByTestId("selection-toolbar")).toBeVisible();
    await markSelectionAsPerson(inc);
    await expect
      .poll(async () =>
        (await docData(inc, docId)).mentions.some(
          (m) => m.source === "manual" && m.start === target!.start && m.end === target!.end,
        ),
      )
      .toBe(true);
  });

  await test.step("'Download redacted' asks about the suggestions, applies them: the bare PDF, black boxes, no leak", async () => {
    const before = await docData(inc, docId);
    const suggestedIds = before.mentions.filter((m) => m.status === "suggested").map((m) => m.id);
    await inc.getByTestId("quick-download").click();
    const ask = inc.getByRole("dialog", { name: "Before you download" });
    await expect(ask).toBeVisible();
    await expect(ask.locator('[data-issue="suggested"]')).toContainText(`${suggestedIds.length} sensitive phrase`);
    await expect(ask.getByRole("button", { name: "Redact them too and download" })).toBeFocused();
    await shot("03-ask");
    const [download] = await Promise.all([
      inc.waitForEvent("download"),
      ask.getByRole("button", { name: "Redact them too and download" }).click(),
    ]);
    const analysed = await docData(inc, docId);
    expect(analysed.replacements.every((r) => r.mode === "redact" || r.mode === "keep")).toBe(true);
    // Every former suggestion is applied and covered by a replacement.
    const now = new Map(analysed.mentions.map((m) => [m.id, m]));
    for (const id of suggestedIds) {
      const m = now.get(id);
      expect(m?.status, "suggestion applied").toBe("accepted");
      expect(
        analysed.replacements.some((r) => r.start <= m!.start && r.end >= m!.end),
        "suggestion replaced",
      ).toBe(true);
    }
    await expect(inc.getByTestId("quick-download")).toHaveAttribute("data-state", "ready");
    expect(download.suggestedFilename()).toBe("ck-08-wyrok-z-uzasadnieniem.redacted.pdf");
    const bytes = await save(download, testInfo.outputPath("incognito.redacted.pdf"));
    expect(strFromU8(bytes.subarray(0, 5))).toBe("%PDF-");
    await expect(inc.getByText("Leak self-check passed", { exact: false })).toBeVisible();
    await expect(inc.getByRole("alert").filter({ hasText: "Self-check found" })).toHaveCount(0);
    await shot("04-downloaded");

    const exported = await extractExportedText("x.pdf", bytes);
    const check = checkExportAgainstGt(loadGt(gtIdOf(PDF)), analysed.text, analysed.replacements, exported, "pdf");
    testInfo.annotations.push({
      type: "pdf-check",
      description: JSON.stringify({ applied: check.applied, leaked: check.leaked.length, coverage: check.coverage }),
    });
    // Count only: the leaked strings are personal data.
    expect(check.leaked.length, "applied GT mentions still in the export").toBe(0);
    expect(check.applied).toBeGreaterThan(10);
    expect(check.coverage).toBeGreaterThan(0.85);
    // Black boxes: nothing is drawn into them (no █ text, no labels).
    expect(exported).not.toContain("█");
    expect(exported).not.toMatch(/\[[A-Z_]+(_\d+)?\]/);
    // The manually marked word is gone too.
    const left = occurrences(noWsIndex(exported), target!.text).length;
    const unreplaced = occurrences(noWsIndex(analysed.text), target!.text).filter(
      ([a, b]) => !analysed.replacements.some((r) => r.start <= a && r.end >= b),
    ).length;
    expect(left).toBeLessThanOrEqual(unreplaced);
  });

  await test.step("nothing was persisted: IndexedDB, detection cache, local / session storage", async () => {
    const after = await persistentState(page);
    expectNothingPersisted(before, after, [fileOf(PDF)]);
    const fromIncognito = await persistentState(inc);
    expect(fromIncognito.localStorage).toEqual(before.localStorage);
    expect(fromIncognito.sessionStorage).toEqual({});
    // The main app never saw the session's project or document.
    const main = await snapshot(page);
    expect(main.projects.map((p) => p.name)).toEqual(["My first collection"]);
    expect(main.docs).toHaveLength(0);
  });

  await test.step("reloading the incognito tab asks first, then starts an empty session", async () => {
    const dialogs: string[] = [];
    inc.on("dialog", (d) => {
      dialogs.push(d.type());
      void d.accept();
    });
    await inc.reload();
    await expect(inc.getByRole("heading", { name: "Quick redact" })).toBeVisible();
    expect(dialogs).toContain("beforeunload");
    await expect.poll(async () => (await snapshot(inc)).projects.map((p) => p.name)).toEqual(["Incognito session"]);
    expect((await snapshot(inc)).docs).toHaveLength(0);
    expectNothingPersisted(before, await persistentState(page), [fileOf(PDF)]);
  });

  await test.step("'End session' on an empty session closes the script-opened tab", async () => {
    await Promise.all([inc.waitForEvent("close"), inc.getByRole("button", { name: "End session" }).click()]);
    expect(page.isClosed()).toBe(false);
  });

  expect(errors, "no page errors").toEqual([]);
});

test("incognito: quick-redact Word files, comments removed, end session", async ({ page }, testInfo) => {
  const errors: string[] = [];
  collectErrors(page, errors);
  const shot = screenshotter(page, testInfo, "docx-");
  await page.goto("/app/");
  await expect(page.getByRole("button", { name: "Switch collection" })).toContainText("My first collection");
  const before = await persistentState(page);

  await page.goto("/#Incognito"); // bookmarked before the workspace moved to /app/
  await expect(page.getByTestId("incognito-pill")).toBeVisible();
  await expect.poll(async () => (await snapshot(page)).projects.map((p) => p.name)).toEqual(["Incognito session"]);

  let ck01 = "";
  await test.step("one DOCX: 'Download redacted' gives the bare .redacted.docx with █ replacements", async () => {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByText("Choose files").click()]);
    await chooser.setFiles(resolve(CORPUS, DOCX));
    const s = await waitReady(page, 1);
    ck01 = s.docs[0].id;
    await expect(page.getByTestId("document-viewer")).toHaveAttribute("data-doc", ck01);
    await expect(page.getByTestId("quick-download")).toHaveText("Download redacted");
    const analysed = await docData(page, ck01);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("quick-download").click()]);
    expect(download.suggestedFilename()).toBe("ck-01-umowa-transportowa.redacted.docx");
    const bytes = await save(download, testInfo.outputPath("ck-01.redacted.docx"));
    const exported = await extractExportedText("x.docx", bytes);
    const check = checkExportAgainstGt(loadGt(gtIdOf(DOCX)), analysed.text, analysed.replacements, exported, "docx");
    expect(check.leaked.length, "applied GT mentions still in the export").toBe(0);
    expect(check.applied).toBeGreaterThan(10);
    expect(exported).toContain("█");
    expect(exported).not.toMatch(/\[[A-Z_]+(_\d+)?\]/);
    await expect(page.getByText("Leak self-check passed", { exact: false })).toBeVisible();
    await shot("01-downloaded");
  });

  await test.step("a second DOCX with comments: 'Download all (.zip)', comments and revisions gone", async () => {
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "Add documents" }).first().click(),
    ]);
    await chooser.setFiles(resolve(CORPUS, DOCX_COMMENTS));
    const s = await waitReady(page, 2);
    await expect(page.getByTestId("quick-download")).toHaveText("Download all (.zip)");
    const edgeId = s.docs.find((d) => d.id !== ck01)!.id;
    const analysed = await docData(page, edgeId);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("quick-download").click()]);
    expect(download.suggestedFilename()).toMatch(/^redacted-\d{8}-\d{4}\.zip$/);
    const zip = unzipSync(await save(download, testInfo.outputPath("incognito.zip")));
    expect(Object.keys(zip).sort()).toEqual([
      "ck-01-umowa-transportowa.redacted.docx",
      "edge-05-docx-funkcje-pl.redacted.docx",
    ]);
    const docx = zip["edge-05-docx-funkcje-pl.redacted.docx"];
    const parts = unzipSync(docx);
    expect(
      Object.keys(parts).filter((n) => /comments/i.test(n)),
      "comment parts removed",
    ).toEqual([]);
    const body = strFromU8(parts["word/document.xml"]);
    expect(body).not.toMatch(/<w:commentReference\b|<w:commentRangeStart\b|<w:ins\b|<w:del\b/);
    const exported = await extractExportedText("x.docx", docx);
    const check = checkExportAgainstGt(
      loadGt(gtIdOf(DOCX_COMMENTS)),
      analysed.text,
      analysed.replacements,
      exported,
      "docx",
    );
    expect(check.leaked.length, "applied GT mentions still in the export").toBe(0);
    await shot("02-zip");
  });

  await test.step("'End session' asks, then leaves for the normal app; nothing was persisted", async () => {
    await page.getByRole("button", { name: "End session" }).click();
    const confirm = page.getByRole("dialog", { name: "End the incognito session?" });
    await expect(confirm).toContainText("Discard 2 documents and all results? Nothing was saved.");
    await expect(confirm.getByTestId("end-not-downloaded")).toHaveCount(0);
    // The session can't be recovered: Cancel has the focus, so Enter keeps the session.
    await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(confirm).toHaveCount(0);
    expect(new URL(page.url()).hash).toBe("#Incognito");
    await page.getByRole("button", { name: "End session" }).click();
    await shot("03-end-confirm");
    await Promise.all([
      page.waitForURL((u) => u.pathname === "/app/" && u.search === "" && u.hash === ""),
      confirm.getByRole("button", { name: "Discard and end" }).click(),
    ]);
    await expect(page.getByRole("button", { name: "Switch collection" })).toContainText("My first collection");
    const after = await persistentState(page);
    expectNothingPersisted(before, after, [fileOf(DOCX), fileOf(DOCX_COMMENTS)]);
    expect((await snapshot(page)).docs).toHaveLength(0);
  });

  expect(errors, "no page errors").toEqual([]);
});

test("incognito: a scanned page is blacked out by default, and kept only after asking", async ({ page }, testInfo) => {
  const errors: string[] = [];
  collectErrors(page, errors);
  const shot = screenshotter(page, testInfo, "scan-");
  await page.goto("/app/?incognito");
  await expect(page.getByTestId("incognito-pill")).toBeVisible();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByText("Choose files").click()]);
  await chooser.setFiles(resolve(CORPUS, SCAN_PDF));
  const s = await waitReady(page, 1);
  const docId = s.docs[0].id;
  const record = () =>
    page.evaluate(
      async ({ url, id }) => {
        const { db } = (await import(url)) as typeof import("../../src/services/db");
        const d = await db.documents.get(id);
        return { needsOcrPages: d?.needsOcrPages, redactFullPages: d?.redactFullPages };
      },
      { url: "/src/services/db.ts", id: docId },
    );
  const button = page.getByTestId("quick-download");
  const toggle = page.getByRole("switch", { name: "Black out page 2 on export" });
  const ask = page.getByRole("dialog", { name: "Before you download" });
  /** Downloads through `trigger` and returns the exported PDF's per-page stats. */
  const pages = async (trigger: () => Promise<void>) => {
    const [download] = await Promise.all([page.waitForEvent("download"), trigger()]);
    expect(download.suggestedFilename()).toBe("edge-02-zeskanowana-strona-pl.redacted.pdf");
    return pdfPageStats(await save(download, testInfo.outputPath(`scan-${Date.now()}.pdf`)));
  };

  await test.step("black-out is on by default: one click, page 2 is a black page", async () => {
    expect(await record()).toEqual({ needsOcrPages: [1], redactFullPages: [1] });
    await expect(toggle).toBeChecked();
    await expect(button).toHaveAttribute("data-state", "ready");
    await shot("01-ready");
    const out = await pages(() => button.click());
    expect(out).toHaveLength(3);
    expect(out[1]).toMatchObject({ images: 0, textChars: 0 });
    expect(out[1].meanLuminance).toBeLessThan(40);
    expect(out[0].textChars).toBeGreaterThan(0);
    await expect(page.getByText("1 scanned page blacked out", { exact: false }).first()).toBeVisible();
  });

  await test.step("switched off, the button asks; 'Download as is' keeps the image and says so", async () => {
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(button).toHaveAttribute("data-state", "attention");
    await button.click();
    await expect(ask.locator('[data-issue="scanned"]')).toContainText("Page 2 is a scanned image");
    await shot("02-ask");
    const out = await pages(() => ask.getByRole("button", { name: "Download as is" }).click());
    expect(out[1].images).toBe(1);
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: "Not everything in edge-02-zeskanowana-strona-pl.redacted.pdf is redacted." }),
    ).toBeVisible();
    await expect(page.getByText("edge-02-zeskanowana-strona-pl.redacted.pdf — check before sharing")).toBeVisible();
    await shot("03-kept");
  });

  await test.step("'Black out page 2 and download' removes it again", async () => {
    await button.click();
    const out = await pages(() => ask.getByRole("button", { name: "Black out page 2 and download" }).click());
    expect(out[1]).toMatchObject({ images: 0, textChars: 0 });
    expect(await record()).toEqual({ needsOcrPages: [1], redactFullPages: [1] });
    await expect(toggle).toBeChecked();
    await expect(page.getByRole("alert").filter({ hasText: "Not everything" })).toHaveCount(0);
  });

  expect(errors, "no page errors").toEqual([]);
});
