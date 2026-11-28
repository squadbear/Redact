// Node-side helpers for the PDF bench: Vite server, Chromium (persistent profile), process-tree memory sampler.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright";

export const ROOT = resolve(import.meta.dirname, "../..");
export const PORT = Number(process.env.PDF_PORT ?? 5302);
export const TMP = process.env.PDF_TMP ?? resolve(tmpdir(), "pseudoano-bench/pdf");
export const OUT_JSON = process.env.PDF_OUT ?? resolve(ROOT, "research/pdf-bench.json");
export const CORPUS = resolve(ROOT, "tests/corpus/out");
mkdirSync(TMP, { recursive: true });

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const median = (xs) => {
  const s = xs.filter((x) => x !== undefined && x !== null && !Number.isNaN(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export const MB = (b) => (b === null || b === undefined ? b : Math.round((b / 2 ** 20) * 10) / 10);
export const r1 = (x) => (x === undefined || x === null ? x : Math.round(x * 10) / 10);
export const r3 = (x) => (x === undefined || x === null ? x : Math.round(x * 1000) / 1000);

/** Starts `vite bench/pdf` on PORT and resolves when it answers. */
export async function startVite() {
  const proc = spawn(
    "npx",
    ["vite", "bench/pdf", "--config", "bench/pdf/vite.config.mjs", "--port", String(PORT), "--strictPort"],
    {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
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

export const BROWSER_ARGS = [
  "--enable-unsafe-webgpu",
  "--use-angle=metal",
  "--enable-blink-features=ForceEagerMeasureMemory",
];

/** Launches headless Chromium (new headless, so measureUserAgentSpecificMemory exists) and opens the bench page. */
export async function launch(profileDir) {
  const ctx = await chromium.launchPersistentContext(profileDir, {
    headless: true,
    channel: "chromium",
    args: BROWSER_ARGS,
  });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  const consoleLines = [];
  page.on("console", (m) => {
    const t = m.text();
    if (consoleLines.length < 400) consoleLines.push(`[${m.type()}] ${t.slice(0, 500)}`);
  });
  page.on("pageerror", (e) => consoleLines.push(`[pageerror] ${e.message}`));
  page.on("response", (r) => {
    if (r.status() >= 400) consoleLines.push(`[http ${r.status()}] ${r.url()}`);
  });
  page.on("requestfailed", (r) => consoleLines.push(`[requestfailed] ${r.url()}`));
  await page.goto(`http://localhost:${PORT}/index.html`);
  await page.waitForFunction(() => window.bench?.ready === true, null, { timeout: 60000 });
  page.setDefaultTimeout(0);
  const B = {
    page,
    ctx,
    consoleLines,
    spawn: (name) => page.evaluate((n) => window.bench.spawn(n), name),
    kill: (name) => page.evaluate((n) => window.bench.kill(n), name),
    call: (name, cmd, args = {}) => page.evaluate(([n, c, a]) => window.bench.call(n, c, a), [name, cmd, args]),
    mem: () => page.evaluate(() => window.bench.mem()),
    /** Pulls a stored binary output (bytes) from the page in 8 MB base64 chunks. */
    async pull(key) {
      const n = await page.evaluate((k) => window.bench.blobSize(k), key);
      const parts = [];
      for (let off = 0; off < n; off += 8 << 20) {
        const b64 = await page.evaluate(([k, o]) => window.bench.blobChunk(k, o, 8 << 20), [key, off]);
        parts.push(Buffer.from(b64, "base64"));
      }
      await page.evaluate((k) => window.bench.blobDrop(k), key);
      return Buffer.concat(parts);
    },
    close: () => ctx.close(),
  };
  return B;
}

/** Samples RSS of this profile's Chromium process tree every `intervalMs`; `segment()` tracks peaks. */
export class ProcSampler {
  constructor(profileDir, intervalMs = 250) {
    this.profileDir = profileDir;
    this.intervalMs = intervalMs;
    this.segments = new Set();
    this.timer = null;
    this.last = null;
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
    const by = { browser: 0, renderer: 0, gpu: 0, utility: 0, other: 0 };
    let total = 0;
    for (const p of procs) {
      if (!tree.has(p.pid)) continue;
      const t = /--type=([a-z-]+)/.exec(p.cmd)?.[1];
      const k = !t
        ? "browser"
        : t === "renderer"
          ? "renderer"
          : t === "gpu-process"
            ? "gpu"
            : t === "utility"
              ? "utility"
              : "other";
      by[k] += p.rss;
      total += p.rss;
    }
    return { t: Date.now(), total, ...by };
  }
  start() {
    const tick = () => {
      try {
        const s = this.snapshot();
        if (s) {
          this.last = s;
          for (const seg of this.segments) seg.add(s);
        }
      } catch {}
    };
    tick();
    this.timer = setInterval(tick, this.intervalMs);
    return this;
  }
  stop() {
    clearInterval(this.timer);
  }
  segment() {
    const seg = {
      base: this.last ? { ...this.last } : null,
      peak: { total: 0, renderer: 0, gpu: 0, browser: 0 },
      add: (s) => {
        for (const k of Object.keys(seg.peak)) seg.peak[k] = Math.max(seg.peak[k], s[k] ?? 0);
      },
      end: () => {
        try {
          const s = this.snapshot();
          if (s) seg.add(s);
        } catch {}
        this.segments.delete(seg);
        return {
          peakRendererMB: MB(seg.peak.renderer),
          peakTotalMB: MB(seg.peak.total),
          baseRendererMB: MB(seg.base?.renderer),
          peakGpuMB: MB(seg.peak.gpu),
        };
      },
    };
    if (this.last) seg.add(this.last);
    this.segments.add(seg);
    return seg;
  }
}

export function loadResults() {
  return existsSync(OUT_JSON) ? JSON.parse(readFileSync(OUT_JSON, "utf8")) : {};
}

/** Sets OUT_JSON at `path` (array of keys), creating intermediate objects. */
export function saveResult(path, value) {
  const keys = Array.isArray(path) ? path : [path];
  const all = loadResults();
  let o = all;
  for (const k of keys.slice(0, -1)) o = o[k] && typeof o[k] === "object" ? o[k] : (o[k] = {});
  o[keys.at(-1)] = value;
  all._updated = new Date().toISOString();
  mkdirSync(resolve(OUT_JSON, ".."), { recursive: true });
  writeFileSync(OUT_JSON, JSON.stringify(all, null, 1));
}

export function readJson(file, fallback = null) {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback;
}

export function manifest() {
  return JSON.parse(readFileSync(resolve(CORPUS, "manifest.json"), "utf8"));
}
export function gtOf(id) {
  return JSON.parse(readFileSync(resolve(CORPUS, "gt", `${id}.json`), "utf8"));
}
export const corpusUrl = (file) => `/@fs${resolve(CORPUS, file)}`;
export { chromium };
