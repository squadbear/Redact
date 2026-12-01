// Storage breakdown and cleanup on delete, end to end with the real model, workers and storage (added for storage
// breakdown / cleanup):
//   two collections share one PDF (identical page texts → shared detection-cache rows) -> Settings → Storage shows the
//   model files (variant in use), the browser's figure for documents and results, and both collections with their
//   number of documents (no per-collection sizes); the top-bar tooltip shows the same parts; confirms return focus ->
//   delete the first collection from the list -> nothing of it is left in the app database, the detection cache
//   (owned rows, legacy rows for its texts) or localStorage; the other collection's data and cache rows are intact ->
//   "Remove model files" -> Cache Storage empty -> a new document is processed by downloading the model again.
//
// Runs in a persistent profile: Playwright's default (ephemeral) context does not keep the ~300-600 MB model weights in
// Cache Storage, a normal browser profile does.
//
//   node scripts/with-lock.mjs pnpm exec playwright test tests/e2e/storage.spec.ts
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import { CORPUS, expect, screenshotter, test } from "./fixtures/app";

const SHARED_PDF = "pdf/ck-05-wezwanie-do-zaplaty.pdf";
const A_DOCX = "docx/ck-06-pelnomocnictwo.docx";
const B_LATER = "pdf/ck-02-faktura-fv-2023-05-012.pdf";
const PROCESS_TIMEOUT = 5 * 60_000;
const DB_URL = "/src/services/db.ts";
const CACHE_URL = "/src/workers/inference-cache.ts";
const DC_URL = "/src/services/detection-cache.ts";

type Db = typeof import("../../src/services/db");

function collectErrors(page: Page, into: string[]): void {
  page.on("pageerror", (e) => into.push(`pageerror: ${e.message.slice(0, 300)}`));
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource.*404/.test(m.text()))
      into.push(`console: ${m.text().slice(0, 300)}`);
  });
}

/** Waits until the project has `count` documents, all ready. Returns their ids. */
async function waitReady(page: Page, projectId: string, count: number): Promise<string[]> {
  let ids: string[] = [];
  await expect
    .poll(
      async () => {
        const s = await page.evaluate(
          async ({ dbUrl, projectId }) => {
            const { db } = (await import(dbUrl)) as Db;
            const docs = await db.documents.where("projectId").equals(projectId).toArray();
            return docs.map((d) => ({ id: d.id, status: d.status, error: d.error }));
          },
          { dbUrl: DB_URL, projectId },
        );
        const failed = s.find((d) => d.status === "error");
        if (failed) throw new Error(`processing failed: ${failed.error}`);
        ids = s.map((d) => d.id);
        return s.length === count && s.every((d) => d.status === "ready");
      },
      { timeout: PROCESS_TIMEOUT, intervals: [250] },
    )
    .toBe(true);
  return ids;
}

async function upload(page: Page, files: string[]): Promise<void> {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByText("Choose files").click()]);
  await chooser.setFiles(files.map((f) => resolve(CORPUS, f)));
}

/** Rows of a collection in the app database, and the detection-cache rows its documents own. */
function footprint(page: Page, projectId: string, docIds: string[]) {
  return page.evaluate(
    async ({ dbUrl, cacheUrl, projectId, docIds }) => {
      const { db } = (await import(dbUrl)) as Db;
      const { CacheDB } = (await import(cacheUrl)) as typeof import("../../src/workers/inference-cache");
      const cache = new CacheDB();
      const out = {
        project: (await db.projects.get(projectId)) ? 1 : 0,
        documents: await db.documents.where("projectId").equals(projectId).count(),
        files: (await db.files.bulkGet(docIds)).filter(Boolean).length,
        contents: (await db.contents.bulkGet(docIds)).filter(Boolean).length,
        pages: await db.pages.where("docId").anyOf(docIds).count(),
        mentions: await db.mentions.where("projectId").equals(projectId).count(),
        entities: await db.entities.where("projectId").equals(projectId).count(),
        resolvers: (await db.resolvers.get(projectId)) ? 1 : 0,
        ownedCacheRows: await cache.results.where("owners").anyOf(docIds).count(),
      };
      cache.close();
      return out;
    },
    { dbUrl: DB_URL, cacheUrl: CACHE_URL, projectId, docIds },
  );
}

