#!/usr/bin/env node
import { spawnSync } from "node:child_process";
// Downloads bardsai/eu-pii-anonimization-multilang-v3 from the Hugging Face Hub into models/ (served at /models/ by
// Vite; deploy the same tree next to the built app), and optionally builds the browser-optimized variants.
//
//   node scripts/fetch-model.mjs                    # config + tokenizer + onnx/model_quantized.onnx (WASM q8, 309 MB)
//   node scripts/fetch-model.mjs --convert          # + WebGPU fp16 and the external-data variants (needs `uv`)
//   node scripts/fetch-model.mjs --convert --q4f16  # + q4f16 (low-memory WebGPU option)
//   node scripts/fetch-model.mjs --check            # print what is deployed and what the Hub has; download nothing
//   options: --out=<dir> (default <repo>/models), --revision=<git rev> (default main), --no-verify (skip sha256),
//            --only=<file,file> (e.g. --only=config.json,tokenizer.json)
//
// Downloads resume from `<file>.part` (HTTP Range) and are skipped when the local file already has the Hub's size.
// LFS files are verified against the Hub's sha256 (x-linked-etag).
//
// The app does not load the full-precision model (onnx/model.onnx, 1.2 GB). It is only the source of the fp16
// conversion: --convert downloads it when onnx/model_fp16.onnx has to be built and removes it again afterwards.
// (The benchmarks in bench/infer compare against it: --only=onnx/model.onnx fetches it for them.)
//
// --convert runs the converters in bench/infer/tools with uv (pinned versions as used for the research numbers):
//   uv run --no-project --python 3.12 --with onnx==1.23.2 --with onnxconverter-common==1.16.0 \
//       --with onnxruntime==1.32.0 python -I bench/infer/tools/convert_fp16.py  onnx/model.onnx      onnx/model_fp16.onnx
//   ... python -I bench/infer/tools/to_external_data.py onnx/model_fp16.onnx      onnx/model_ext_fp16.onnx
//   ... python -I bench/infer/tools/to_external_data.py onnx/model_quantized.onnx onnx/model_ext_quantized.onnx
//   ... python -I bench/infer/tools/quant_nbits.py     onnx/model_fp16.onnx      onnx/model_q4f16.onnx --bits 4 --block 32 --gather
// (fp16 keeps the rotary-embedding subgraph in fp32 and float32 I/O; external data cuts the browser load peak:
//  WebGPU fp16 renderer 4.2 -> 3.1 GB, WASM q8 2.55 -> 1.7 GB.)
import { createHash } from "node:crypto";
import {
  chmodSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

const REPO = "bardsai/eu-pii-anonimization-multilang-v3";
const ROOT = resolve(import.meta.dirname, "..");
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? true];
  }),
);
if (args.help || args.h) {
  console.log(
    "usage: node scripts/fetch-model.mjs [--convert] [--q4f16] [--check] [--out=dir] [--revision=main] [--no-verify]",
  );
  process.exit(0);
}
const OUT = resolve(typeof args.out === "string" ? args.out : join(ROOT, "models"), REPO);
const REV = typeof args.revision === "string" ? args.revision : "main";
const VERIFY = !args["no-verify"];
const BASE = `https://huggingface.co/${REPO}/resolve/${REV}/`;
const MB = (n) => `${(n / 2 ** 20).toFixed(1)} MB`;

let FILES = ["config.json", "tokenizer.json", "tokenizer_config.json", "onnx/model_quantized.onnx"];
if (typeof args.only === "string") FILES = args.only.split(",");

