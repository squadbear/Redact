// End-to-end test of the inference worker + services client in headless Chromium, on WebGPU and on the WASM fallback.
// Uses the harness page tests/e2e/fixtures/inference.html (real worker, real model files under /models/).
//
//   pnpm exec playwright test tests/e2e/inference.spec.ts            # starts Vite on $PSEUDOANO_E2E_PORT (default 5401)
//   PSEUDOANO_E2E_URL=http://localhost:5173 pnpm exec playwright test tests/e2e/inference.spec.ts   # use a running server
//
// Model inference is heavy: run it under `node scripts/with-lock.mjs` when other benchmarks may be running.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type BrowserContext, chromium, expect, type Page, test } from "@playwright/test";
import type { DetectSegment, InferenceInfo, SegmentResult } from "../../src/services/contracts";
import type {} from "./fixtures/inference-harness"; // window.harness typing

const ROOT = resolve(import.meta.dirname, "../..");
const PORT = Number(process.env.PSEUDOANO_E2E_PORT ?? 5401);
const BASE = process.env.PSEUDOANO_E2E_URL ?? `http://localhost:${PORT}`;
const HARNESS = `${BASE}/tests/e2e/fixtures/inference.html`;
const WEBGPU_ARGS = ["--enable-unsafe-webgpu", "--use-angle=metal"];

const SNIPPETS: DetectSegment[] = [
  {
    id: "pl",
    text: "Powód Jan Kowalski (PESEL 44051401359), zam. ul. Długa 5, 00-238 Warszawa, wnosi o zapłatę na rachunek PL61 1090 1014 0000 0712 1981 2874. Kontakt: jan.kowalski@example.pl, tel. 600 123 456. Pozwany Adam Nowak, ur. 12.03.1980 r., był prawomocnie skazany za oszustwo.",
  },
  {
    id: "en",
    text: "Dear Mr John Smith, please contact Sarah Johnson at sarah.johnson@harborfinch.co.uk or +44 20 7946 0958 regarding invoice INV-2025-0042. Payment to IBAN GB82 WEST 1234 5698 7654 32.",
  },
  {
    id: "de",
    text: "Sehr geehrte Frau Anna Schmidt, bitte überweisen Sie den Betrag auf das Konto DE89 3704 0044 0532 0130 00. Herr Max Müller, geb. am 01.02.1970, ist unter +49 30 1234567 erreichbar.",
  },
];

let vite: ChildProcess | null = null;

if (process.env.VITEST) {
  // Picked up by `vitest run` (default include pattern) until the vitest config excludes tests/e2e: register a
  // skipped placeholder instead of calling Playwright's test() outside its runner.
  const { it } = await import("vitest");
  it.skip("browser e2e: run with `pnpm exec playwright test tests/e2e/inference.spec.ts`", () => undefined);
} else {
  definePlaywrightTests();
}

