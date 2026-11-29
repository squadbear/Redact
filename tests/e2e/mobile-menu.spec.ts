import { expect, test } from "./fixtures/app";

test.use({ viewport: { width: 320, height: 568 }, hasTouch: true });

test("phone navigation keeps workspace actions reachable in regular and incognito tabs", async ({ page, context }) => {
  await page.goto("/app/");
  await expect(page.getByRole("button", { name: "Switch collection" })).toContainText("My first collection");
  const more = page.getByRole("button", { name: "More actions" });
  await more.tap();
  await page.getByRole("menuitem", { name: "Storage", exact: true }).tap();
  await expect(page.getByRole("tab", { name: "Storage" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();

  await more.tap();
  const [incognito] = await Promise.all([
    context.waitForEvent("page"),
    page.getByRole("menuitem", { name: "New incognito session" }).tap(),
  ]);
  const pill = incognito.getByTestId("incognito-pill");
  const download = incognito.getByTestId("quick-download");
  const actions = incognito.getByRole("button", { name: "More actions" });
  const chooseFiles = incognito.getByText("Choose files");
  await expect(chooseFiles).toBeVisible();
  await actions.tap();
  await expect(incognito.getByRole("menuitem", { name: "More export options" })).toBeDisabled();
  await incognito.keyboard.press("Escape");
  await expect(actions).toBeFocused();

  const [chooser] = await Promise.all([incognito.waitForEvent("filechooser"), chooseFiles.tap()]);
  await chooser.setFiles({ name: "sample.txt", mimeType: "text/plain", buffer: Buffer.from("A sample clause.") });
  await expect(incognito.getByRole("button", { name: "Toggle documents" })).toBeVisible();
  const review = incognito.getByTestId("review-panel-toggle");
  await expect(actions).toBeInViewport({ ratio: 1 });
  const [sessionBox, downloadBox, reviewBox, menuBox] = await Promise.all([
    pill.boundingBox(),
    download.boundingBox(),
    review.boundingBox(),
    actions.boundingBox(),
  ]);
  expect(sessionBox!.x + sessionBox!.width).toBeLessThanOrEqual(downloadBox!.x);
  expect(downloadBox!.x + downloadBox!.width).toBeLessThanOrEqual(reviewBox!.x);
  expect(reviewBox!.x + reviewBox!.width).toBeLessThanOrEqual(menuBox!.x);
  await actions.tap();
  await incognito.getByRole("menuitem", { name: "End session" }).tap();
  await incognito.getByRole("button", { name: "Cancel", exact: true }).tap();
  await expect(actions).toBeFocused();
});
