import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { maxDraftBytes, readLimited, readSource, writeReviewedDirectory } from "./files.mjs";
import { hasVerifiedFiles, modelId, provisionModels, variantFiles } from "./models.mjs";
import { newRequest } from "./store.mjs";

const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self' blob: 'wasm-unsafe-eval'; connect-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; font-src 'self' data: blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
};
const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".mjs": "text/javascript",
  ".js": "text/javascript",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".png": "image/png",
  ".ttf": "font/ttf",
  ".txt": "text/plain",
};
const maxBody = 128 * 1024 * 1024;
const error = (status, message) => Object.assign(new Error(message), { status });

function json(res, status, body) {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    ...headers,
    "Content-Length": data.length,
    "Content-Type": "application/json; charset=utf-8",
  });
  res.end(data);
}

async function body(req) {
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json") throw error(415, "Send JSON.");
  if (Number(req.headers["content-length"]) > maxBody) throw error(413, "Request is too large.");
  let bytes;
  try {
    bytes = await readLimited(req, maxBody);
  } catch {
    throw error(413, "Request is too large or incomplete.");
  }
  try {
    const parsed = JSON.parse(bytes.toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch {
    throw error(400, "Invalid JSON object.");
  }
}

async function staticFile(req, res, path, root) {
  const real = await realpath(resolve(root, path)).catch(() => null);
  if (!real?.startsWith(root + sep)) throw error(404, "File not found.");
  const info = await stat(real);
  if (!info.isFile()) throw error(404, "File not found.");
  res.writeHead(200, {
    ...headers,
    "Content-Type": mime[extname(real)] ?? "application/octet-stream",
    "Content-Length": info.size,
  });
  if (req.method === "HEAD") return res.end();
  await pipeline(createReadStream(real), res);
}

/** Only paths already authorized for this invocation (or explicitly remembered in an earlier request) enter files. */
export async function startReview({
  uiDir,
  modelDir,
  setupModels,
  store,
  request,
  signal,
  mode,
  keepOpen = false,
  onApproved,
  outputName,
  outputDirectory,
}) {
  const root = await realpath(uiDir);
  let modelRoot = modelDir ? await realpath(modelDir) : undefined;
  const enabledVariants = new Set(modelRoot ? ["q8"] : []);
  const preparingModels = new Map();
  const cacheChecks = new Map();
  async function enableVariant(variant) {
    if (enabledVariants.has(variant)) return;
    if (!preparingModels.has(variant)) {
      const prepare = setupModels
        ? setupModels(variant)
        : provisionModels({ variant, directory: modelRoot, log: () => {}, signal });
      preparingModels.set(
        variant,
        prepare
          .then(realpath)
          .then((dir) => {
            modelRoot = dir;
            enabledVariants.add(variant);
          })
          .finally(() => preparingModels.delete(variant)),
      );
    }
    await preparingModels.get(variant);
  }
  async function variantReady(variant) {
    if (!modelRoot) return false;
    if (enabledVariants.has(variant)) return true;
    // A normal model probe may reuse an optional variant on disk. Only the paired settings action installs it.
    if (!preparingModels.has(variant)) {
      if (!cacheChecks.has(variant)) {
        const check = hasVerifiedFiles(modelRoot, variantFiles[variant], signal)
          .then((found) => {
            if (found) enabledVariants.add(variant);
          })
          .finally(() => cacheChecks.delete(variant));
        cacheChecks.set(variant, check);
      }
      await cacheChecks.get(variant);
    }
    // An explicit download may have started during the disk check. Wait for the whole verified variant.
    await preparingModels.get(variant);
    return enabledVariants.has(variant);
  }
  const pair = randomBytes(32).toString("base64url");
  const bearer = Buffer.from("Bearer " + pair);
  let draft = request;
  const saveArchive = mode === "prepare" && (!!outputDirectory || /\.zip$/i.test(outputName ?? ""));
  let archive;
  let publishing;
  let firstResult;
  let lastDashboardApproval;
  let origin;
  let ending = false;
  let resolveResult;
  let rejectResult;
  const result = new Promise((ok, fail) => {
    resolveResult = ok;
    rejectResult = fail;
  });
  result.catch(() => {});
  const finish = (err, value) => {
    if (ending) return;
    ending = true;
    if (err) rejectResult(err);
    else resolveResult(value);
  };
  const finishAfterResponse = (res, err, value) => {
    // A disconnected tab cannot undo a committed approval.
    const complete = () => finish(err, value);
    if (res.destroyed) complete();
    else {
      res.once("finish", complete);
      res.once("close", complete);
    }
  };
  const publicDraft = () => ({
    requestId: draft.requestId,
    mode,
    ...(mode === "prepare" ? { outputName, outputDirectory, keepOpen } : {}),
    savedRequestId: draft.savedRequestId,
    ...(draft.reply !== undefined ? { reply: draft.reply } : {}),
    dataDirectory: store.dataDirectory,
    question: draft.question,
    files: draft.files.map(({ id, name }) => ({ id, name })),
    missingSources: draft.missingSources ?? [],
    previousSources: draft.previousSources ?? [],
    predecessorId: draft.predecessorId,
    collection: draft.collection,
  });
  async function nextDraft(predecessorId) {
    const next = { ...newRequest(), files: [], question: "", missingSources: [] };
    if (!predecessorId) return next;
    const previous = store.get(predecessorId);
    next.predecessorId = previous.requestId;
    next.previousSources = previous.sources.map(({ id, format, sha256, review }) => ({ id, format, sha256, review }));
    if (previous.collectionId) next.collection = store.getCollection(previous.collectionId);
    let remaining = maxDraftBytes;
    for (const source of previous.sources) {
      if (source.path) {
        try {
          const file = await readSource(source.path, { id: source.id, remaining });
          remaining -= file.bytes.length;
          next.files.push(file);
          continue;
        } catch {
          /* The reviewer can reselect a moved or unavailable file. */
        }
      }
      next.missingSources.push(source.id);
    }
    return next;
  }
  async function api(req, res, path) {
    const supplied = Buffer.from(req.headers.authorization ?? "");
    if (supplied.length !== bearer.length || !timingSafeEqual(supplied, bearer))
      throw error(403, "Pair this tab with its launcher.");
    if (req.headers.origin && req.headers.origin !== origin) throw error(403, "Incorrect origin.");
    if (req.headers["sec-fetch-site"] === "cross-site") throw error(403, "Incorrect origin.");
    if (req.method !== "GET" && req.headers.origin !== origin) throw error(403, "Incorrect origin.");
    lastContact = performance.now();
    const method = req.method;
    if (method === "POST" && path === "/api/heartbeat") return json(res, 200, {});
    if (method === "GET" && path === "/api/draft") return json(res, 200, publicDraft());
    if (method === "POST" && path === "/api/model") {
      const { variant } = await body(req);
      if (variant !== "auto" && (typeof variant !== "string" || !Object.hasOwn(variantFiles, variant)))
        throw error(400, "Unknown model variant.");
      // Auto is a cache lookup. Selecting a particular GPU variant authorizes its installation.
      await enableVariant("q8");
      let selected = variant;
      if (selected === "auto") selected = (await variantReady("fp16")) ? "fp16" : "q8";
      await enableVariant(selected);
      return json(res, 200, { variant: selected });
    }
    if (method === "GET" && path.startsWith("/api/sources/")) {
      const file = draft.files.find((f) => f.id === path.slice("/api/sources/".length));
      if (!file?.bytes) throw error(404, "Source not found.");
      res.writeHead(200, {
        ...headers,
        "Content-Type": "application/octet-stream",
        "Content-Length": file.bytes.length,
      });
      return res.end(file.bytes);
    }
    if (method === "POST" && path === "/api/draft") {
      if (mode !== "dashboard") throw error(409, "This terminal invocation already has a draft.");
      const input = await body(req);
      const prior = draft;
      await enableVariant("q8");
      const fresh = await nextDraft(input.predecessorId);
      if (prior !== draft) throw error(409, "The active draft has changed.");
      draft = fresh;
      return json(res, 200, publicDraft());
    }
    if (method === "POST" && path === "/api/approve") {
      if (!modelRoot) throw error(409, "Prepare a request before approving its text.");
      const current = draft;
      const input = await body(req);
      if (ending || publishing || current !== draft || input.requestId !== draft.requestId)
        throw error(409, "The submitted preview belongs to a different draft.");
      if ((input.predecessorId ?? undefined) !== draft.predecessorId)
        throw error(409, "The draft predecessor has changed.");
      if (!Array.isArray(input.sources)) throw error(400, "Invalid source manifest.");
      if (
        mode === "prepare" &&
        saveArchive &&
        (!archive ||
          archive.requestId !== draft.requestId ||
          archive.sha256 !== input.archiveDigest ||
          !input.sources.length ||
          !input.sources.every((s) => s?.exported))
      )
        throw error(409, "Prepare the reviewed ZIP before approving.");
      const sources = input.sources.map((source) => {
        if (!source || typeof source !== "object") throw error(400, "Invalid source manifest.");
        const file = draft.files.find((f) => f.id === source.id);
        if (file && (file.sha256 !== source.sha256 || file.format !== source.format))
          throw error(409, "The reviewed source changed.");
        const { id, format, sha256 } = source;
        return {
          id,
          format,
          sha256,
          ...(source.exported ? { exported: source.exported } : {}),
          ...(input.rememberLocations === true && file?.path ? { path: file.path } : {}),
          ...(input.rememberLocations === true && source.review ? { review: source.review } : {}),
        };
      });
      const approved = store.save({ ...input, sources });
      const receipt = { requestId: approved.requestId, text: approved.text };
      if (mode === "prepare") {
        if (outputDirectory) receipt.outputDirectory = outputDirectory;
        const saved = saveArchive && !outputDirectory ? { ...receipt, archive: archive.bytes } : receipt;
        publishing = (async () => {
          if (outputDirectory) {
            try {
              await writeReviewedDirectory(outputDirectory, archive.bytes, approved, signal);
            } catch (cause) {
              throw new Error(
                `Could not save the reviewed directory: ${cause.message}. Restore reference: ${approved.requestId}.`,
              );
            }
          }
          if (keepOpen) await onApproved?.(saved, "prepare");
        })();
        try {
          await publishing;
        } catch (error) {
          finishAfterResponse(res, error);
          throw error;
        }
        if (keepOpen) {
          firstResult = receipt;
          // Drop the CLI inputs, archive and output destination before accepting another dashboard review.
          draft.files.length = 0;
          draft = { ...newRequest(), files: [], question: "", savedRequestId: approved.requestId };
          archive = undefined;
          publishing = undefined;
          mode = "dashboard";
          if (signal?.aborted) finishAfterResponse(res, null, firstResult);
        } else finishAfterResponse(res, null, saved);
      } else {
        draft.files = draft.files.map(({ bytes: _bytes, ...reference }) => reference);
        if (lastDashboardApproval !== approved.requestId) {
          lastDashboardApproval = approved.requestId;
          await onApproved?.(receipt, "dashboard");
        }
      }
      return json(res, 200, { requestId: approved.requestId });
    }
    // Browser downloads stay in the tab; explicit filesystem destinations send the reviewed archive to Node.
    if (
      method === "POST" &&
      path === `/api/archive/${draft.requestId}` &&
      mode === "prepare" &&
      saveArchive &&
      !ending &&
      !publishing
    ) {
      const current = draft;
      if (req.headers["content-type"] !== "application/zip") throw error(415, "Send a ZIP archive.");
      if (Number(req.headers["content-length"]) > maxDraftBytes) throw error(413, "The archive is too large.");
      const bytes = await readLimited(req, maxDraftBytes);
      if (current !== draft || ending || publishing) throw error(409, "The active draft has changed.");
      if (bytes.length < 22 || bytes.readUInt32LE(0) !== 0x04034b50) throw error(400, "Invalid or empty ZIP.");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      archive = { requestId: draft.requestId, bytes, sha256 };
      return json(res, 200, { sha256 });
    }
    if (method === "POST" && path === "/api/cancel") {
      await body(req);
      if (publishing) throw error(409, "The approved copies are being saved.");
      if (mode === "prepare") res.once("finish", () => finish(new Error("Review cancelled.")));
      else {
        draft = await nextDraft();
      }
      return json(res, 200, {});
    }
    if (method === "GET" && path === "/api/requests") return json(res, 200, store.requests());
    if (method === "GET" && path === "/api/collections") return json(res, 200, store.collections());
    if (method === "POST" && path === "/api/collections")
      return json(res, 200, store.collection((await body(req)).name));
    if (method === "POST" && path === "/api/restore") {
      const { requestId, reply } = await body(req);
      if (typeof reply !== "string") throw error(400, "A text reply is required.");
      return json(res, 200, store.restore(requestId, reply, { listUnknown: true }));
    }
    const idMatch = /^\/api\/(requests|collections)\/([^/]+)$/.exec(path);
    if (idMatch) {
      const [, kind, id] = idMatch;
      if (method === "GET" && kind === "collections") return json(res, 200, store.getCollection(id));
      if (method === "GET") {
        const { aliases: _aliases, sources, companion, ...record } = store.get(id);
        const exportedFiles = sources.flatMap((source) => (source.exported ? [source.exported.name] : []));
        if (companion) exportedFiles.push(companion.name);
        return json(res, 200, { ...record, exportedFiles });
      }
      if (method === "DELETE") {
        const removed = kind === "requests" ? store.forget(id) : store.deleteCollection(id);
        if (!removed) throw error(404, "No saved item has that ID.");
        return json(res, 200, {});
      }
    }
    const identity = /^\/api\/collections\/([^/]+)\/identities\/([^/]+)$/.exec(path);
    if (method === "PATCH" && identity) {
      const { canonical, variants, revision, note } = await body(req);
      return json(res, 200, store.editIdentity(identity[1], identity[2], { canonical, variants, note }, revision));
    }
    throw error(404, "Unknown API route.");
  }
  const server = createServer(async (req, res) => {
    try {
      if (req.headers.host !== new URL(origin).host || !req.url?.startsWith("/") || req.url.startsWith("//"))
        throw error(403, "Incorrect host.");
      const pathname = decodeURIComponent(new URL(req.url, origin).pathname);
      if (pathname.startsWith("/api/")) return await api(req, res, pathname);
      if (req.method !== "GET" && req.method !== "HEAD") throw error(405, "Read-only resource.");
      const prefix = "/models/" + modelId + "/";
      if (pathname.startsWith("/models/")) {
        const name = pathname.startsWith(prefix) && pathname.slice(prefix.length);
        const variant = Object.keys(variantFiles).find((v) => variantFiles[v].has(name));
        if (!variant || !(await variantReady(variant))) throw error(404, "Model variant unavailable.");
        return await staticFile(req, res, name, modelRoot);
      }
      const local = ["/", "/app", "/app/"].includes(pathname) ? "app/index.html" : pathname.slice(1);
      return await staticFile(req, res, local, root);
    } catch (e) {
      if (res.headersSent) return res.destroy();
      const status =
        e.status ??
        (e.code === "STALE_COLLECTION" || e.code === "REQUEST_CONFLICT" ? 409 : e.code === "NOT_FOUND" ? 404 : 400);
      json(res, status, { error: e.message, ...(e.code === "STALE_COLLECTION" ? { code: e.code } : {}) });
    }
  });
  await new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", fail);
      ok();
    });
  });
  origin = `http://127.0.0.1:${server.address().port}`;
  // performance.now() pauses while the computer sleeps, so waking up does not look like ten silent minutes.
  let lastContact = performance.now();
  // The tab sends a heartbeat every 15 seconds (at least once a minute in a background tab). Without one for 10 minutes,
  // the tab is gone: an unfinished review fails, and a dashboard or reply view simply stops.
  const abandoned = setInterval(() => {
    if (performance.now() - lastContact <= 10 * 60 * 1000 || publishing) return;
    if (mode === "prepare") finish(new Error("The review tab disconnected. No output was delivered."));
    else
      finish(
        firstResult ? null : Object.assign(new Error("The Redact tab was closed."), { code: "TAB_CLOSED" }),
        firstResult,
      );
  }, 30_000);
  // Only a running invocation holds the credential. Give long editing sessions a bounded lifetime.
  const expiry = setTimeout(
    () => finish(firstResult ? null : new Error("The review session expired. Open Redact again."), firstResult),
    8 * 60 * 60 * 1000,
  );
  const abort = () => {
    if (!publishing) finish(firstResult ? null : new Error("Review cancelled."), firstResult);
  };
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  server.on("error", (e) => finish(e));
  server.on("clientError", (_err, socket) => socket.destroy());
  return {
    url: origin + "/app/#" + pair,
    result,
    async close() {
      clearTimeout(expiry);
      clearInterval(abandoned);
      signal?.removeEventListener("abort", abort);
      server.closeAllConnections();
      await new Promise((ok) => server.close(ok));
      draft.files = [];
      archive = undefined;
    },
  };
}
