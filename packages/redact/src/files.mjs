import { createHash, randomUUID } from "node:crypto";
import { constants, lstatSync, mkdirSync, writeFileSync } from "node:fs";
import {
  access,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { addAbortSignal } from "node:stream";
import { unzipSync } from "fflate";
import { reviewedMarkdownName } from "../../../src/core/requests/index.ts";

const MB = 1024 * 1024;
const limits = { pdf: 200 * MB, docx: 100 * MB, txt: 100 * MB, md: 100 * MB };
export const maxDraftBytes = 512 * MB;

export async function readLimited(stream, limit, signal) {
  if (signal) addAbortSignal(signal, stream);
  const chunks = [];
  let total = 0;
  for await (const value of stream) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    total += chunk.length;
    if (total > limit) throw new Error("The input exceeds the supported size.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

async function readRegular(path, limit, signal) {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new Error("Choose a regular file.");
    if (stats.size > limit) throw new Error("The input exceeds the supported size.");
    return await readLimited(handle.createReadStream({ autoClose: false }), limit, signal);
  } finally {
    await handle.close();
  }
}

function decodeText(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error("The text input must use UTF-8 encoding.");
  }
}

export async function readText(path, { stdin = process.stdin, signal } = {}) {
  return decodeText(
    path === "-" ? await readLimited(stdin, limits.txt, signal) : await readRegular(path, limits.txt, signal),
  );
}

export async function readSource(
  path,
  { id = randomUUID(), stdin = process.stdin, remaining = maxDraftBytes, signal } = {},
) {
  const piped = path === "-";
  const name = piped ? "Pasted text.txt" : basename(path);
  const extension = extname(name).slice(1).toLowerCase();
  const format = extension === "markdown" ? "md" : extension === "text" ? "txt" : extension;
  if (!Object.hasOwn(limits, format)) throw new Error(`${name}: Redact reads PDF, DOCX, TXT and Markdown files.`);
  const limit = Math.min(remaining, limits[format]);
  const bytes = piped ? await readLimited(stdin, limit, signal) : await readRegular(path, limit, signal);
  if (format === "txt" || format === "md") decodeText(bytes);
  return {
    id,
    name,
    format,
    bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    path: piped ? undefined : resolve(path),
  };
}

/**
 * Default home for approved copies: <cwd>/.redact/<request ID>. The folder ignores itself in Git, so reviewed copies
 * and agent replies are not committed by accident.
 */
export function reserveRequestDirectory(cwd, requestId) {
  const root = join(cwd, ".redact");
  try {
    mkdirSync(root, { mode: 0o700 });
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
  }
  if (!lstatSync(root).isDirectory()) throw new Error(`${root} exists and is not a folder. Pass --out DIR instead.`);
  try {
    writeFileSync(join(root, ".gitignore"), "# Created by SquadBear Redact: reviewed copies stay out of Git.\n*\n", {
      flag: "wx",
      mode: 0o600,
    });
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
  }
  return join(root, requestId);
}

export async function checkDestination(path) {
  try {
    await lstat(path);
  } catch (err) {
    if (err.code === "ENOENT") {
      const parent = dirname(resolve(path));
      if (!(await stat(parent)).isDirectory()) throw new Error("The output directory does not exist.");
      await access(parent, constants.W_OK);
      return;
    }
    throw err;
  }
  throw new Error("The destination already exists. Choose a new path.");
}

/** A failed or concurrent write never exposes a partial output or replaces a pre-existing file. */
export async function writeNewFile(path, text) {
  const tmp = join(dirname(resolve(path)), `.redact-${randomUUID()}.tmp`);
  const handle = await open(tmp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await link(tmp, path);
  } finally {
    await unlink(tmp);
  }
}

/** Publish only the files whose names and digests were saved with this approval. */
export async function writeReviewedDirectory(path, archive, { sources, companion }, signal) {
  const expected = new Map();
  for (const { exported } of sources) {
    if (!exported || !/^Source-\d+\.(pdf|docx|txt|md|markdown)$/.test(exported.name) || expected.has(exported.name))
      throw new Error("Invalid or repeated filename in the approved file list.");
    expected.set(exported.name, exported.sha256);
  }
  if (!expected.size) throw new Error("The review contains no files to save.");
  if (companion) {
    if (companion.name !== reviewedMarkdownName) throw new Error("Invalid Markdown companion filename.");
    expected.set(reviewedMarkdownName, companion.sha256);
  }
  const seen = new Set();
  let total = 0;
  const entries = unzipSync(archive, {
    filter({ name, originalSize, size, compression }) {
      if (!expected.has(name) || seen.has(name)) throw new Error("The ZIP differs from the approved file list.");
      total += originalSize;
      if (total > maxDraftBytes || (compression === 0 && originalSize !== size))
        throw new Error("The archive exceeds the supported output size or is damaged.");
      seen.add(name);
      return true;
    },
  });
  if (seen.size !== expected.size) throw new Error("The ZIP is missing an approved file.");
  const destination = resolve(path);
  const stage = await mkdtemp(join(dirname(destination), ".redact-files-"));
  try {
    for (const [name, digest] of expected) {
      const bytes = entries[name];
      if (createHash("sha256").update(bytes).digest("hex") !== digest)
        throw new Error("An exported file differs from the approved copy.");
      await writeFile(join(stage, name), bytes, { flag: "wx", mode: 0o600, signal });
    }
    signal?.throwIfAborted();
    if (process.platform === "win32") {
      // Windows directory rename refuses an existing target, even an empty directory.
      await rename(stage, destination);
    } else {
      // POSIX rename can replace an unrelated empty directory. Exclusively reserve our own target first.
      await mkdir(destination, { mode: 0o700 });
      try {
        await rename(stage, destination);
      } catch (error) {
        await rmdir(destination).catch(() => {});
        throw error;
      }
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
