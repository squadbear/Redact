# Deployment

## Model files

```bash
npm run fetch-model                  # config + tokenizer + WASM q8 model (309 MB) into models/
npm run fetch-model -- --convert     # recommended: + fp32 source, WebGPU fp16 and external-data variants (needs `uv`)
```

`fetch-model` resumes interrupted downloads and checks the Hub's sha256. Run `npm run fetch-model -- --check` to
see what is deployed. Other flags: `--q4f16` (low-memory WebGPU variant) and `--fp32` (fp32 only, 1.2 GB, which
also works on WebGPU). See the header of `scripts/fetch-model.mjs`.

The worker picks the best deployed variant itself: on **WebGPU** `model_ext_fp16` → `model_fp16` → fp32, on
**WASM** `model_ext_quantized` → `model_quantized`. If WebGPU cannot load or run the model, it falls back to WASM.
You can override the backend, variant, batch size and idle unload in *Settings → Performance*.

## Serving the build

`npm run build` produces a static site in `dist/` (app, workers, `ort/` runtime, `pdfjs/` assets). The model is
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
Storage, so if you replace a model file under the same name, users must clear site data. `index.html` contains a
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
    try_files $uri /index.html;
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
		try_files {path} /index.html
		file_server
	}
}
```

**Cloudflare Workers**

Static assets on Workers are limited to 25 MiB per file, which rules out the model files and the ONNX runtime as
plain assets. [`wrangler.jsonc`](../wrangler.jsonc) and [`deploy/cloudflare/`](../deploy/cloudflare) take care of
it: a small Worker serves the model from an R2 bucket at `/models/` and the runtime from a gzipped copy, and
`dist/_headers` gives every other file the headers from the table above.

1. Enable R2 on the account and create the bucket once (its name is set in `wrangler.jsonc`):
   `npx wrangler r2 bucket create redact-models`
2. Upload the model files. The object key is the path below `/models/`:

   ```bash
   M=bardsai/eu-pii-anonimization-multilang-v3
   for f in config.json tokenizer.json tokenizer_config.json onnx/model_ext_quantized.onnx onnx/model_ext_quantized.onnx_data; do
     npx wrangler r2 object put "redact-models/$M/$f" --file "models/$M/$f" --remote
   done
   ```

   Wrangler uploads files up to 315 MB. The WebGPU variant (`onnx/model_ext_fp16.onnx` and its 587 MiB `_data`
   file) is larger: upload it with [rclone](https://developers.cloudflare.com/r2/examples/rclone/) or another S3
   client. Until then every browser uses the WASM variant.
3. Deploy with `npm run build && npx wrangler deploy`. For Workers Builds (deploys from Git) set the build command
   to `npm run build` and the deploy command to `npx wrangler deploy`.

`npm run preview` serves `dist/` locally with the right headers and the local `models/`.