function definePlaywrightTests(): void {
  async function reachable(): Promise<boolean> {
    try {
      return (await fetch(HARNESS)).ok;
    } catch {
      return false;
    }
  }

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    if (await reachable()) return;
    vite = spawn("npx", ["vite", "--port", String(PORT), "--strictPort", "--bypass-lock"], {
      cwd: ROOT,
      stdio: "ignore",
      detached: true,
    });
    for (let i = 0; i < 300 && !(await reachable()); i++) await new Promise((r) => setTimeout(r, 200));
    if (!(await reachable())) throw new Error(`Vite did not start on ${BASE}`);
  });

  test.afterAll(() => {
    if (vite?.pid) {
      try {
        process.kill(-vite.pid, "SIGTERM");
      } catch {
        /* already gone */
      }
    }
  });

  async function open(args: string[]): Promise<{ ctx: BrowserContext; page: Page; dir: string }> {
    const dir = mkdtempSync(join(tmpdir(), "pseudoano-e2e-inference-"));
    const ctx = await chromium.launchPersistentContext(dir, { headless: true, channel: "chromium", args });
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    page.setDefaultTimeout(240_000);
    await page.goto(HARNESS);
    await page.waitForFunction(() => window.harness?.ready === true, null, { timeout: 120_000 });
    return { ctx, page, dir };
  }

  const byId = (results: SegmentResult[]) => Object.fromEntries(results.map((r) => [r.id, r]));
  const has = (r: SegmentResult, label: string, text: string) =>
    r.spans.some((s) => s.label === label && s.text === text && !s.suggested);

  function expectSnippetEntities(results: SegmentResult[]): void {
    const r = byId(results);
    expect(has(r.pl, "PERSON_NAME", "Jan Kowalski")).toBe(true);
    expect(has(r.pl, "PERSON_IDENTIFIER", "44051401359")).toBe(true);
    expect(has(r.pl, "BANK_ACCOUNT_IDENTIFIER", "PL61 1090 1014 0000 0712 1981 2874")).toBe(true);
    expect(has(r.pl, "EMAIL_ADDRESS", "jan.kowalski@example.pl")).toBe(true);
    expect(
      r.pl.spans.some((s) => s.label === "CRIMINAL_OFFENCE_DATA" && s.suggested && s.rule === "sensitive-keyword"),
    ).toBe(true);
    expect(has(r.en, "PERSON_NAME", "John Smith")).toBe(true);
    expect(has(r.en, "EMAIL_ADDRESS", "sarah.johnson@harborfinch.co.uk")).toBe(true);
    expect(has(r.en, "BANK_ACCOUNT_IDENTIFIER", "GB82 WEST 1234 5698 7654 32")).toBe(true);
    expect(has(r.de, "BANK_ACCOUNT_IDENTIFIER", "DE89 3704 0044 0532 0130 00")).toBe(true);
    expect(r.de.spans.some((s) => s.label === "PERSON_NAME" && s.text.includes("Müller"))).toBe(true);
    for (const res of results) {
      const text = SNIPPETS.find((s) => s.id === res.id)!.text;
      for (const s of res.spans) expect(text.slice(s.start, s.end)).toBe(s.text);
    }
  }

  test.describe.configure({ mode: "serial" });

  test("WebGPU: loads fp16, detects PII, caches, cancels, unloads and reloads", async () => {
    test.setTimeout(600_000);
    const { ctx, page, dir } = await open(WEBGPU_ARGS);
    try {
      const gpu = await page.evaluate(() => window.harness.gpu());
      test.skip(!gpu.available || !gpu.f16, "no WebGPU adapter with shader-f16 in this environment");
      expect(await page.evaluate(() => window.harness.crossOriginIsolated)).toBe(true);

      const init = await page.evaluate(() => window.harness.init({}));
      const info: InferenceInfo = init.info;
      expect(info.backend).toBe("webgpu");
      expect(info.variant).toBe("fp16");
      expect(info.batchSize).toBe(8);
      expect(info.labels).toContain("PERSON_NAME");
      expect(new Set(init.progress.map((p) => p.phase))).toEqual(new Set(["download", "init", "warmup"]));
      expect(await page.evaluate(() => window.harness.state().status)).toBe("ready");

      await page.evaluate(() => window.harness.clearCache());
      const first = await page.evaluate((s) => window.harness.detect("e2e-1", s, {}), SNIPPETS);
      expect(first.results).toHaveLength(3);
      expect(first.results.every((r) => !r.cached && !r.error && r.positions > 0)).toBe(true);
      expectSnippetEntities(first.results);

      const second = await page.evaluate((s) => window.harness.detect("e2e-2", s, {}), SNIPPETS);
      expect(second.results.every((r) => r.cached && r.positions === 0)).toBe(true);
      expect(second.stats.cachedSegments).toBe(3);
      for (const r of first.results) expect(byId(second.results)[r.id].spans).toEqual(r.spans);

      // throughput on real corpus pages (25 pages of a Polish judgment)
      const pages = await page.evaluate(() => window.harness.corpusPages("scale-025p-pdf"));
      const segs = pages.map((text, i) => ({ id: `p${i}`, text }));
      const run = await page.evaluate((s) => window.harness.detect("e2e-tp", s, { useCache: false }), segs);
      expect(run.results).toHaveLength(segs.length);
      expect(run.results.filter((r) => r.error)).toEqual([]);
      expect(run.stats.positionsPerSecond).toBeGreaterThan(500);
      test.info().annotations.push({
        type: "throughput",
        description: `webgpu ${Math.round(run.stats.positionsPerSecond)} positions/s, ${(segs.length / (run.wallMs / 1000)).toFixed(2)} pages/s`,
      });

      const cancel = await page.evaluate((s) => window.harness.detectAndCancel("e2e-cancel", s, 2), segs);
      expect(cancel.error).toMatch(/^AbortError/);
      expect(cancel.delivered).toBeLessThan(segs.length);

      await page.evaluate(() => window.harness.unload());
      expect(await page.evaluate(() => window.harness.state().status)).toBe("unloaded");
      expect(await page.evaluate(() => window.harness.info())).toBeNull();
      await page.evaluate(() => window.harness.init({}));
      const third = await page.evaluate((s) => window.harness.detect("e2e-3", s, {}), SNIPPETS);
      expect(third.results.every((r) => r.cached)).toBe(true);
    } finally {
      await ctx.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("falls back to WASM q8 when WebGPU is unavailable", async () => {
    test.setTimeout(600_000);
    const { ctx, page, dir } = await open(["--disable-gpu"]);
    try {
      const gpu = await page.evaluate(() => window.harness.gpu());
      const init = await page.evaluate(() => window.harness.init({}));
      if (gpu.available) {
        test.info().annotations.push({
          type: "note",
          description: "--disable-gpu still exposed a WebGPU adapter; forcing backend wasm",
        });
        await page.evaluate(() => window.harness.unload());
        Object.assign(init, await page.evaluate(() => window.harness.init({ backend: "wasm" })));
      } else {
        expect(init.info.fallbackReason).toMatch(/WebGPU/);
      }
      expect(init.info.backend).toBe("wasm");
      expect(init.info.variant).toBe("q8");
      expect(init.info.batchSize).toBe(1);
      const res = await page.evaluate((s) => window.harness.detect("e2e-wasm", s, { useCache: false }), SNIPPETS);
      expectSnippetEntities(res.results);

      const pages = await page.evaluate(() => window.harness.corpusPages("scale-025p-pdf"));
      const segs = pages.slice(0, 6).map((text, i) => ({ id: `p${i}`, text }));
      const cancel = await page.evaluate((s) => window.harness.detectAndCancel("e2e-wasm-cancel", s, 1), segs);
      expect(cancel.error).toMatch(/^AbortError/);
    } finally {
      await ctx.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
