# Deployment

## Model files

```bash
pnpm run fetch-model                 # config + tokenizer + WASM q8 model (309 MB) into models/
pnpm run fetch-model --convert       # recommended: + WebGPU fp16 and external-data variants (needs `uv`)
```

`fetch-model` resumes interrupted downloads and checks the Hub's sha256. Run `pnpm run fetch-model --check` to
see what is deployed. `--convert` builds fp16 from the full-precision model (1.2 GB): it downloads that file and
removes it again afterwards, because the app does not use it. Add `--q4f16` for the low-memory WebGPU variant. See
the header of `scripts/fetch-model.mjs`.

The worker picks the best deployed variant itself: on **WebGPU** `model_ext_fp16` → `model_fp16`, on **WASM**
`model_ext_quantized` → `model_quantized`. WebGPU needs an adapter with `shader-f16`; without one, or if WebGPU
cannot load or run the model, the worker falls back to WASM.
You can override the backend, variant, batch size and idle unload in *Settings → Performance*.

## Serving the build

`pnpm run build` produces a static site in `dist/`. The homepage is at `/`, the guides are under `/guides/` and the
workspace is at `/app/`. Each public page has its own HTML file and appears in the generated `sitemap.xml`. The
workspace, workers, `ort/` runtime and `pdfjs/` assets ship together. The model is
**not** part of the build: deploy `models/bardsai/eu-pii-anonimization-multilang-v3/` so that it is served at
`/models/bardsai/eu-pii-anonimization-multilang-v3/`. Only `config.json`, `tokenizer*.json` and the `onnx/` variants
you want to offer are needed. The recommended set is `model_ext_fp16.onnx(+_data)` and
`model_ext_quantized.onnx(+_data)`, about 0.9 GB.

Requirements for the server:

| Requirement | Why |
|---|---|
| `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` on **every** response | `crossOriginIsolated` is needed for SharedArrayBuffer, i.e. multi-threaded WASM inference |
| `Cross-Origin-Resource-Policy: same-origin` (or `cross-origin` plus CORS if the models live on another origin) | Subresources must opt in under COEP |
| **HTTPS** (except `localhost`) | WebGPU and cross-origin isolation only work in secure contexts |
| Serve at the **origin root** | `/models/`, `/ort/` and `/pdfjs/` are absolute paths |
| `HEAD` requests and `Content-Length` on `/models/` | The worker probes which variants exist and shows download progress |
| MIME types: `.mjs` → `text/javascript`, `.wasm` → `application/wasm` | Module workers and streaming WASM compilation |
| Model files readable by the server user (`chmod 644 *.onnx_data`) | `onnx.save` writes external data as `0600` |
| `repository` in `package.json`, or `VITE_SOURCE_URL` at build time (optional) | *Settings → About* links to the source of the build; without it the row says the source location is unknown |

Long cache lifetimes are safe for `/assets/` (content-hashed) and `/models/`. Browsers also keep the model in Cache
Storage, so if you replace a model file under the same name, users must clear site data. `app/index.html` contains a
small inline script (theme before first paint), so a strict CSP needs its hash.

**nginx**

```nginx
# /etc/nginx/snippets/redact-headers.conf. Repeated in every location: add_header in a location drops inherited ones.
add_header Cross-Origin-Opener-Policy "same-origin" always;
add_header Cross-Origin-Embedder-Policy "require-corp" always;
add_header Cross-Origin-Resource-Policy "same-origin" always;
add_header X-Content-Type-Options "nosniff" always;
```

```nginx
server {
  listen 443 ssl;
  http2 on;
  server_name redact.example.com;
  root /srv/redact/dist;

  include mime.types;
  types { text/javascript mjs; application/wasm wasm; application/octet-stream onnx onnx_data; }
  gzip on;
  gzip_types text/javascript application/javascript application/json text/css application/wasm;

  location /models/ {
    alias /srv/redact/models/;
    include snippets/redact-headers.conf;
    add_header Cache-Control "public, max-age=31536000, immutable" always;
  }
  location /assets/ {
    include snippets/redact-headers.conf;
    add_header Cache-Control "public, max-age=31536000, immutable" always;
  }
  location / {
    include snippets/redact-headers.conf;
    add_header Cache-Control "no-cache" always;
    try_files $uri $uri/ =404;
  }
}
```

**Caddy**

```caddy
redact.example.com {
	header {
		Cross-Origin-Opener-Policy "same-origin"
		Cross-Origin-Embedder-Policy "require-corp"
		Cross-Origin-Resource-Policy "same-origin"
		X-Content-Type-Options "nosniff"
	}
	encode zstd gzip
	handle_path /models/* {
		root * /srv/redact/models
		header Cache-Control "public, max-age=31536000, immutable"
		file_server
	}
	handle {
		root * /srv/redact/dist
		@hashed path /assets/*
		header @hashed Cache-Control "public, max-age=31536000, immutable"
		file_server
	}
}
```

**Cloudflare Workers**

Static assets on Workers are limited to 25 MiB per file, which rules out the model files and the ONNX runtime as
plain assets. [`wrangler.jsonc`](../wrangler.jsonc) and [`deploy/cloudflare/`](../deploy/cloudflare) take care of
it: a small Worker serves the model from an R2 bucket at `/models/` and the runtime from a gzipped copy, and
`dist/_headers` gives every other file the headers from the table above.

1. Enable R2 on the account, sign in, and create the bucket once (its name is set in `wrangler.jsonc`):

   ```bash
   pnpm wrangler login
   pnpm wrangler r2 bucket create redact-models
   ```

2. Upload the model files from `models/` (see [Model files](#model-files)):

   ```bash
   pnpm run upload-model                         # recommended set: config, tokenizer, WASM q8 and WebGPU fp16 (0.9 GB)
   pnpm run upload-model onnx/model_q4f16.onnx   # more files, as paths below models/bardsai/eu-pii-anonimization-multilang-v3/
   ```

   [`upload-model`](../deploy/cloudflare/upload-model.mjs) uses the Wrangler login, so it needs no R2 API token, and
   it handles files of any size. That matters because `wrangler r2 object put` stops at 300 MiB, below the 587 MiB
   `_data` file of the WebGPU variant: the script goes through Wrangler's remote bindings instead and sends files over
   50 MiB as multipart uploads. The object key is the path below `/models/`. A file whose object already has the same
   size is skipped, so an interrupted run can simply be repeated; to replace a file, delete its object first with
   `pnpm wrangler r2 object delete "redact-models/<key>" --remote`. With several Cloudflare accounts, set
   `CLOUDFLARE_ACCOUNT_ID`. An S3 client such as [rclone](https://developers.cloudflare.com/r2/examples/rclone/)
   with an R2 API token works as well.

   A variant that is not in the bucket is not offered: the app falls back and its model status says so, e.g.
   *Fell back: webgpu fp16 model files are not deployed*. To check a file, `curl -I` its URL under `/models/` on your
   host; it must answer `200` with a `Content-Length`.
3. Deploy with `pnpm run build && pnpm wrangler deploy`. For Workers Builds (deploys from Git) set the build command
   to `pnpm run build` and the deploy command to `pnpm wrangler deploy`.

`pnpm run preview` serves `dist/` locally with the right headers and the local `models/`.
