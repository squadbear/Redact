// End-to-end smoke test of the whole app on the case-kowalski collection, with the real model, workers and storage:
// upload 3 documents -> processing -> consistent entities across documents -> PDF viewer highlights -> manual mark
// -> inflected search + mark more -> export ZIP (pseudonyms, true redaction) -> re-extract the exported files in
// Node and check them against the corpus ground truth.
//
//   node scripts/with-lock.mjs pnpm exec playwright test tests/e2e/smoke.spec.ts
//   PSEUDOANO_E2E_SHOTS=/some/dir ...   # also write the step screenshots there (always attached to the report)
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import type { OutputMode } from "../../src/core/types";
import {
  type AppSnapshot,
  CORPUS,
  checkExportAgainstGt,
  type DocData,
  docData,
  dragSelectPdf,
  expect,
  extractExportedText,
  fullyCovered,
  loadGt,
  loadManifestEntities,
  markSelectionAsPerson,
  noWsIndex,
  occurrences,
  pickUnmarked,
  projectEntities,
  projectOutput,
  replacementsPresent,
  screenshotter,
  snapshot,
  test,
} from "./fixtures/app";

const FILES = [
  "pdf/ck-08-wyrok-z-uzasadnieniem.pdf",
  "docx/ck-01-umowa-transportowa.docx",
  "pdf/ck-07-odpowiedz-na-pozew.pdf",
];
const PDF_NAME = "ck-08-wyrok-z-uzasadnieniem.pdf";
/** Main party of the case (manifest entity P001): appears in all three documents in several grammatical cases. */
const MAIN_PARTY = "P001";
const PROCESS_TIMEOUT = 5 * 60_000;

const gtIdOf = (name: string) => name.replace(/\.(pdf|docx)$/i, "");

