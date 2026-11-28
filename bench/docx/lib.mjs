// Node-side helpers for the DOCX bench: Vite server (port 5303), Chromium with file routing, RSS sampler.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, resolve } from "node:path";
import { chromium } from "playwright";

export const ROOT = resolve(import.meta.dirname, "../..");
export const PORT = Number(process.env.DOCX_PORT ?? 5303);
export const TMP = process.env.DOCX_TMP ?? resolve(tmpdir(), "pseudoano-bench/docx");
export const VARIANTS = resolve(TMP, "variants");
mkdirSync(TMP, { recursive: true });

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const median = (xs) => {
  const s = [...xs].filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export const r1 = (x) => (x === null || x === undefined ? x : Math.round(x * 10) / 10);
export const MB = (b) => (b === null || b === undefined ? b : Math.round((b / 1048576) * 10) / 10);

export const DIST = resolve(TMP, "dist");

/**
 * Serves the bench page on PORT. Default: production build (`vite build` + `vite preview`), so React runs its
 * production build like the shipped app (the dev build is ~10-50x slower on re-renders). DOCX_DEV=1: dev server.
 */
export async function startVite() {
  const dev = process.env.DOCX_DEV === "1";
  if (!dev) {
    const b = spawnSync(
      "npx",
      [
        "vite",
        "build",
        "bench/docx",
        "--config",
        "vite.config.ts",
        "--outDir",
        DIST,
        "--emptyOutDir",
        "--logLevel",
        "warn",
      ],
      { cwd: ROOT, encoding: "utf8" },
    );
    if (b.status !== 0) throw new Error(`vite build failed: ${b.stderr || b.stdout}`);
  }
  const argv = dev
    ? ["vite", "bench/docx", "--config", "vite.config.ts", "--port", String(PORT), "--strictPort"]
    : [
        "vite",
        "preview",
        "bench/docx",
        "--config",
        "vite.config.ts",
        "--outDir",
        DIST,
        "--port",
        String(PORT),
        "--strictPort",
      ];
  const proc = spawn("npx", argv, {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let out = "";
  proc.stdout.on("data", (d) => (out += d));
  proc.stderr.on("data", (d) => (out += d));
  for (let i = 0; i < 150; i++) {
    try {
      const r = await fetch(`http://localhost:${PORT}/index.html`);
      if (r.ok)
        return {
          proc,
          stop: () => {
            try {
              process.kill(-proc.pid, "SIGTERM");
            } catch {}
          },
        };
    } catch {}
    if (proc.exitCode !== null) throw new Error(`vite exited: ${out}`);
    await sleep(200);
  }
  throw new Error(`vite did not start: ${out}`);
}

/** Resolves /data/<name> to a file: corpus docx, GT json or stress variants. */
export function dataFile(name) {
  const cands = [
    resolve(ROOT, "tests/corpus/out/docx", name),
    resolve(ROOT, "tests/corpus/out/gt", name),
    resolve(VARIANTS, name),
  ];
  return cands.find((p) => existsSync(p));
}

/**
 * Launches Chromium (full "chromium" channel: measureUserAgentSpecificMemory available) with precise memory info and
 * exposed gc(); /data/* requests are served from disk by Playwright routing.
 */
export async function launch({ profile = "default" } = {}) {
  const dir = resolve(TMP, `profile-${profile}`);
  const ctx = await chromium.launchPersistentContext(dir, {
    headless: true,
    channel: "chromium",
    args: ["--enable-precise-memory-info", "--js-flags=--expose-gc", "--enable-blink-features=ForceEagerMeasureMemory"],
    viewport: { width: 1280, height: 900 },
  });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  const logs = [];
  page.on("console", (m) => {
    if (logs.length < 300) logs.push(`[${m.type()}] ${m.text().slice(0, 400)}`);
  });
  page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
  await ctx.route("**/data/**", async (route) => {
    const name = decodeURIComponent(new URL(route.request().url()).pathname.replace(/^\/data\//, ""));
    const file = dataFile(name);
    if (!file) return route.fulfill({ status: 404, body: "not found" });
    await route.fulfill({
      status: 200,
      body: readFileSync(file),
      headers: {
        "Content-Type": extname(file) === ".json" ? "application/json" : "application/octet-stream",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Cache-Control": "no-store",
      },
    });
  });
  await page.goto(`http://localhost:${PORT}/index.html`);
  await page.waitForFunction(() => window.bench?.ready === true, null, { timeout: 120000 });
  return { page, ctx, logs, dir, close: () => ctx.close() };
}

/** Samples RSS of the Chromium process tree for this profile (renderer = page + its workers). */
export class RssSampler {
  constructor(profileDir, intervalMs = 100) {
    this.profileDir = profileDir;
    this.intervalMs = intervalMs;
    this.peak = null;
  }
  snapshot() {
    const txt = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,command="], { encoding: "utf8", maxBuffer: 64 << 20 });
    const procs = [];
    for (const line of txt.split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      if (m) procs.push({ pid: +m[1], ppid: +m[2], rss: +m[3] * 1024, cmd: m[4] });
    }
    const root = procs.find((p) => p.cmd.includes(`--user-data-dir=${this.profileDir}`) && !p.cmd.includes("--type="));
    if (!root) return null;
    const tree = new Set([root.pid]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const p of procs)
        if (!tree.has(p.pid) && tree.has(p.ppid)) {
          tree.add(p.pid);
          grew = true;
        }
    }
    let renderer = 0;
    let total = 0;
    for (const p of procs) {
      if (!tree.has(p.pid)) continue;
      total += p.rss;
      if (/--type=renderer/.test(p.cmd)) renderer += p.rss;
    }
    return { renderer, total };
  }
  start() {
    this.peak = { renderer: 0, total: 0 };
    const tick = () => {
      try {
        const s = this.snapshot();
        if (s) {
          this.peak.renderer = Math.max(this.peak.renderer, s.renderer);
          this.peak.total = Math.max(this.peak.total, s.total);
          this.last = s;
        }
      } catch {}
    };
    tick();
    this.timer = setInterval(tick, this.intervalMs);
    return this;
  }
  stop() {
    clearInterval(this.timer);
    try {
      const s = this.snapshot();
      if (s) {
        this.peak.renderer = Math.max(this.peak.renderer, s.renderer);
        this.last = s;
      }
    } catch {}
    return this.peak;
  }
}
