// Area redaction end to end, in an incognito session: draw a box over a name and a photo on a PDF page, check it in
// Preview and in the notice row, then "Download redacted" and re-read the file in Node: the name is gone from the text,
// the photo's pixels are gone, the box region renders black, and the text outside the box is still there.
// The PDF is built here; the name in it is invented.
//
//   node scripts/with-lock.mjs pnpm exec playwright test tests/e2e/area.spec.ts
import { readFileSync, writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import type { Rect } from "../../src/core/pdf/geometry";
import { redBlockPng } from "../unit/pdfium-fixtures";
import { type AppSnapshot, expect, screenshotter, snapshot, test } from "./fixtures/app";
import { imagePixelsMatching, pdfPageTexts, renderGray } from "./fixtures/pdf-node";

const NAME = "Jan Testowy";
const PHOTO: Rect = [230, 540, 330, 640];
const PROCESS_TIMEOUT = 5 * 60_000;
// Page-side modules, imported in the page from the Vite dev server (passed as values so TypeScript leaves them alone).
const URLS = {
  db: "/src/services/db.ts",
  overlay: "/src/app/features/viewer/model/overlay.ts",
  geometry: "/src/core/pdf/geometry.ts",
};

async function samplePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText("Umowa najmu lokalu mieszkalnego", { x: 50, y: 760, size: 16, font });
  page.drawText("Przedmiotem umowy jest lokal o powierzchni 48 m2.", { x: 50, y: 720, size: 11, font });
  page.drawText(`Najemca: ${NAME}`, { x: 50, y: 660, size: 11, font });
  page.drawImage(await doc.embedPng(redBlockPng(50, 50, [0, 0, 50, 50])), {
    x: PHOTO[0],
    y: PHOTO[1],
    width: PHOTO[2] - PHOTO[0],
    height: PHOTO[3] - PHOTO[1],
  });
  page.drawText("Ten akapit zostaje w dokumencie.", { x: 50, y: 480, size: 11, font });
  return doc.save();
}

async function waitReady(page: Page): Promise<AppSnapshot> {
  let last: AppSnapshot | undefined;
  await expect
    .poll(
      async () => {
        const s = await snapshot(page);
        if (s.model.status === "error") throw new Error(`model failed: ${s.model.error}`);
        const failed = s.docs.find((d) => d.status === "error");
        if (failed) throw new Error(`${failed.name}: ${failed.error}`);
        last = s;
        return s.docs.length === 1 && s.docs[0].status === "ready";
      },
      { timeout: PROCESS_TIMEOUT, intervals: [250] },
    )
    .toBe(true);
  return last!;
}

/** The user-space box around NAME and the photo, and where it is on screen (client px). */
function target(page: Page, docId: string) {
  return page.evaluate(
    async ({ docId, name, photo, urls }) => {
      const { db } = (await import(urls.db)) as typeof import("../../src/services/db");
      const ov = (await import(urls.overlay)) as typeof import("../../src/app/features/viewer/model/overlay");
      const geo = (await import(urls.geometry)) as typeof import("../../src/core/pdf/geometry");
      const rec = await db.pages.get([docId, 0]);
      const content = await db.contents.get(docId);
      const el = document.querySelector('[data-page="0"]');
      if (!rec || !content || !el) return null;
      const text = content.text.slice(rec.start, rec.end);
      const s = text.indexOf(name);
      const word = geo.quadBounds(geo.spanToQuads({ text, ...rec.geom }, s, s + name.length)[0]);
      const user = geo.padRect(geo.rectUnion(word, photo), 4);
      const r = el.getBoundingClientRect();
      const t = ov.pageTransform(rec.box, rec.rotate, r.width / ov.pageCssSize(rec.box, rec.rotate, 1).width);
      const [x0, y0, x1, y1] = geo.transformRect(t.m, user);
      return { user, x0: r.left + x0, y0: r.top + y0, x1: r.left + x1, y1: r.top + y1 };
    },
    { docId, name: NAME, photo: PHOTO, urls: URLS },
  );
}

const storedAreas = (page: Page, docId: string) =>
  page.evaluate(
    async ({ docId, url }) => {
      const { db } = (await import(url)) as typeof import("../../src/services/db");
      return (await db.documents.get(docId))?.areaRedactions ?? [];
    },
    { docId, url: URLS.db },
  );

