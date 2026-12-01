import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export const modelId = "bardsai/eu-pii-anonimization-multilang-v3";
const revision = "091984b5fbce4c161abc4776ed0f4e3206e1b374";
export const variantFiles = {
  q8: new Map([
    ["config.json", [6415, "9f34718817db63125b1dcd85b0b6923381ea7c443802675e81dd163d1f12b06c"]],
    ["tokenizer.json", [34363188, "609d8f4c067cd3950f88594c5a802616cea245823836ef5848ee4fc40aab5b6f"]],
    ["tokenizer_config.json", [573, "02055b886266b1a475bc324da83e273fe96e4974002f9d970f26e94aa73e5885"]],
    ["onnx/model_quantized.onnx", [308593401, "762c851fd948915cc40c5b226f0c8d19dd3a48064a171368fbc56ba97a8d1ce5"]],
  ]),
  fp16: new Map([
    ["onnx/model_ext_fp16.onnx", [738896, "1e8e2ee35a5fa6a6159fb8b86c2efc0938d85c0a06be705d3cb969f674f6a9d7"]],
    ["onnx/model_ext_fp16.onnx_data", [615175680, "2928e7c651925f6ecd6af6327e3264d910da834ca50d043524f316dca53894e3"]],
  ]),
  q4f16: new Map([
    ["onnx/model_q4f16.onnx", [173811576, "0fa3f849a30856a449bab98a33218f51c574055cd69b828d067d1e5816616fe8"]],
  ]),
};

const hub = `https://huggingface.co/${modelId}/resolve/${revision}/`;
// The project converts and hosts the GPU variants. The digests above pin the exact converted weights.
const gpuAssets = `https://redact.squadbear.com/models/${modelId}/`;

function cacheRoot() {
  if (process.env.REDACT_CACHE_DIR) return process.env.REDACT_CACHE_DIR;
  if (process.platform === "darwin") return join(homedir(), "Library", "Caches", "SquadBear Redact");
  if (process.platform === "win32") return join(process.env.LOCALAPPDATA || homedir(), "SquadBear", "Redact", "Cache");
  return join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "squadbear-redact");
}

async function matches(path, size, digest, signal) {
  try {
    if ((await stat(path)).size !== size) return false;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
    return hash.digest("hex") === digest;
  } catch (e) {
    if (e.code === "ENOENT") return false;
    throw e;
  }
}

/** A worker probing a GPU model can open an existing verified copy without starting a download. */
export async function hasVerifiedFiles(dir, files, signal) {
  for (const [name, [size, digest]] of files) if (!(await matches(join(dir, name), size, digest, signal))) return false;
  return true;
}

export async function provisionModels({
  variant = "q8",
  log = () => {},
  signal,
  directory = process.env.REDACT_MODEL_DIR,
}) {
  if (!Object.hasOwn(variantFiles, variant)) throw new Error("Unknown model variant.");
  const override = directory;
  let dir = resolve(override || join(cacheRoot(), "models", revision));
  if (override && !(await stat(join(dir, "config.json")).catch(() => false))) dir = join(dir, modelId);
  log(`Checking ${variant} model files in ${dir}\n`);
  let downloaded = false;
  for (const [name, [size, digest]] of variantFiles[variant]) {
    const fetched = await ensureFile({
      dir,
      name,
      size,
      digest,
      base: variant === "q8" ? hub : gpuAssets,
      localOnly: Boolean(override),
      log,
      signal,
    });
    if (fetched) downloaded = true;
  }
  log(downloaded ? `Saved and verified ${variant} model files.\n` : `Reusing verified ${variant} model files.\n`);
  return dir;
}

export async function ensureFile({ dir, name, size, digest, base = hub, localOnly, log, signal }) {
  signal?.throwIfAborted();
  const path = join(dir, name);
  if (await matches(path, size, digest, signal)) return false;
  if (localOnly) throw new Error(`The local model file ${name} is missing or failed verification in REDACT_MODEL_DIR.`);
  log(`Downloading ${name} (${Math.ceil(size / 1_000_000)} MB) from ${new URL(base).hostname}.\n`);
  const temporary = path + "." + randomUUID() + ".part";
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    const response = await fetch(new URL(name, base), { signal });
    if (!response.ok || !response.body) throw new Error(`Model download failed (HTTP ${response.status}).`);
    const hash = createHash("sha256");
    let count = 0;
    let nextUpdate = 10_000_000;
    const verify = new Transform({
      transform(chunk, _, cb) {
        count += chunk.length;
        if (count > size) return cb(new Error("Model download exceeds its pinned size."));
        hash.update(chunk);
        if (count >= nextUpdate) {
          log(`  ${Math.floor((100 * count) / size)}% of ${name}\n`);
          nextUpdate = count + 10_000_000;
        }
        cb(null, chunk);
      },
    });
    await pipeline(response.body, verify, createWriteStream(temporary, { mode: 0o600, flags: "wx" }), { signal });
    if (count !== size || hash.digest("hex") !== digest) throw new Error(`Model verification failed for ${name}.`);
    await rename(temporary, path);
    return true;
  } finally {
    await unlink(temporary).catch((err) => {
      if (err.code !== "ENOENT") throw err;
    });
  }
}
