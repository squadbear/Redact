// Fixtures and helpers for the app end-to-end specs.
//
// Page side: the specs read the app's state through the same /src modules the app uses (Vite dev server only), so
// assertions see exactly what the UI sees without a test-only bridge in the app.
// Node side: exported files are re-extracted with the app's own ingest code (the PDFium engine for PDF, see
// pdf-node.ts; the OOXML extractor for DOCX) and checked against the corpus ground truth. Nothing here prints document
// text.
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test as base, expect, type Page, type TestInfo } from "@playwright/test";
import type { PseudoSettings } from "../../../src/core/pseudo/policy";
import type { OutputMode, PiiLabel } from "../../../src/core/types";
import type {
  DocReplacement,
  DocumentRecord,
  EntityRecord,
  InferenceInfo,
  MentionRecord,
  ModelState,
  PageRecord,
} from "../../../src/services/contracts";
import { pdfiumNode } from "./pdf-node";

export interface AppOptions {
  /** Inference backend the project expects; "wasm" also sets the user's Performance preference to WASM. */
  backend: "webgpu" | "wasm";
}

export const test = base.extend<AppOptions>({
  backend: ["webgpu", { option: true }],
  page: async ({ page, backend }, use) => {
    // Performance prefs live in localStorage (src/app/state/ui.ts). Headless Chromium on macOS exposes WebGPU even
    // without flags, so the WASM project selects the backend explicitly, like a user would in Settings.
    await page.addInitScript((b) => {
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
    await use(page);
  },
});
export { expect };

export const ROOT = resolve(import.meta.dirname, "../../..");
export const CORPUS = resolve(ROOT, "tests/corpus/out");

// ------------------------------------------------------------------------------------------------- page-side reads

const DB_URL = "/src/services/db.ts";
const INFERENCE_URL = "/src/services/inference.ts";
const SERVICES_URL = "/src/services/index.ts";
const ENTITIES_URL = "/src/services/entities.ts";
const OVERLAY_URL = "/src/app/features/viewer/model/overlay.ts";

export interface AppSnapshot {
  projects: Array<{ id: string; name: string }>;
  docs: Array<
    Pick<DocumentRecord, "id" | "name" | "format" | "status" | "error" | "pageCount"> & { mentions?: number }
  >;
  model: { status: ModelState["status"]; info?: InferenceInfo; error?: string };
}

export function snapshot(page: Page): Promise<AppSnapshot> {
  return page.evaluate(
    async ({ dbUrl, infUrl }) => {
      const { db } = (await import(dbUrl)) as typeof import("../../../src/services/db");
      const { getModelState } = (await import(infUrl)) as typeof import("../../../src/services/inference");
      const [projects, docs] = await Promise.all([db.projects.toArray(), db.documents.toArray()]);
      const m = getModelState();
      return {
        projects: projects.map((p) => ({ id: p.id, name: p.name })),
        docs: docs.map((d) => ({
          id: d.id,
          name: d.name,
          format: d.format,
          status: d.status,
          error: d.error,
          pageCount: d.pageCount,
          mentions: d.stats?.mentions,
        })),
        model: { status: m.status, info: m.info, error: m.error },
      };
    },
    { dbUrl: DB_URL, infUrl: INFERENCE_URL },
  );
}

export interface DocData {
  doc: Pick<DocumentRecord, "id" | "name" | "format" | "pageCount">;
  text: string;
  mentions: Array<Pick<MentionRecord, "id" | "start" | "end" | "text" | "label" | "status" | "source" | "entityId">>;
  replacements: DocReplacement[];
}

/**
 * Text, mentions and replacements of a document. `mode` computes the replacements under that output mode (as an
 * export with a mode override does) instead of the project's own.
 */
export function docData(page: Page, docId: string, mode?: OutputMode): Promise<DocData> {
  return page.evaluate(
    async ({ dbUrl, svcUrl, entUrl, docId, mode }) => {
      const { db } = (await import(dbUrl)) as typeof import("../../../src/services/db");
      const { services } = (await import(svcUrl)) as typeof import("../../../src/services/index");
      const doc = await db.documents.get(docId);
      const content = await db.contents.get(docId);
      if (!doc || !content) throw new Error(`document ${docId} not found`);
      const mentions = await db.mentions.where("docId").equals(docId).toArray();
      const replacements = mode
        ? await ((await import(entUrl)) as typeof import("../../../src/services/entities")).computeReplacements(
            docId,
            mode,
          )
        : await services.previewReplacements(docId);
      return {
        doc: { id: doc.id, name: doc.name, format: doc.format, pageCount: doc.pageCount },
        text: content.text,
        mentions: mentions.map((m) => ({
          id: m.id,
          start: m.start,
          end: m.end,
          text: m.text,
          label: m.label,
          status: m.status,
          source: m.source,
          entityId: m.entityId,
        })),
        replacements,
      };
    },
    { dbUrl: DB_URL, svcUrl: SERVICES_URL, entUrl: ENTITIES_URL, docId, mode },
  );
}

/** Output settings of a project (or of the only / first project). */
export function projectOutput(
  page: Page,
  projectId?: string,
): Promise<{ id: string; name: string; output: PseudoSettings }> {
  return page.evaluate(
    async ({ dbUrl, projectId }) => {
      const { db } = (await import(dbUrl)) as typeof import("../../../src/services/db");
      const p = projectId ? await db.projects.get(projectId) : await db.projects.toCollection().first();
      if (!p) throw new Error("no project");
      return { id: p.id, name: p.name, output: p.settings.output };
    },
    { dbUrl: DB_URL, projectId },
  );
}

export function projectEntities(
  page: Page,
): Promise<
  Array<
    Pick<EntityRecord, "id" | "index" | "label" | "canonical" | "variants" | "pseudonym" | "mentionCount" | "docCount">
  >
> {
  return page.evaluate(
    async ({ dbUrl }) => {
      const { db } = (await import(dbUrl)) as typeof import("../../../src/services/db");
      const all = await db.entities.toArray();
      return all.map((e) => ({
        id: e.id,
        index: e.index,
        label: e.label,
        canonical: e.canonical,
        variants: e.variants,
        pseudonym: e.pseudonym,
        mentionCount: e.mentionCount,
        docCount: e.docCount,
      }));
    },
    { dbUrl: DB_URL },
  );
}

/** Viewport (client) coordinates of the centres of the first and last character of [start, end) on a PDF page. */
export function pdfRangePoints(
  page: Page,
  docId: string,
  pageIndex: number,
  start: number,
  end: number,
): Promise<{ x1: number; y1: number; x2: number; y2: number } | null> {
  return page.evaluate(
    async ({ dbUrl, ovUrl, docId, pageIndex, start, end }) => {
      const { db } = (await import(dbUrl)) as typeof import("../../../src/services/db");
      const ov = (await import(ovUrl)) as typeof import("../../../src/app/features/viewer/model/overlay");
      const rec = (await db.pages.get([docId, pageIndex])) as PageRecord | undefined;
      const content = await db.contents.get(docId);
      const el = document.querySelector(`[data-page="${pageIndex}"]`);
      if (!rec || !content || !el) return null;
      const r = el.getBoundingClientRect();
      const size = ov.pageCssSize(rec.box, rec.rotate, 1);
      const scale = r.width / size.width;
      const t = ov.pageTransform(rec.box, rec.rotate, scale);
      const geom = {
        text: content.text.slice(rec.start, rec.end),
        charLine: rec.geom.charLine,
        charU: rec.geom.charU,
        lines: rec.geom.lines,
      };
      const centre = (i: number) => {
        const b = ov.spanBoxes(geom, i - rec.start, i - rec.start + 1, t.m, { padU: 0, padVRel: 0 })[0];
        return b ? { x: r.left + b.x + b.w / 2, y: r.top + b.y + b.h / 2 } : null;
      };
      const a = centre(start),
        z = centre(end - 1);
      return a && z ? { x1: a.x, y1: a.y, x2: z.x, y2: z.y } : null;
    },
    { dbUrl: DB_URL, ovUrl: OVERLAY_URL, docId, pageIndex, start, end },
  );
}

/** Page index (0-based) of a document offset, from the PDF page records. */
export function pdfPageOf(page: Page, docId: string, offset: number): Promise<number> {
  return page.evaluate(
    async ({ dbUrl, docId, offset }) => {
      const { db } = (await import(dbUrl)) as typeof import("../../../src/services/db");
      const pages = await db.pages.where("docId").equals(docId).toArray();
      return pages.find((p) => offset >= p.start && offset < p.end)?.index ?? -1;
    },
    { dbUrl: DB_URL, docId, offset },
  );
}

// ------------------------------------------------------------------------------------------------- ground truth

export interface GtMention {
  entityId: string;
  label: PiiLabel;
  text: string;
  page: number;
  part: string;
  start: number;
  end: number;
  core: boolean;
}
export interface GtDoc {
  id: string;
  plainText: string;
  mentions: GtMention[];
}
export interface ManifestEntity {
  entityId: string;
  label: PiiLabel;
  canonical: string;
  forms: string[];
  meta?: Record<string, unknown>;
}

export const loadGt = (id: string): GtDoc =>
  JSON.parse(readFileSync(resolve(CORPUS, `gt/${id}.json`), "utf8")) as GtDoc;
export const loadManifestEntities = (): ManifestEntity[] =>
  (JSON.parse(readFileSync(resolve(CORPUS, "manifest.json"), "utf8")) as { entities: ManifestEntity[] }).entities;

const WORD = /[\p{L}\p{N}]/u;

/** Whitespace-free copy of `text` with a map back to original offsets (PDF/DOCX line breaks differ from the GT). */
export function noWsIndex(text: string): { s: string; map: Int32Array; text: string } {
  const map = new Int32Array(text.length);
  let s = "",
    n = 0;
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    s += text[i];
    map[n++] = i;
  }
  return { s, map: map.subarray(0, n), text };
}

/** Word-bounded occurrences of `needle` (whitespace ignored) in an indexed text, as original-text ranges. */
export function occurrences(idx: ReturnType<typeof noWsIndex>, needle: string): Array<[number, number]> {
  const nd = needle.replace(/\s+/g, "");
  const out: Array<[number, number]> = [];
  if (!nd) return out;
  for (let p = idx.s.indexOf(nd); p >= 0; p = idx.s.indexOf(nd, p + 1)) {
    const a = idx.map[p],
      b = idx.map[p + nd.length - 1] + 1;
    const before = a > 0 ? idx.text[a - 1] : " ";
    const after = b < idx.text.length ? idx.text[b] : " ";
    if ((WORD.test(before) && WORD.test(nd[0])) || (WORD.test(after) && WORD.test(nd[nd.length - 1]))) continue;
    out.push([a, b]);
  }
  return out;
}

/**
 * True when every letter / digit of [a, b) lies inside one of the ranges. Punctuation is ignored: a span that stops
 * before the final "." of "sp. z o.o." leaves nothing identifying behind.
 */
export function fullyCovered(
  text: string,
  a: number,
  b: number,
  ranges: ReadonlyArray<{ start: number; end: number }>,
): boolean {
  for (let i = a; i < b; i++) {
    if (!WORD.test(text[i])) continue;
    if (!ranges.some((r) => i >= r.start && i < r.end)) return false;
  }
  return true;
}

export interface GtExportCheck {
  /** Distinct GT core texts whose every occurrence in the analysed text is replaced. */
  applied: number;
  /** Of those, texts still present in the exported document (must be 0). Contains PII: never log it. */
  leaked: string[];
  /** GT core texts with at least one occurrence that is not replaced (detection gaps; reported, not leaks). */
  missed: string[];
  /** GT core texts not found in the analysed text at all (extraction differences, OCR-only parts). */
  notFound: string[];
  /** Core mention occurrences fully replaced / all located occurrences. */
  coverage: number;
}

/**
 * Checks an exported document against the ground truth: a GT core mention whose every occurrence in the analysed
 * text is covered by the app's replacements must not appear in the exported text any more.
 */
export function checkExportAgainstGt(
  gt: GtDoc,
  analysed: string,
  replacements: ReadonlyArray<{ start: number; end: number }>,
  exported: string,
  format: string,
): GtExportCheck {
  const src = noWsIndex(analysed);
  const out = noWsIndex(exported);
  const skipParts = new Set(["image-only", ...(format === "pdf" ? ["metadata"] : [])]);
  const texts = [...new Set(gt.mentions.filter((m) => m.core && !skipParts.has(m.part)).map((m) => m.text))];
  const res: GtExportCheck = { applied: 0, leaked: [], missed: [], notFound: [], coverage: 0 };
  let located = 0,
    covered = 0;
  for (const t of texts) {
    const occ = occurrences(src, t);
    if (!occ.length) {
      res.notFound.push(t);
      continue;
    }
    const cov = occ.filter(([a, b]) => fullyCovered(analysed, a, b, replacements)).length;
    located += occ.length;
    covered += cov;
    if (cov < occ.length) {
      res.missed.push(t);
      continue;
    }
    res.applied++;
    if (occurrences(out, t).length > 0) res.leaked.push(t);
  }
  res.coverage = located ? covered / located : 0;
  return res;
}

/**
 * Distinct pseudonym strings (>= 4 chars) of the replacements found in the exported text. PDF replacements are fitted
 * into the original text's box and, when even ~4 pt is too wide, truncated with "…": those count as `truncated` when
 * the exported text holds a prefix (>= 2 chars) of the pseudonym followed by "…".
 */
export function replacementsPresent(
  replacements: ReadonlyArray<DocReplacement>,
  exported: string,
): { distinct: number; found: number; truncated: number } {
  const out = exported.replace(/\s+/g, "");
  const distinct = [
    ...new Set(
      replacements
        .filter((r) => r.mode === "pseudonym" && r.replacement.replace(/\s+/g, "").length >= 4)
        .map((r) => r.replacement.replace(/\s+/g, "")),
    ),
  ];
  const ellipses: number[] = [];
  for (let i = out.indexOf("…"); i >= 0; i = out.indexOf("…", i + 1)) ellipses.push(i);
  let found = 0,
    truncated = 0;
  for (const r of distinct) {
    if (out.includes(r)) {
      found++;
      continue;
    }
    if (ellipses.some((i) => prefixBefore(out, i, r) >= 2)) truncated++;
  }
  return { distinct: distinct.length, found, truncated };
}

/** Length of the longest prefix of `r` that ends right before position `i` of `out`. */
function prefixBefore(out: string, i: number, r: string): number {
  for (let k = Math.min(r.length - 1, i); k >= 1; k--) if (out.slice(i - k, i) === r.slice(0, k)) return k;
  return 0;
}

// ------------------------------------------------------------------------------------------------- exported files

export async function extractExportedText(name: string, bytes: Uint8Array): Promise<string> {
  const ingest = await import("../../../src/core/ingest/index");
  const opts = { maxPages: 10_000, maxChars: 50_000_000 };
  if (name.endsWith(".pdf")) return ingest.ingestPdf(await pdfiumNode(), bytes, opts).text;
  if (name.endsWith(".docx")) return (await ingest.ingestDocx(bytes, opts)).text;
  return new TextDecoder().decode(bytes);
}

export { type PdfPageStats, pdfPageStats } from "./pdf-node";

// ------------------------------------------------------------------------------------------------- viewer actions

/**
 * A range of the document that no mention touches: preferably a GT person name the app missed, else the first
 * capitalised word (>= 5 letters) without a mention on page 1.
 */
export function pickUnmarked(d: DocData, gtTexts: string[]): { start: number; end: number; text: string } | null {
  const free = (a: number, b: number) => !d.mentions.some((m) => m.start < b && m.end > a);
  const idx = noWsIndex(d.text);
  for (const t of gtTexts) {
    for (const [a, b] of occurrences(idx, t)) {
      if (free(a, b) && !d.text.slice(a, b).includes("\f") && !/\n/.test(d.text.slice(a, b)))
        return { start: a, end: b, text: d.text.slice(a, b) };
    }
  }
  const page1 = d.text.split("\f")[0];
  for (const m of page1.matchAll(/\p{Lu}\p{Ll}{4,}/gu)) {
    const a = m.index!,
      b = a + m[0].length;
    if (free(a, b)) return { start: a, end: b, text: m[0] };
  }
  return null;
}

/** Drag-selects [start, end) in the open PDF viewer, going to its page and scrolling it into view first. */
export async function dragSelectPdf(page: Page, docId: string, target: { start: number; end: number }): Promise<void> {
  const pageIndex = await pdfPageOf(page, docId, target.start);
  if (pageIndex > 0) {
    const input = page.getByRole("textbox", { name: "Page" });
    await input.fill(String(pageIndex + 1));
    await input.press("Enter");
    await expect(page.locator(`[data-page="${pageIndex}"] .pii-box`).first()).toBeVisible();
  }
  let pts = await pdfRangePoints(page, docId, pageIndex, target.start, target.end);
  expect(pts).toBeTruthy();
  const vh = page.viewportSize()!.height;
  if (pts!.y1 < 120 || pts!.y2 > vh - 40) {
    await page.getByTestId("pdf-scroll").evaluate(
      (el, dy) => {
        el.scrollBy(0, dy);
      },
      pts!.y1 - vh / 2,
    );
    await page.waitForTimeout(300);
    pts = await pdfRangePoints(page, docId, pageIndex, target.start, target.end);
  }
  await page.mouse.move(pts!.x1, pts!.y1);
  await page.mouse.down();
  await page.mouse.move((pts!.x1 + pts!.x2) / 2, (pts!.y1 + pts!.y2) / 2, { steps: 4 });
  await page.mouse.move(pts!.x2, pts!.y2, { steps: 4 });
  await page.mouse.up();
}

/** Marks the current viewer selection as PERSON_NAME from the selection toolbar. */
export async function markSelectionAsPerson(page: Page): Promise<void> {
  const toolbar = page.getByTestId("selection-toolbar");
  const quick = toolbar.locator('[data-quick-label="PERSON_NAME"]');
  if (await quick.count()) await quick.click();
  else {
    await toolbar.getByRole("button", { name: /Other/ }).click();
    await page.getByPlaceholder(/label/i).fill("Person name");
    await page.keyboard.press("Enter");
  }
}

/** Step screenshots: into PSEUDOANO_E2E_SHOTS when set (else the test output folder), always attached to the report. */
export function screenshotter(page: Page, testInfo: TestInfo, prefix = ""): (name: string) => Promise<void> {
  const dir = process.env.PSEUDOANO_E2E_SHOTS;
  if (dir) mkdirSync(dir, { recursive: true });
  return async (name) => {
    const file = dir
      ? resolve(dir, `${testInfo.project.name}-${prefix}${name}.png`)
      : testInfo.outputPath(`${prefix}${name}.png`);
    await page.screenshot({ path: file });
    await testInfo.attach(`${prefix}${name}`, { path: file, contentType: "image/png" });
  };
}

// ------------------------------------------------------------------------------------------------- persistent state

export interface PersistentState {
  /** indexedDB.databases() names of the origin, sorted. */
  databases: string[];
  localStorage: Record<string, string>;
  sessionStorage: Record<string, string>;
  /** Rows of the app database "pseudoano" (null when it doesn't exist). Document names are corpus file names. */
  app: {
    projects: string[];
    documents: string[];
    files: number;
    contents: number;
    pages: number;
    mentions: number;
    entities: number;
    resolvers: number;
  } | null;
  /** Rows of the detection cache "pseudoano-cache" (null when it doesn't exist). */
  cacheRows: number | null;
  persisted: boolean;
}

/**
 * Everything an origin can keep on disk that the app could have written: IndexedDB (read with the raw API, only
 * databases that already exist, so the probe itself never creates one), local / session storage and persistence.
 */
export function persistentState(page: Page): Promise<PersistentState> {
  return page.evaluate(async () => {
    const databases = (await indexedDB.databases()).map((d) => d.name ?? "").sort();
    const openExisting = (name: string) =>
      new Promise<IDBDatabase>((res, rej) => {
        const req = indexedDB.open(name);
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
        req.onupgradeneeded = () => {
          req.transaction?.abort();
          rej(new Error(`${name} did not exist`));
        };
      });
    const all = <T>(db: IDBDatabase, store: string) =>
      new Promise<T[]>((res, rej) => {
        const r = db.transaction(store, "readonly").objectStore(store).getAll();
        r.onsuccess = () => res(r.result as T[]);
        r.onerror = () => rej(r.error);
      });
    const count = (db: IDBDatabase, store: string) =>
      new Promise<number>((res, rej) => {
        const r = db.transaction(store, "readonly").objectStore(store).count();
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
    let app: PersistentState["app"] = null;
    if (databases.includes("pseudoano")) {
      const db = await openExisting("pseudoano");
      app = {
        projects: (await all<{ name: string }>(db, "projects")).map((p) => p.name).sort(),
        documents: (await all<{ name: string }>(db, "documents")).map((d) => d.name).sort(),
        files: await count(db, "files"),
        contents: await count(db, "contents"),
        pages: await count(db, "pages"),
        mentions: await count(db, "mentions"),
        entities: await count(db, "entities"),
        resolvers: await count(db, "resolvers"),
      };
      db.close();
    }
    let cacheRows: number | null = null;
    if (databases.includes("pseudoano-cache")) {
      const db = await openExisting("pseudoano-cache");
      cacheRows = await count(db, "results");
      db.close();
    }
    const dump = (s: Storage) =>
      Object.fromEntries(
        Array.from({ length: s.length }, (_, i) => s.key(i)!)
          .sort()
          .map((k) => [k, s.getItem(k) ?? ""]),
      );
    let persisted = false;
    try {
      persisted = await navigator.storage.persisted();
    } catch {
      /* unsupported */
    }
    return {
      databases,
      localStorage: dump(localStorage),
      sessionStorage: dump(sessionStorage),
      app,
      cacheRows,
      persisted,
    };
  });
}
