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

/** Metadata for the static agent documentation. Guide mirrors share their HTML page's canonical URL. */
export function agentDocumentHeaders(path) {
  if (path === "/llms.txt") return { "Content-Type": "text/plain; charset=utf-8" };
  const links = ['</llms.txt>; rel="describedby"'];
  if (path.endsWith("/index.md")) {
    const guide = path.slice(0, path.lastIndexOf("/") + 1);
    links.push(`<https://redact.squadbear.com${guide}>; rel="canonical"`);
  }
  return { "Content-Type": "text/markdown; charset=utf-8", Link: links.join(", ") };
}
