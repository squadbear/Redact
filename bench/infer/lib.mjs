// Node-side helpers for the inference bench: Vite server, Chromium (persistent profile), process-tree memory sampler.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright";

export const ROOT = resolve(import.meta.dirname, "../..");
export const PORT = Number(process.env.INFER_PORT ?? 5301);
export const TMP = process.env.INFER_TMP ?? resolve(tmpdir(), "pseudoano-infer");
export const OUT_JSON = resolve(ROOT, "research/inference.json");
mkdirSync(TMP, { recursive: true });

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Starts `vite bench/infer` on PORT and resolves when it answers. */
export async function startVite() {
  const proc = spawn(
    "npx",
    ["vite", "bench/infer", "--config", "vite.config.ts", "--port", String(PORT), "--strictPort"],
    {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  let out = "";
  proc.stdout.on("data", (d) => (out += d));
  proc.stderr.on("data", (d) => (out += d));
  for (let i = 0; i < 100; i++) {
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

/** Launches headless Chromium with a persistent profile (Cache Storage survives relaunches). */
export async function launch(profileDir) {
  // channel "chromium" = full Chromium in new headless mode. The default headless shell lacks
  // performance.measureUserAgentSpecificMemory ("not available"); WebGPU works in both with BROWSER_ARGS.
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
  let sampleHook = null;
  await page.exposeFunction("__nodeSample", async (info) => (sampleHook ? sampleHook(info) : null));
  await page.goto(`http://localhost:${PORT}/index.html`);
  await page.waitForFunction(() => window.bench?.ready === true, null, { timeout: 60000 });
  const B = {
    page,
    ctx,
    consoleLines,
    setSampleHook: (fn) => {
      sampleHook = fn;
    },
    spawn: (name, kind) => page.evaluate(([n, k]) => window.bench.spawn(n, k), [name, kind]),
    kill: (name) => page.evaluate((n) => window.bench.kill(n), name),
    call: (name, cmd, args = {}, opts = {}) =>
      page.evaluate(([n, c, a, o]) => window.bench.call(n, c, a, o), [name, cmd, args, opts]),
    mem: () => page.evaluate(() => window.bench.mem()),
    compareLogits: (a, b) => page.evaluate(([x, y]) => window.bench.compareLogits(x, y), [a, b]),
    compareSpans: (a, b) => page.evaluate(([x, y]) => window.bench.compareSpans(x, y), [a, b]),
    clearStore: (n) => page.evaluate((x) => window.bench.clearStore(x), n ?? null),
    exportStore: (n) => page.evaluate((x) => window.bench.exportStore(x), n),
    importStore: (n, o) => page.evaluate(([x, y]) => window.bench.importStore(x, y), [n, o]),
    takeTicks: () => page.evaluate(() => window.bench.takeTicks()),
    close: () => ctx.close(),
  };
  return B;
}

/**
 * Samples RSS of this profile's Chromium process tree (browser + renderer + GPU + utility) with `ps`
 * every `intervalMs`. `segment()` tracks peaks from now until `.end()`.
 */
export class ProcSampler {
  constructor(profileDir, intervalMs = 500) {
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
    const pids = { renderer: [], gpu: [] };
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
      if (pids[k]) pids[k].push(p.pid);
    }
    return { t: Date.now(), total, ...by, pids };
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
      peak: { total: 0, renderer: 0, gpu: 0, browser: 0, utility: 0 },
      series: [],
      add: (s) => {
        for (const k of Object.keys(seg.peak)) seg.peak[k] = Math.max(seg.peak[k], s[k] ?? 0);
        seg.series.push([s.t, s.total, s.renderer, s.gpu]);
      },
      end: () => {
        this.segments.delete(seg);
        return { peak: seg.peak, samples: seg.series.length };
      },
    };
    if (this.last) seg.add(this.last);
    this.segments.add(seg);
    return seg;
  }
  /** macOS phys_footprint (includes IOKit/Metal allocations that RSS may miss) of renderer + GPU processes. */
  footprint() {
    const s = this.snapshot();
    if (!s) return null;
    const res = {};
    for (const k of ["renderer", "gpu"]) {
      let sum = 0;
      for (const pid of s.pids[k]) {
        try {
          const txt = execFileSync("footprint", ["-p", String(pid)], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
          });
          const m = /phys_footprint:\s*([\d.]+)\s*([KMG]B)/i.exec(txt) ?? /Footprint:\s*([\d.]+)\s*([KMG]B)/i.exec(txt);
          if (m) sum += Number(m[1]) * { KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }[m[2].toUpperCase()];
        } catch {}
      }
      res[k] = sum;
    }
    return res;
  }
}

/** Sets research/inference.json at `path` (array of keys), creating intermediate objects. */
export function saveResult(path, value) {
  const keys = Array.isArray(path) ? path : [path];
  const all = existsSync(OUT_JSON) ? JSON.parse(readFileSync(OUT_JSON, "utf8")) : {};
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
export function writeJson(file, value) {
  writeFileSync(file, JSON.stringify(value));
}

export function loadResults() {
  return existsSync(OUT_JSON) ? JSON.parse(readFileSync(OUT_JSON, "utf8")) : {};
}

export const MB = (b) => Math.round((b / 2 ** 20) * 10) / 10;
export { chromium };