test("area box: draw over a name and a photo, download redacted, both are gone", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message.slice(0, 300)}`));
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource.*404/.test(m.text()))
      errors.push(`console: ${m.text().slice(0, 300)}`);
  });
  const shot = screenshotter(page, testInfo, "area-");
  const file = testInfo.outputPath("najem.pdf");
  writeFileSync(file, await samplePdf());

  await page.goto("/?incognito");
  await expect(page.getByTestId("incognito-pill")).toBeVisible();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByText("Choose files").click()]);
  await chooser.setFiles(file);
  const docId = (await waitReady(page)).docs[0].id;
  await expect(page.getByTestId("document-viewer")).toHaveAttribute("data-doc", docId);
  await expect(page.locator('[data-page="0"] .pii-page-canvas')).toBeVisible();

  let box: Rect = [0, 0, 0, 0];
  await test.step("draw a box with the tool; it is stored in PDF user space and listed in the notice row", async () => {
    const tool = page.getByRole("button", { name: "Draw box" });
    await tool.click();
    await expect(tool).toHaveAttribute("aria-pressed", "true");
    const t = await target(page, docId);
    expect(t).toBeTruthy();
    await page.mouse.move(t!.x0, t!.y0);
    await page.mouse.down();
    await page.mouse.move((t!.x0 + t!.x1) / 2, (t!.y0 + t!.y1) / 2, { steps: 5 });
    await page.mouse.move(t!.x1, t!.y1, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await storedAreas(page, docId)).length).toBe(1);
    const [a] = await storedAreas(page, docId);
    box = a.rect;
    // the stored box is the dragged one (screen px -> points round-trip within a fraction of a point)
    for (let i = 0; i < 4; i++) expect(Math.abs(a.rect[i] - t!.user[i])).toBeLessThan(0.5);
    await expect(page.getByTestId("area-notice")).toContainText("1 box blacked out on export");
    await expect(page.getByRole("button", { name: "Box 1 on page 1" })).toBeFocused();
    await shot("01-drawn");
    await page.keyboard.press("Escape");
    await expect(tool).toHaveAttribute("aria-pressed", "false");
  });

  await test.step("Preview shows the box solid black", async () => {
    await page.getByRole("radio", { name: "Preview" }).click();
    await expect(page.locator("[data-area-id]")).toHaveAttribute("data-preview", "");
    await shot("02-preview");
    await page.getByRole("radio", { name: "Highlights" }).click();
  });

  await test.step("'Download redacted': name and photo gone, the region is black, the rest stays", async () => {
    await expect(page.getByTestId("quick-download")).toHaveText("Download redacted");
    await page.getByTestId("quick-download").click();
    const ask = page.getByRole("dialog", { name: "Before you download" });
    const download = await Promise.race([
      page.waitForEvent("download"),
      ask.waitFor().then(async () => {
        const [d] = await Promise.all([page.waitForEvent("download"), ask.getByRole("button").last().click()]);
        return d;
      }),
    ]);
    expect(download.suggestedFilename()).toBe("najem.redacted.pdf");
    const out = testInfo.outputPath("najem.redacted.pdf");
    await download.saveAs(out);
    await expect(page.getByText("Leak self-check passed", { exact: false })).toBeVisible();
    await shot("03-downloaded");

    const bytes = new Uint8Array(readFileSync(out));
    const [text] = await pdfPageTexts(bytes);
    expect(text).not.toContain("Testowy");
    expect(text).toContain("Ten akapit zostaje w dokumencie.");
    expect(text).toContain("Przedmiotem umowy");
    // no picture pixel of the photo is left
    expect(await imagePixelsMatching(bytes, 0, (r, _g, b) => r > 150 && b < 100)).toBe(0);
    // the box region renders black (1 px per point; page y grows downwards in the render)
    const { px, width: w } = await renderGray(bytes, 0);
    let sum = 0,
      n = 0;
    for (let y = Math.ceil(842 - box[3]) + 2; y < Math.floor(842 - box[1]) - 2; y++)
      for (let x = Math.ceil(box[0]) + 2; x < Math.floor(box[2]) - 2; x++) {
        sum += px[y * w + x];
        n++;
      }
    expect(n).toBeGreaterThan(1000);
    expect(sum / n).toBeLessThan(10);
  });

  expect(errors).toEqual([]);
});