/** Size and sha256 the Hub advertises for a file (HEAD without following the LFS redirect). */
async function remoteInfo(file) {
  const r = await fetch(BASE + file, { method: "HEAD", redirect: "manual" });
  if (r.status === 404) return null;
  if (r.status >= 400) throw new Error(`HEAD ${file}: HTTP ${r.status}`);
  const linkedSize = r.headers.get("x-linked-size");
  const linkedEtag = (r.headers.get("x-linked-etag") ?? "").replace(/"/g, "");
  let size = linkedSize ? Number(linkedSize) : Number(r.headers.get("content-length") ?? NaN);
  if (!Number.isFinite(size) || (r.status >= 300 && !linkedSize)) {
    const f = await fetch(BASE + file, { method: "HEAD" });
    size = Number(f.headers.get("content-length") ?? NaN);
  }
  return { size, sha256: /^[0-9a-f]{64}$/.test(linkedEtag) ? linkedEtag : null };
}

function sha256File(path) {
  return new Promise((res, rej) => {
    const h = createHash("sha256");
    createReadStream(path)
      .on("data", (d) => h.update(d))
      .on("end", () => res(h.digest("hex")))
      .on("error", rej);
  });
}

async function download(file, expectedSize) {
  const dest = join(OUT, file);
  const part = `${dest}.part`;
  mkdirSync(dirname(dest), { recursive: true });
  for (let attempt = 1; ; attempt++) {
    const have = existsSync(part) ? statSync(part).size : 0;
    const headers = have > 0 ? { Range: `bytes=${have}-` } : {};
    try {
      const r = await fetch(BASE + file, { headers });
      if (r.status === 416) break; // part already complete
      if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
      const resumed = r.status === 206;
      const out = createWriteStream(part, { flags: resumed ? "a" : "w" });
      let got = resumed ? have : 0;
      let last = 0;
      for await (const chunk of r.body) {
        if (!out.write(chunk)) await new Promise((ok) => out.once("drain", ok));
        got += chunk.byteLength;
        if (Date.now() - last > 1000) {
          last = Date.now();
          process.stderr.write(
            `\r  ${file}: ${MB(got)} / ${Number.isFinite(expectedSize) ? MB(expectedSize) : "?"}   `,
          );
        }
      }
      await new Promise((ok, fail) => out.end((e) => (e ? fail(e) : ok())));
      process.stderr.write("\n");
      break;
    } catch (e) {
      if (attempt >= 4) throw new Error(`download of ${file} failed: ${e.message}`);
      console.warn(`  ${file}: ${e.message}; retrying (${attempt}/3)...`);
      await new Promise((ok) => setTimeout(ok, 2000 * attempt));
    }
  }
  const size = statSync(part).size;
  if (Number.isFinite(expectedSize) && size !== expectedSize)
    throw new Error(`${file}: got ${size} bytes, expected ${expectedSize} (rerun to resume)`);
  renameSync(part, dest);
}

async function fetchAll(files) {
  for (const file of files) {
    const dest = join(OUT, file);
    const remote = await remoteInfo(file);
    if (!remote) {
      console.log(`  ${file}: not on the Hub (skipped)`);
      continue;
    }
    const local = existsSync(dest) ? statSync(dest).size : -1;
    if (local === remote.size) {
      console.log(`  ${file}: up to date (${MB(local)})`);
    } else if (args.check) {
      console.log(`  ${file}: ${local < 0 ? "missing" : `size differs (${local} vs ${remote.size})`}`);
      continue;
    } else {
      console.log(`  ${file}: downloading ${MB(remote.size)}`);
      await download(file, remote.size);
    }
    if (VERIFY && !args.check) {
      const sum = await sha256File(dest);
      const ok = remote.sha256 ? (sum === remote.sha256 ? "verified" : "MISMATCH") : "no hub checksum";
      console.log(`    sha256 ${sum} (${ok})`);
      if (ok === "MISMATCH")
        throw new Error(`${file}: sha256 does not match the Hub (${remote.sha256}); delete it and rerun`);
    }
  }
}

function uv(script, ...scriptArgs) {
  const cmd = [
    "run",
    "--no-project",
    "--python",
    "3.12",
    "--with",
    "onnx==1.23.2",
    "--with",
    "onnxconverter-common==1.16.0",
    "--with",
    "onnxruntime==1.32.0",
    "python",
    "-I",
    join(ROOT, "bench/infer/tools", script),
    ...scriptArgs,
  ];
  console.log(`  $ uv ${cmd.join(" ")}`);
  const r = spawnSync("uv", cmd, { stdio: "inherit", cwd: OUT });
  if (r.error) throw new Error(`uv not runnable (${r.error.message}); install it from https://docs.astral.sh/uv/`);
  if (r.status !== 0) throw new Error(`${script} failed with exit code ${r.status}`);
}

async function convert() {
  const p = (f) => join(OUT, "onnx", f);
  console.log("Converting (needs ~6 GB RAM for the fp16 step)...");
  if (!existsSync(p("model_fp16.onnx"))) {
    // fp16 is built from the full-precision model. A copy downloaded for this step is removed once it has been used.
    const downloaded = !existsSync(p("model.onnx"));
    if (downloaded) await fetchAll(["onnx/model.onnx"]);
    if (!existsSync(p("model.onnx"))) throw new Error("onnx/model.onnx is needed for the fp16 conversion");
    uv("convert_fp16.py", p("model.onnx"), p("model_fp16.onnx"));
    if (downloaded) rmSync(p("model.onnx"));
  }
  if (!existsSync(p("model_ext_fp16.onnx")) || !existsSync(p("model_ext_fp16.onnx_data")))
    uv("to_external_data.py", p("model_fp16.onnx"), p("model_ext_fp16.onnx"));
  if (!existsSync(p("model_ext_quantized.onnx")) || !existsSync(p("model_ext_quantized.onnx_data")))
    uv("to_external_data.py", p("model_quantized.onnx"), p("model_ext_quantized.onnx"));
  if (args.q4f16 && !existsSync(p("model_q4f16.onnx")))
    uv("quant_nbits.py", p("model_fp16.onnx"), p("model_q4f16.onnx"), "--bits", "4", "--block", "32", "--gather");
  // onnx.save writes external data as 0600: a web server running as another user could not read it.
  for (const f of readdirSync(join(OUT, "onnx")))
    if (/\.onnx(_data)?$/.test(f)) {
      try {
        chmodSync(p(f), 0o644);
      } catch {
        /* symlink / not ours */
      }
    }
}

function summary() {
  const has = (f) => existsSync(join(OUT, f));
  const size = (f) => (has(f) ? statSync(join(OUT, f)).size : 0);
  const base = ["config.json", "tokenizer.json", "tokenizer_config.json"].every(has);
  const variants = [
    ["WebGPU fp16 (default)", "onnx/model_ext_fp16.onnx", "onnx/model_ext_fp16.onnx_data"],
    ["WebGPU fp16 (single file)", "onnx/model_fp16.onnx"],
    ["WebGPU q4f16 (low memory)", "onnx/model_q4f16.onnx"],
    ["WASM q8 (default fallback)", "onnx/model_ext_quantized.onnx", "onnx/model_ext_quantized.onnx_data"],
    ["WASM q8 (single file)", "onnx/model_quantized.onnx"],
  ];
  console.log(`\nDeployable variants in ${OUT}${base ? "" : "  (config/tokenizer MISSING: nothing is deployable)"}:`);
  for (const [name, ...files] of variants) {
    const ok = base && files.every(has);
    console.log(
      `  ${ok ? "yes" : " no"}  ${name.padEnd(27)} ${ok ? MB(files.reduce((a, f) => a + size(f), 0)) : files.filter((f) => !has(f)).join(", ") + " missing"}`,
    );
  }
  const gpuOk = base && files2(has, "fp16");
  const wasmOk = base && files2(has, "quantized");
  console.log(
    `\nWebGPU: ${gpuOk ? "ready" : "not available (run with --convert)"}; WASM fallback: ${wasmOk ? "ready" : "not available"}.`,
  );
  console.log("The app picks external-data files first, then single files (src/workers/inference-plan.ts).");
  if (has("onnx/model.onnx"))
    console.log(
      `onnx/model.onnx (${MB(size("onnx/model.onnx"))}) is the full-precision model: the app does not load it, so it need not be deployed.`,
    );
}
function files2(has, suffix) {
  return (
    (has(`onnx/model_ext_${suffix}.onnx`) && has(`onnx/model_ext_${suffix}.onnx_data`)) ||
    has(`onnx/model_${suffix}.onnx`)
  );
}

try {
  console.log(`Model: ${REPO}@${REV} -> ${OUT}`);
  await fetchAll(FILES);
  if (args.convert && !args.check) await convert();
  summary();
} catch (e) {
  console.error(`\nerror: ${e.message}`);
  process.exit(1);
}