const SIZE = /([\d.]+)\s*(B|KB|MB|GB)/;
const bytesOf = (s: string | null): number => {
  const m = SIZE.exec(s ?? "");
  if (!m) return Number.NaN;
  return Number(m[1]) * { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }[m[2] as "B" | "KB" | "MB" | "GB"];
};

test("storage: breakdown, delete a collection without leftovers, remove and re-download the model files", async ({
  playwright,
  launchOptions,
  baseURL,
  backend,
}, testInfo) => {
  const profile = testInfo.outputPath("profile");
  const context = await playwright.chromium.launchPersistentContext(profile, {
    ...launchOptions,
    baseURL,
    viewport: { width: 1440, height: 900 },
  });
  // Same as the shared fixture: the WASM project selects the CPU backend in the Performance preferences.
  await context.addInitScript((b: string) => {
    try {
      if (!localStorage.getItem("pseudoano.ui.v1")) {
        localStorage.setItem(
          "pseudoano.ui.v1",
          JSON.stringify({
            inference: { backend: b === "wasm" ? "wasm" : "auto", variant: "auto", idleUnloadMinutes: 10 },
          }),
        );
      }
    } catch {
      /* storage unavailable */
    }
  }, backend);
  const page = context.pages()[0] ?? (await context.newPage());
  try {
    await run(page, backend, testInfo);
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

async function run(
  page: Page,
  backend: "webgpu" | "wasm",
  testInfo: Parameters<Parameters<typeof test>[2]>[1],
): Promise<void> {
  const errors: string[] = [];
  collectErrors(page, errors);
  const shot = screenshotter(page, testInfo, "storage-");
  let aId = "",
    bId = "",
    aDocs: string[] = [],
    bDocs: string[] = [];

  await test.step("collection A: a PDF and a DOCX; collection B: the same PDF", async () => {
    await page.goto("/app/");
    await expect(page.getByRole("button", { name: "Switch collection" })).toContainText("My first collection");
    aId = await page.evaluate(
      async (dbUrl) =>
        ((await import(dbUrl)) as Db).db.projects
          .toCollection()
          .first()
          .then((p) => p!.id),
      DB_URL,
    );
    await upload(page, [SHARED_PDF, A_DOCX]);
    aDocs = await waitReady(page, aId, 2);
    bId = await page.evaluate(
      async ({ svcUrl, uiUrl }) => {
        const { services } = (await import(svcUrl)) as typeof import("../../src/services/index");
        const { useUi } = (await import(uiUrl)) as typeof import("../../src/app/state/ui");
        const p = await services.createProject("Second case");
        useUi.getState().setProject(p.id);
        return p.id;
      },
      { svcUrl: "/src/services/index.ts", uiUrl: "/src/app/state/ui.ts" },
    );
    await expect(page.getByRole("button", { name: "Switch collection" })).toContainText("Second case");
    await upload(page, [SHARED_PDF]);
    bDocs = await waitReady(page, bId, 1);
    // B's pages were served from the cache: those rows now list A's PDF and B's copy as owners.
    const shared = await page.evaluate(
      async ({ dbUrl, cacheUrl, aId, b }) => {
        const { db } = (await import(dbUrl)) as Db;
        const { CacheDB } = (await import(cacheUrl)) as typeof import("../../src/workers/inference-cache");
        const aPdf = (await db.documents.where("projectId").equals(aId).toArray()).find((d) => d.format === "pdf")!.id;
        const c = new CacheDB();
        const n = await c.results
          .where("owners")
          .equals(aPdf)
          .filter((r) => !!r.owners?.includes(b))
          .count();
        c.close();
        return n;
      },
      { dbUrl: DB_URL, cacheUrl: CACHE_URL, aId, b: bDocs[0] },
    );
    expect(shared).toBeGreaterThan(0);
  });

  // Legacy rows (written before owners were tracked) for A's DOCX texts, in every variant: deleting A must remove them.
  let aKeys: string[] = [];
  await test.step("simulate legacy cache rows for A's texts", async () => {
    aKeys = await page.evaluate(
      async ({ dbUrl, cacheUrl, dcUrl, docIds }) => {
        const { db } = (await import(dbUrl)) as Db;
        const { CacheDB } = (await import(cacheUrl)) as typeof import("../../src/workers/inference-cache");
        const { documentCacheKeys } = (await import(dcUrl)) as typeof import("../../src/services/detection-cache");
        const c = new CacheDB();
        const keys: string[] = [];
        for (const id of docIds) keys.push(...(await documentCacheKeys((await db.contents.get(id))!)));
        const existing = await c.results.bulkGet(keys);
        await c.results.bulkPut(
          keys
            .filter((_, i) => !existing[i])
            .map((key) => ({ key, spans: new Float64Array(0), createdAt: 1, usedAt: 1, legacy: 1 as const })),
        );
        c.close();
        return keys;
      },
      { dbUrl: DB_URL, cacheUrl: CACHE_URL, dcUrl: DC_URL, docIds: aDocs },
    );
    expect(aKeys.length).toBeGreaterThan(0);
  });

  // The entity service saves the resolver row shortly after a document finishes (debounced).
  await expect.poll(async () => (await footprint(page, bId, bDocs)).resolvers).toBe(1);
  const bBefore = await footprint(page, bId, bDocs);
  expect(bBefore.ownedCacheRows).toBeGreaterThan(0);
  const aBefore = await footprint(page, aId, aDocs);
  expect(aBefore).toMatchObject({ project: 1, documents: 2, files: 2, contents: 2, resolvers: 1 });
  expect(aBefore.ownedCacheRows).toBeGreaterThan(0);

  await test.step("top-bar tooltip lists the known parts", async () => {
    await page.getByRole("button", { name: /^Storage:/ }).hover();
    const tip = page.getByTestId("storage-tooltip-breakdown");
    await expect(tip).toBeVisible();
    await expect(tip).toContainText("Total");
    await expect(tip).toContainText("Model files");
    await expect(tip).toContainText("Documents and results");
    await expect(tip).not.toContainText("Other");
    await page.mouse.move(700, 600);
  });

  const settings = page.getByRole("dialog", { name: "Settings" });
  await test.step("Settings → Storage: model files, documents and results, both collections", async () => {
    await page.getByRole("button", { name: "Settings" }).click();
    await settings.getByRole("tab", { name: "Storage" }).click();
    const model = settings.locator('[data-storage-part="model"]');
    await expect(model).toBeVisible();
    const modelBytes = bytesOf(await model.locator("> div").first().textContent());
    expect(modelBytes).toBeGreaterThan(100 * 1024 ** 2);
    const inUse = model.locator("[data-model-kind]", { hasText: "In use" });
    await expect(inUse).toHaveCount(1);
    await expect(inUse).toHaveAttribute("data-model-kind", backend === "wasm" ? "q8" : /^(fp16|q8)$/);
    await expect(model.locator('[data-model-kind="tokenizer"]')).toBeVisible();
    // Chromium reports IndexedDB usage itself: documents and results is the browser's figure, not an estimate
    const documents = settings.locator('[data-storage-part="documents"]');
    await expect(documents).toContainText("as the browser reports them");
    const used = bytesOf(
      await settings
        .getByText(/ used$/)
        .first()
        .textContent(),
    );
    const documentsBytes = bytesOf(await documents.locator("> div").first().textContent());
    expect(documentsBytes).toBeGreaterThan(70 * 1024); // at least the original files
    expect(documentsBytes).toBeLessThanOrEqual(used);
    // collections: name, number of documents and delete; no sizes
    const rowA = settings.locator(`[data-collection="${aId}"]`);
    const rowB = settings.locator(`[data-collection="${bId}"]`);
    await expect(rowA).toContainText("2 documents");
    await expect(rowB).toContainText("1 document");
    await expect(settings.getByTestId("storage-collections")).not.toContainText(/\d\s*(B|KB|MB|GB)\b/);
    await expect(settings.locator('[data-storage-part="cache"]')).toContainText("entries");
    await expect(settings.locator('[data-storage-part="other"]')).toHaveCount(0);
    // "available" is the free space (quota − usage), and the bar is a share of the quota: far from full here
    const est = await page.evaluate(async () => navigator.storage.estimate());
    const available = bytesOf(await settings.getByText(/ available$/).textContent());
    const free = (est.quota ?? 0) - (est.usage ?? 0);
    expect(Math.abs(available - free) / free).toBeLessThan(0.05);
    const bar = settings.getByTestId("storage-bar");
    await expect(bar).toBeVisible();
    const filled = await bar.evaluate((el) => {
      const w = el.getBoundingClientRect().width;
      return [...el.children].reduce((a, c) => a + c.getBoundingClientRect().width, 0) / w;
    });
    expect(filled).toBeLessThan(0.5);
    await shot("01-with-data");
  });

  await test.step("confirms: Cancel first for destructive ones, focus returns to the button that opened them", async () => {
    const clear = settings.getByRole("button", { name: "Clear detection cache" });
    await clear.click();
    const clearConfirm = page.getByRole("dialog", { name: "Clear the detection cache?" });
    await expect(clearConfirm).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(clearConfirm).toBeHidden();
    await expect(clear).toBeFocused();
    const remove = settings.getByRole("button", { name: "Remove model files" });
    await remove.click();
    const removeConfirm = page.getByRole("dialog", { name: "Remove the model files?" });
    await expect(removeConfirm.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(removeConfirm).toBeHidden();
    await expect(remove).toBeFocused();
    await expect(settings).toBeVisible();
  });

  await test.step("delete collection A from the list", async () => {
    await settings.getByRole("button", { name: "Delete “My first collection”" }).click();
    const confirm = page.getByRole("dialog", { name: "Delete “My first collection”?" });
    await expect(confirm).toContainText("everything derived from them");
    await shot("02-delete-confirm");
    await confirm.getByRole("button", { name: "Delete collection" }).click();
    await expect(confirm).toBeHidden();
    await expect(settings.locator(`[data-collection="${aId}"]`)).toHaveCount(0);
    await expect(settings.locator(`[data-collection="${bId}"]`)).toBeVisible();
    // focus moves to the next row's delete button, not to the page body
    await expect(settings.getByRole("button", { name: "Delete “Second case”", exact: true })).toBeFocused();
  });

  await test.step("nothing of A is left; B is intact", async () => {
    expect(await footprint(page, aId, aDocs)).toEqual({
      project: 0,
      documents: 0,
      files: 0,
      contents: 0,
      pages: 0,
      mentions: 0,
      entities: 0,
      resolvers: 0,
      ownedCacheRows: 0,
    });
    expect(await footprint(page, bId, bDocs)).toEqual(bBefore);
    // A's texts: no legacy row left; a row that still exists is one B's document owns (same page text)
    const left = await page.evaluate(
      async ({ cacheUrl, keys }) => {
        const { CacheDB } = (await import(cacheUrl)) as typeof import("../../src/workers/inference-cache");
        const c = new CacheDB();
        const rows = (await c.results.bulkGet(keys)).filter((r) => !!r);
        c.close();
        return rows.map((r) => ({ legacy: r!.legacy ?? 0, owners: r!.owners ?? [] }));
      },
      { cacheUrl: CACHE_URL, keys: aKeys },
    );
    for (const r of left) {
      expect(r.legacy).toBe(0);
      expect(r.owners).toEqual(bDocs);
    }
    const ls = await page.evaluate(() =>
      JSON.stringify(Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)]))),
    );
    for (const id of [aId, ...aDocs]) expect(ls).not.toContain(id);
    await shot("03-after-delete");
  });

  await test.step("remove the model files: Cache Storage is emptied", async () => {
    const model = settings.locator('[data-storage-part="model"]');
    await model.getByRole("button", { name: "Remove" }).click();
    const confirm = page.getByRole("dialog", { name: "Remove the model files?" });
    await expect(confirm).toContainText("downloads again the next time detection runs");
    await shot("04-remove-model-confirm");
    // by keyboard (Cancel has focus first): the focus ring after the action is a keyboard user's cue
    await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(confirm.getByRole("button", { name: "Remove model files" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(confirm).toBeHidden();
    await expect
      .poll(() => page.evaluate(async () => (await caches.keys()).includes("transformers-cache")))
      .toBe(false);
    await expect(model).toContainText("Downloads the next time detection runs.");
    // its Remove button is gone: focus stays on the model files row, inside Settings, with a visible ring
    await expect(model).toBeFocused();
    expect(
      await model.evaluate((el) => [getComputedStyle(el).outlineStyle, getComputedStyle(el).outlineWidth]),
    ).toEqual(["solid", "2px"]);
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
  });

  await test.step("detection still works: the model downloads again", async () => {
    await expect(page.getByRole("button", { name: "Switch collection" })).toContainText("Second case");
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "Add documents" }).click(),
    ]);
    await chooser.setFiles(resolve(CORPUS, B_LATER));
    const ids = await waitReady(page, bId, 2);
    expect(ids).toHaveLength(2);
    const cached = await page.evaluate(async () => {
      if (!(await caches.has("transformers-cache"))) return 0;
      return (await (await caches.open("transformers-cache")).keys()).length;
    });
    expect(cached).toBeGreaterThan(0);
  });

  await test.step("deleting the open collection from the list closes Settings", async () => {
    await page.evaluate(
      async (svcUrl) =>
        void (await ((await import(svcUrl)) as typeof import("../../src/services/index")).services.createProject(
          "Third case",
        )),
      "/src/services/index.ts",
    );
    await page.getByRole("button", { name: "Settings" }).click();
    await settings.getByRole("tab", { name: "Storage" }).click();
    await settings.getByRole("button", { name: "Delete “Second case”", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "Delete “Second case”?" });
    await expect(confirm).toContainText("Both documents");
    await confirm.getByRole("button", { name: "Delete collection" }).click();
    await expect(settings).toBeHidden();
    await expect(page.getByRole("button", { name: "Switch collection" })).toContainText("Third case");
    // focus goes back to the button that opened Settings, not to the page body
    await expect(page.getByRole("button", { name: "Settings" })).toBeFocused();
  });

  await test.step("deleting the open collection from the Danger zone, by keyboard, leaves focus on Settings", async () => {
    // Settings opened from the focused top-bar button; it reopens on the Storage tab.
    await page.keyboard.press("Enter");
    await expect(settings).toBeVisible();
    const del = settings.getByRole("button", { name: "Delete collection “Third case”" });
    await del.scrollIntoViewIfNeeded();
    await del.focus();
    await page.keyboard.press("Enter");
    const confirm = page.getByRole("dialog", { name: "Delete “Third case”?" });
    await expect(confirm).toContainText("The collection and its restore mappings are deleted");
    await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(settings).toBeHidden();
    await expect(page.getByRole("button", { name: "Settings" })).toBeFocused();
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
  });

  expect(errors).toEqual([]);
}