test("collection workflow: upload, review, search, export", async ({ page, backend }, testInfo) => {
  const timings: Record<string, number> = {};
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message.slice(0, 300)}`));
  page.on("console", (m) => {
    // transformers.js probes optional model files; that 404 is expected.
    if (m.type() === "error" && !/Failed to load resource.*404/.test(m.text()))
      errors.push(`console: ${m.text().slice(0, 300)}`);
  });
  const shot = screenshotter(page, testInfo);
  const entitiesByGt = loadManifestEntities();
  const mainParty = entitiesByGt.find((e) => e.entityId === MAIN_PARTY)!;

  // ------------------------------------------------------------------------------------------------ open app
  await test.step("open the app: default collection exists, output defaults to Indexed", async () => {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Switch collection" })).toContainText("My first collection");
    const s = await snapshot(page);
    expect(s.projects).toHaveLength(1);
    expect(s.docs).toHaveLength(0);
    await expect(page.getByText("Choose files")).toBeVisible();
    // The privacy statement and the link to the source are on screen from the first load.
    await expect(page.getByText("Processed in your browser", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Open source on GitHub" })).toHaveAttribute(
      "href",
      "https://github.com/squadbear/Redact",
    );
    // A new collection pseudonymizes with consistent indexed tokens ("[PERSON_NAME_1]") by default.
    expect((await projectOutput(page)).output.mode).toBe("indexed");
    // The start screen credits the model's authors.
    await expect(page.getByRole("link", { name: "bards.ai" })).toBeVisible();
    await page.getByRole("button", { name: "Settings" }).click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.getByRole("tab", { name: "Output" }).click();
    const modes = settings.getByRole("radiogroup", { name: "Default output mode" });
    await expect(modes.getByRole("radio")).toHaveText([/^Indexed\s*default/, /^Pseudonym/, /^Label/, /^Redact/]);
    await expect(modes.getByRole("radio", { name: "Indexed" })).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    await shot("01-empty");
  });

  // ------------------------------------------------------------------------------------------------ upload
  let ready: AppSnapshot | undefined;
  await test.step("upload 3 documents and wait until all are processed", async () => {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByText("Choose files").click()]);
    const t0 = Date.now();
    await chooser.setFiles(FILES.map((f) => resolve(CORPUS, f)));
    let tModel = 0;
    await expect
      .poll(
        async () => {
          const s = await snapshot(page);
          if (!tModel && s.model.status === "ready") tModel = Date.now();
          if (s.model.status === "error") throw new Error(`model failed: ${s.model.error}`);
          const failed = s.docs.find((d) => d.status === "error");
          if (failed) throw new Error(`${failed.name}: ${failed.error}`);
          ready = s;
          return s.docs.length === FILES.length && s.docs.every((d) => d.status === "ready");
        },
        { timeout: PROCESS_TIMEOUT, intervals: [250] },
      )
      .toBe(true);
    timings.modelReadyS = (tModel - t0) / 1000;
    timings.allReadyS = (Date.now() - t0) / 1000;
    timings.modelLoadMs = ready!.model.info?.loadMs ?? -1;
    expect(ready!.model.info?.backend).toBe(backend);
    testInfo.annotations.push({
      type: "model",
      description: `${ready!.model.info?.backend} ${ready!.model.info?.variant} batch ${ready!.model.info?.batchSize}`,
    });
    await expect(page.locator("[role=option][data-doc-id]")).toHaveCount(FILES.length);
    for (const d of ready!.docs) expect(d.mentions ?? 0, `${d.name} has mentions`).toBeGreaterThan(10);
    await shot("02-ready");
  });
  const docIdOf = (name: string) => ready!.docs.find((d) => d.name === name)!.id;

  // ------------------------------------------------------------------------------------------------ entities
  await test.step("entities panel: persons, main party is ONE entity across all documents", async () => {
    await page.getByRole("tab", { name: /Entities/ }).click();
    const list = page.getByTestId("entities-list");
    await expect(list.getByText("People", { exact: false }).first()).toBeVisible();
    const ents = await projectEntities(page);
    const persons = ents.filter((e) => e.label === "PERSON_NAME");
    expect(persons.length).toBeGreaterThanOrEqual(5);
    const fullForms = new Set(mainParty.forms.filter((f) => f.includes(" ") && !/[A-ZŁŚŻŹĆŃÓĘĄ]{3,}/.test(f)));
    const main = persons.filter((e) => [e.canonical, ...e.variants].some((v) => fullForms.has(v)));
    expect(
      main.map((e) => e.canonical),
      "one entity for the main party",
    ).toHaveLength(1);
    expect(main[0].docCount).toBe(FILES.length);
    // Every mention of a full-name form of the main party links to that entity, in every document.
    for (const d of ready!.docs) {
      const data = await docData(page, d.id);
      const linked = data.mentions.filter(
        (m) => m.label === "PERSON_NAME" && fullForms.has(m.text.replace(/\s+/g, " ")),
      );
      expect(linked.length, `${d.name} mentions the main party`).toBeGreaterThan(0);
      for (const m of linked) expect(m.entityId, `${d.name}: mention linked to the main party`).toBe(main[0].id);
    }
    await page.getByPlaceholder(/Filter .*entities/).fill(mainParty.canonical);
    const row = list.locator("[data-entity]").filter({ hasText: mainParty.canonical });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(`${FILES.length} docs`);
    // Indexed default: the row shows the entity's token (the realistic pseudonym is used by the export below).
    await expect(row.getByTestId("replacement")).toHaveText(
      `[PERSON_NAME_${ents.find((e) => e.id === main[0].id)!.index}]`,
    );
    await shot("03-entities");
    await page.getByPlaceholder(/Filter .*entities/).fill("");
  });

  // ------------------------------------------------------------------------------------------------ viewer
  const pdfId = docIdOf(PDF_NAME);
  await test.step("open the PDF: page renders with highlights on page 1", async () => {
    await page.locator(`[role=option][data-doc-id="${pdfId}"]`).click();
    const viewer = page.getByTestId("document-viewer");
    await expect(viewer).toHaveAttribute("data-doc", pdfId);
    await expect(page.locator('[data-page="0"] .pii-box').first()).toBeVisible();
    expect(await page.locator('[data-page="0"] .pii-box').count()).toBeGreaterThan(5);
    // The canvas has been drawn (non-zero backing store).
    await expect
      .poll(() => page.locator('[data-page="0"] canvas').evaluate((c: HTMLCanvasElement) => c.width))
      .toBeGreaterThan(0);
    await shot("04-pdf");
  });

  // ------------------------------------------------------------------------------------------------ manual mark
  await test.step("select unmarked text on the PDF and mark it as PERSON_NAME", async () => {
    const before = await docData(page, pdfId);
    const target = pickUnmarked(
      before,
      loadGt(gtIdOf(PDF_NAME))
        .mentions.filter((m) => m.label === "PERSON_NAME" && m.core)
        .map((m) => m.text),
    );
    expect(target, "an unmarked word to select").toBeTruthy();
    await dragSelectPdf(page, pdfId, target!);
    const toolbar = page.getByTestId("selection-toolbar");
    await expect(toolbar).toBeVisible();
    await expect(toolbar).toContainText(target!.text.replace(/\s+/g, " ").slice(0, 12));
    await shot("05-selection");
    await markSelectionAsPerson(page);
    await expect
      .poll(async () => {
        const d = await docData(page, pdfId);
        return d.mentions.some(
          (m) =>
            m.source === "manual" && m.label === "PERSON_NAME" && m.start === target!.start && m.end === target!.end,
        );
      })
      .toBe(true);
    const after = await docData(page, pdfId);
    const manual = after.mentions.find((m) => m.source === "manual" && m.start === target!.start)!;
    expect(
      after.replacements.some((r) => r.mentionId === manual.id),
      "manual mark is applied in the output",
    ).toBe(true);
    await expect(page.locator(`.pii-box[data-mid="${manual.id}"]`).first()).toBeVisible();
    await expect(toolbar).toBeHidden();
    await shot("06-marked");
  });

  // ------------------------------------------------------------------------------------------------ search
  await test.step("search: inflected forms of the main party across documents", async () => {
    await page.getByRole("tab", { name: /Search/ }).click();
    const tab = page.getByTestId("search-tab");
    await tab.getByRole("radio", { name: "Inflected PL" }).click();
    await setScope(page, "All docs");
    await tab.getByRole("searchbox").fill(mainParty.canonical);
    await expect(tab).toContainText(/hits in 3 documents/);
    const hitTexts = await tab.locator("[data-testid=search-results] mark").allTextContents();
    const inflected = hitTexts.filter((t) => t !== mainParty.canonical && mainParty.forms.includes(t));
    expect(inflected.length, "inflected forms are found").toBeGreaterThan(0);
    await shot("07-search");
  });

  await test.step("search for more: find a missed GT mention in all documents and mark every hit", async () => {
    // The GT text (not health / criminal, which stay suggestions by policy) with the most unreplaced occurrences.
    const before = await docDataAll(page, ready!);
    const target = pickMissed(before);
    if (!target) {
      testInfo.annotations.push({ type: "note", description: "no missed GT mention left to mark from search" });
      return;
    }
    const tab = page.getByTestId("search-tab");
    await tab.getByRole("radio", { name: "Text" }).click();
    await tab.getByRole("searchbox").fill(target.text);
    await expect(tab).toContainText(/\d+ hits?/);
    await tab.getByRole("button", { name: "All", exact: true }).click();
    // Label for the new mentions: the GT label, picked in the searchable label picker.
    await tab.getByRole("button", { name: /Person name/ }).click();
    await page.getByPlaceholder("Search labels…").fill(target.label);
    await page.keyboard.press("Enter");
    await tab.getByTestId("mark-selected").click();
    await expect
      .poll(
        async () => {
          const after = await docDataAll(page, ready!);
          return after.every((d) =>
            occurrences(noWsIndex(d.text), target.text).every(([a, b]) => fullyCovered(d.text, a, b, d.replacements)),
          );
        },
        { message: "every occurrence is replaced after marking from search" },
      )
      .toBe(true);
    const after = await docDataAll(page, ready!);
    const marked = after.flatMap((d) => d.mentions).filter((m) => m.source === "search");
    expect(marked.length).toBeGreaterThanOrEqual(target.count);
    expect(marked.every((m) => m.label === target.label)).toBe(true);
    await expect(tab).toContainText(/already marked/);
    await shot("08-search-marked");
  });

  // ------------------------------------------------------------------------------------------------ export
  let zip: Record<string, Uint8Array> = {};
  let analysed: DocData[] = [];
  await test.step("export ZIP: pseudonyms (mode override), true redaction + replacement, JSON key file", async () => {
    // The collection's default is "indexed"; this export overrides it with realistic pseudonyms.
    analysed = await docDataAll(page, ready!, "pseudonym");
    await page.getByRole("button", { name: /^Export$/ }).click();
    const dialog = page.getByRole("dialog", { name: "Export" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("combobox", { name: "Output mode" }).click();
    await page.getByRole("option", { name: "Pseudonym", exact: true }).click();
    await dialog.getByRole("radio", { name: /Redact \+ replacement/ }).click();
    await dialog.getByRole("radio", { name: "JSON" }).click();
    await dialog.locator("#x-txt").click();
    await shot("09-export-config");
    const t0 = Date.now();
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 180_000 }),
      dialog.getByRole("button", { name: /^Export \d/ }).click(),
    ]);
    timings.exportS = (Date.now() - t0) / 1000;
    expect(download.suggestedFilename()).toMatch(/^anonymized-\d{8}-\d{4}\.zip$/);
    const zipPath = testInfo.outputPath("export.zip");
    await download.saveAs(zipPath);
    await expect(dialog).toContainText("Leak self-check passed");
    await shot("10-export-done");
    await dialog.getByRole("button", { name: "Done" }).click();
    zip = unzipSync(new Uint8Array(readFileSync(zipPath)));
  });

  await test.step("exported files: no applied GT mention left, pseudonyms present, key file", async () => {
    const names = Object.keys(zip);
    for (const f of FILES) {
      const base = f.split("/")[1].replace(/\.(pdf|docx)$/, "");
      const ext = f.endsWith(".pdf") ? "pdf" : "docx";
      expect(names, `${base}.anon.${ext} in zip`).toContain(`${base}.anon.${ext}`);
      expect(names).toContain(`${base}.anon.txt`);
    }
    expect(names).toContain("report.json");
    expect(names).toContain("pseudonymization-key.json");

    const report: Record<
      string,
      { applied: number; leaked: number; missed: number; coverage: number; pseudonyms: string }
    > = {};
    // Synthetic corpus data only: the detailed lists go to the (git-ignored) test output folder for debugging.
    const details: Record<string, unknown> = {};
    const exportedTexts: string[] = [];
    for (const d of analysed) {
      const ext = d.doc.format;
      const base = d.doc.name.replace(/\.(pdf|docx)$/i, "");
      const exported = await extractExportedText(`x.${ext}`, zip[`${base}.anon.${ext}`]);
      exportedTexts.push(exported);
      const gt = loadGt(gtIdOf(d.doc.name));
      const check = checkExportAgainstGt(gt, d.text, d.replacements, exported, ext);
      const present = replacementsPresent(d.replacements, exported);
      report[d.doc.name] = {
        applied: check.applied,
        leaked: check.leaked.length,
        missed: check.missed.length,
        coverage: Math.round(check.coverage * 1000) / 1000,
        pseudonyms: `${present.found}+${present.truncated}/${present.distinct}`,
      };
      details[d.doc.name] = { ...check, pseudonyms: present };
      writeFileSync(testInfo.outputPath("gt-check.json"), JSON.stringify(details, null, 1));
      // Count only: the leaked strings are personal data.
      expect(check.leaked.length, `${d.doc.name}: applied GT mentions still in the export`).toBe(0);
      expect(check.applied, `${d.doc.name}: applied GT texts`).toBeGreaterThan(10);
      expect(check.coverage, `${d.doc.name}: GT core coverage`).toBeGreaterThan(0.85);
      // DOCX is rewritten as text, so every pseudonym must be there. PDF draws them into the original glyph boxes
      // (shrunk or truncated when longer, first box only for multi-line mentions), so a sanity threshold suffices.
      if (ext === "docx") expect(present.found, `${d.doc.name}: pseudonyms in the export`).toBe(present.distinct);
      else
        expect(
          (present.found + present.truncated) / Math.max(1, present.distinct),
          `${d.doc.name}: pseudonyms drawn in the export`,
        ).toBeGreaterThanOrEqual(0.9);
      // The manual mark from the viewer is replaced too.
      for (const m of d.mentions.filter((x) => x.source === "manual")) {
        const left = occurrences(noWsIndex(exported), m.text).length;
        const unreplacedInSource = occurrences(noWsIndex(d.text), m.text).filter(
          ([a, b]) => !d.replacements.some((r) => r.start <= a && r.end >= b),
        ).length;
        expect(left, `${d.doc.name}: manually marked text replaced`).toBeLessThanOrEqual(unreplacedInSource);
      }
      // The .txt copy is consistent with the document export.
      const txt = strFromU8(zip[`${base}.anon.txt`]);
      expect(checkExportAgainstGt(gt, d.text, d.replacements, txt, ext).leaked.length, `${d.doc.name}: .txt copy`).toBe(
        0,
      );
    }
    testInfo.annotations.push({ type: "export-check", description: JSON.stringify(report) });

    const key = JSON.parse(strFromU8(zip["pseudonymization-key.json"])) as {
      kind: string;
      data: {
        mode?: string;
        entities: Array<{ canonical: string; variants: string[]; pseudonym: string }>;
        mappings: Array<{ original: string; replacement: string }>;
      };
    };
    expect(key.kind).toBe("pseudoano.key");
    // The key follows the export's mode override (Pseudonym on an Indexed collection): its replacements are the
    // realistic stand-ins written into the documents, not the collection's [LABEL_n] tokens.
    expect(key.data.mode).toBe("pseudonym");
    const mainMappings = key.data.mappings.filter((m) => mainParty.forms.includes(m.original));
    expect(mainMappings.length, "key maps the main party").toBeGreaterThan(0);
    for (const m of mainMappings)
      expect(m.replacement, "a pseudonym, not an indexed token").not.toMatch(/^\[[A-Z_]+_\d+\]$/);
    const exportedNoWs = exportedTexts.map((t) => noWsIndex(t).s);
    expect(
      mainMappings.some((m) => exportedNoWs.some((t) => t.includes(noWsIndex(m.replacement).s))),
      "a key replacement appears in the exported documents",
    ).toBe(true);
    const ents = await projectEntities(page);
    const main = ents.find((e) => e.label === "PERSON_NAME" && e.canonical === mainParty.canonical)!;
    const keyMain = key.data.entities.find((e) => e.canonical === mainParty.canonical);
    expect(keyMain?.pseudonym).toBe(main.pseudonym);
    const inflectedOriginal = mainParty.forms.find((f) =>
      key.data.mappings.some((m) => m.original === f && f !== mainParty.canonical),
    );
    expect(inflectedOriginal, "key maps an inflected form").toBeTruthy();
    const reportJson = JSON.parse(strFromU8(zip["report.json"])) as Record<string, unknown>;
    expect(JSON.stringify(reportJson)).not.toContain(mainParty.canonical);
  });

  // ------------------------------------------------------------------------------------------------ results
  testInfo.annotations.push({ type: "timings", description: JSON.stringify(timings) });
  const info = ready?.model.info;
  const model = info && {
    backend: info.backend,
    variant: info.variant,
    threads: info.threads,
    batchSize: info.batchSize,
    gpu: info.gpu,
    fallbackReason: info.fallbackReason,
  };
  writeFileSync(testInfo.outputPath("timings.json"), JSON.stringify({ backend, model, timings }, null, 2));
  expect(errors, "no page errors").toEqual([]);
});

// ------------------------------------------------------------------------------------------------- helpers

async function docDataAll(page: Page, s: AppSnapshot, mode?: OutputMode): Promise<DocData[]> {
  const out: DocData[] = [];
  for (const d of s.docs) out.push(await docData(page, d.id, mode));
  return out;
}

async function setScope(page: Page, label: string): Promise<void> {
  const tab = page.getByTestId("search-tab");
  const scope = tab.getByRole("combobox", { name: "Scope" });
  if ((await scope.textContent())?.includes(label)) return;
  await scope.click();
  await page.getByRole("option", { name: label }).click();
}

/** The missed GT core text (not health / criminal) with the most unreplaced occurrences across the documents. */
function pickMissed(docs: DocData[]): { text: string; label: string; count: number } | null {
  let best: { text: string; label: string; count: number } | null = null;
  for (const d of docs) {
    const gt = loadGt(gtIdOf(d.doc.name));
    const idx = noWsIndex(d.text);
    const seen = new Set<string>();
    for (const m of gt.mentions) {
      if (!m.core || seen.has(m.text) || m.text.includes("\n") || m.text.length < 6) continue;
      if (
        m.label === "HEALTH_DATA" ||
        m.label === "CRIMINAL_OFFENCE_DATA" ||
        m.part === "image-only" ||
        m.part === "metadata"
      )
        continue;
      seen.add(m.text);
      const open = occurrences(idx, m.text).filter(([a, b]) => !fullyCovered(d.text, a, b, d.replacements)).length;
      const total = docs.reduce((n, x) => n + occurrences(noWsIndex(x.text), m.text).length, 0);
      if (open > 0 && (!best || total > best.count)) best = { text: m.text, label: m.label, count: total };
    }
  }
  return best;
}
