// Cloudflare Worker in front of the static build (docs/deployment.md, "Cloudflare Workers").
//
// Workers static assets are limited to 25 MiB per file, so two things cannot be plain assets:
//  - the model files: served from the R2 bucket bound as MODELS, under /models/
//  - the ONNX runtime WASM: prepare.mjs stores it gzipped, and it is sent as it is with Content-Encoding
// wrangler.jsonc routes only /models/* and /ort/* here. Every other path is served as a static asset without running
// the Worker, with the headers from dist/_headers (which do not apply to the responses below).

import { IMMUTABLE, ISOLATION_HEADERS } from "./headers.js";

export default {
  async fetch(request, env) {
    if (request.method !== "GET" && request.method !== "HEAD") return respond(null, 405, { Allow: "GET, HEAD" });
    const url = new URL(request.url);
    return url.pathname.startsWith("/models/") ? model(request, env, url) : runtime(request, env, url);
  },
};

/**
 * A model file from R2. The key is the path below /models/. A missing file has to be a real 404, and HEAD has to
 * carry Content-Length: the app probes with HEAD which model variants are deployed.
 */
async function model(request, env, url) {
  const key = url.pathname.slice("/models/".length);
  const head = request.method === "HEAD";
  const object = head ? await env.MODELS.head(key) : await env.MODELS.get(key);
  if (!object) return respond(null, 404);
  return respond(head ? null : object.body, 200, {
    "Content-Type": key.endsWith(".json") ? "application/json" : "application/octet-stream",
    "Content-Length": String(object.size),
    ETag: object.httpEtag,
    "Cache-Control": IMMUTABLE,
  });
}

/** A file under /ort/. A .wasm file exists only as the .wasm.gz that prepare.mjs wrote; every browser accepts gzip. */
async function runtime(request, env, url) {
  const gzipped = url.pathname.endsWith(".wasm");
  if (gzipped) url.pathname += ".gz";
  const asset = await env.ASSETS.fetch(new Request(url, request));
  const headers = new Headers(asset.headers);
  for (const [name, value] of Object.entries(ISOLATION_HEADERS)) headers.set(name, value);
  if (gzipped && asset.ok) {
    headers.set("Content-Type", "application/wasm");
    headers.set("Content-Encoding", "gzip");
  }
  // encodeBody "manual": the body is already compressed and must not be compressed again.
  return new Response(asset.body, { status: asset.status, headers, encodeBody: gzipped ? "manual" : "automatic" });
}

function respond(body, status, headers = {}) {
  return new Response(body, { status, headers: { ...ISOLATION_HEADERS, ...headers } });
}
