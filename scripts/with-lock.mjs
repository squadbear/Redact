#!/usr/bin/env node
import { spawn } from "node:child_process";
// Serialize CPU/GPU-sensitive benchmark runs across parallel agents.
// Usage: node scripts/with-lock.mjs <command> [args...]
// Acquires an exclusive lock (atomic mkdir of .benchlock), runs the command, releases the lock.
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const LOCK = resolve(import.meta.dirname, "..", ".benchlock");
const STALE_MS = 45 * 60 * 1000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function acquire() {
  for (let i = 0; ; i++) {
    try {
      mkdirSync(LOCK);
      writeFileSync(resolve(LOCK, "owner"), `${process.pid} ${process.argv.slice(2).join(" ")}\n`);
      return;
    } catch {
      try {
        if (Date.now() - statSync(LOCK).mtimeMs > STALE_MS) {
          rmSync(LOCK, { recursive: true, force: true });
          continue;
        }
      } catch {}
      if (i % 12 === 0) console.error(`[with-lock] waiting for benchmark lock...`);
      await wait(5000);
    }
  }
}
await acquire();
const release = () => {
  try {
    rmSync(LOCK, { recursive: true, force: true });
  } catch {}
};
process.on("SIGINT", () => {
  release();
  process.exit(130);
});
process.on("SIGTERM", () => {
  release();
  process.exit(143);
});
const [cmd, ...args] = process.argv.slice(2);
const child = spawn(cmd, args, { stdio: "inherit", shell: false });
child.on("exit", (code) => {
  release();
  process.exit(code ?? 1);
});
