// Uploads model files from models/ to the R2 bucket that worker.js serves at /models/ (docs/deployment.md,
// "Cloudflare Workers"). It goes through Wrangler's remote bindings, so it needs only `pnpm wrangler login`: no R2 API
// token, and no size limit (`wrangler r2 object put` stops at 300 MiB; files over 50 MiB go up as multipart uploads).
//
//   pnpm run upload-model                         # the recommended set: config, tokenizer, WASM q8, WebGPU fp16
//   pnpm run upload-model onnx/model_q4f16.onnx   # the given files, relative to models/<model id>/
//
// The bucket is the one bound as MODELS in wrangler.jsonc; the object key is the path below /models/. A file whose
// object already has the same size is skipped (delete the object first to replace it). With several Cloudflare
// accounts, set CLOUDFLARE_ACCOUNT_ID.
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { getPlatformProxy, unstable_readConfig } from "wrangler";

const MODEL_ID = "bardsai/eu-pii-anonimization-multilang-v3";
const ROOT = resolve(import.meta.dirname, "../..");
const LOCAL = join(ROOT, "models", MODEL_ID);
const RECOMMENDED = [
  "config.json",
  "tokenizer.json",
  "tokenizer_config.json",
  "onnx/model_ext_quantized.onnx",
  "onnx/model_ext_quantized.onnx_data",
  "onnx/model_ext_fp16.onnx",
  "onnx/model_ext_fp16.onnx_data",
];
// R2 wants equal-sized parts (except the last one); 50 MiB stays well under the Workers request size limit.
const PART = 50 * 1024 * 1024;
const mib = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`;

const args = process.argv.slice(2).filter((a) => a !== "--");
const files = args.length > 0 ? args : RECOMMENDED;
const missing = files.filter((f) => !existsSync(join(LOCAL, f)));
if (missing.length > 0) {
  console.error(`Not in models/${MODEL_ID}/: ${missing.join(", ")}. See \`pnpm run fetch-model --help\`.`);
  process.exit(1);
}

const config = unstable_readConfig({ config: join(ROOT, "wrangler.jsonc") });
const bucket = config.r2_buckets.find((b) => b.binding === "MODELS")?.bucket_name;
if (!bucket) {
  console.error("wrangler.jsonc has no R2 bucket bound as MODELS.");
  process.exit(1);
}

// A config with only the bucket, marked remote: the binding then reaches the real bucket instead of a local copy.
const dir = mkdtempSync(join(tmpdir(), "redact-upload-"));
const configPath = join(dir, "wrangler.json");
writeFileSync(
  configPath,
  JSON.stringify({
    name: "redact-upload-model",
    compatibility_date: config.compatibility_date,
    account_id: config.account_id,
    r2_buckets: [{ binding: "MODELS", bucket_name: bucket, remote: true }],
  }),
);

async function readRange(fh, offset, length) {
  const buf = Buffer.alloc(length);
  const { bytesRead } = await fh.read(buf, 0, length, offset);
  if (bytesRead !== length) throw new Error(`short read at byte ${offset}`);
  return buf;
}

async function upload(r2, file, key, size) {
  const fh = await open(file);
  try {
    if (size <= PART) {
      await r2.put(key, await readRange(fh, 0, size));
      return;
    }
    const multipart = await r2.createMultipartUpload(key);
    try {
      const parts = [];
      for (let n = 1, offset = 0; offset < size; n++, offset += PART) {
        const length = Math.min(PART, size - offset);
        parts.push(await multipart.uploadPart(n, await readRange(fh, offset, length)));
        console.log(`  ${key}: ${mib(offset + length)} / ${mib(size)}`);
      }
      await multipart.complete(parts);
    } catch (e) {
      await multipart.abort().catch(() => undefined);
      throw e;
    }
  } finally {
    await fh.close();
  }
}

const { env, dispose } = await getPlatformProxy({ configPath, remoteBindings: true });
try {
  for (const name of files) {
    const file = join(LOCAL, name);
    const key = `${MODEL_ID}/${name}`;
    const size = statSync(file).size;
    const existing = await env.MODELS.head(key);
    if (existing?.size === size) {
      console.log(`${key}: already in ${bucket} (${mib(size)}), skipped`);
      continue;
    }
    await upload(env.MODELS, file, key, size);
    const uploaded = await env.MODELS.head(key);
    if (uploaded?.size !== size) throw new Error(`${key}: ${uploaded?.size ?? "no"} bytes in ${bucket}, ${size} local`);
    console.log(`${key}: uploaded to ${bucket} (${mib(size)})`);
  }
} finally {
  await dispose();
  rmSync(dir, { recursive: true, force: true });
}
