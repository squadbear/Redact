// Browser end-to-end tests (tests/e2e). The app runs on the Vite dev server (the specs import /src modules in the
// page to read IndexedDB state), with the real model files from /models/.
//
//   pnpm run test:e2e                                    # both projects (WebGPU, then WASM)
//   pnpm exec playwright test --project=chromium-webgpu       # one backend
//   node scripts/with-lock.mjs pnpm exec playwright test      # when other benchmarks may be running
//
// PSEUDOANO_E2E_PORT (default 5410) picks the dev-server port. `--use-angle=metal` is the macOS GPU path; on Linux
// use e.g. `--use-angle=vulkan --enable-features=Vulkan` (and expect the WASM project to be the reliable one in CI).
import { defineConfig } from "@playwright/test";
import type { AppOptions } from "./tests/e2e/fixtures/app";

const PORT = Number(process.env.PSEUDOANO_E2E_PORT ?? 5410);
const BASE = `http://localhost:${PORT}`;
// tests/e2e/inference.spec.ts reuses this server instead of starting its own.
process.env.PSEUDOANO_E2E_URL ??= BASE;

export default defineConfig<AppOptions>({
  testDir: "tests/e2e",
  testMatch: "**/*.spec.ts",
  // One browser at a time: each test loads a 300-600 MB model and saturates the GPU / CPU.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  // Fresh profiles download the model from the dev server, and the WASM backend is ~10x slower than WebGPU.
  timeout: 12 * 60_000,
  expect: { timeout: 30_000 },
  outputDir: "test-results",
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL: BASE,
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
    actionTimeout: 30_000,
    navigationTimeout: 60_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: `pnpm exec vite --port ${PORT} --strictPort`,
    url: `${BASE}/`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "ignore",
    stderr: "pipe",
  },
  projects: [
    {
      name: "chromium-webgpu",
      use: {
        browserName: "chromium",
        launchOptions: { args: ["--enable-unsafe-webgpu", "--use-angle=metal"] },
        backend: "webgpu",
      },
    },
    {
      name: "chromium-wasm",
      // inference.spec.ts launches its own WebGPU and WASM browsers; running it once is enough.
      testIgnore: "**/inference.spec.ts",
      use: {
        browserName: "chromium",
        launchOptions: { args: [] },
        backend: "wasm",
      },
    },
  ],
});
