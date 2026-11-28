// Response headers shared by worker.js (the responses it builds) and prepare.mjs (dist/_headers, for static assets).

/** Cross-origin isolation, needed on every response for multi-threaded WASM. */
export const ISOLATION_HEADERS = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
};

/** For files whose content never changes under the same URL: hashed build assets and model files. */
export const IMMUTABLE = "public, max-age=31536000, immutable";
