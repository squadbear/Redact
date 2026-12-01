import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { zipSync } from "fflate";
import { readSource, writeNewFile, writeReviewedDirectory } from "../src/files.mjs";
import { modelId, variantFiles } from "../src/models.mjs";
import { startReview } from "../src/server.mjs";
import { newRequest, openStore } from "../src/store.mjs";

async function fixture(t, mode = "prepare", options = {}) {
  const base = await mkdtemp(join(tmpdir(), "redact-transport-"));
  const store = openStore(join(base, "private"));
  let server;
  t.after(async () => {
    await server?.close();
    store.close();
    await rm(base, { recursive: true, force: true });
  });
  const uiDir = join(base, "ui");
  await mkdir(uiDir);
  const filePath = join(base, "Private name.md");
  await writeFile(filePath, "Original Alice");
  const file = await readSource(filePath);
  const request = { ...newRequest(), question: "", files: [file] };
  const controller = new AbortController();
  server = await startReview({ uiDir, modelDir: base, store, request, mode, signal: controller.signal, ...options });
  const url = new URL(server.url);
  const headers = {
    Authorization: "Bearer " + url.hash.slice(1),
    Origin: url.origin,
    "Content-Type": "application/json",
  };
  const call = (path, val, method = val === undefined ? "GET" : "POST") =>
    fetch(url.origin + path, { method, headers, body: val === undefined ? undefined : JSON.stringify(val) });
  return { base, store, file, request, server, controller, url, call, headers };
}

function makeApproval(draft, file) {
  const token = "[PERSON_NAME_1]";
  return {
    requestId: draft.requestId,
    text: `## Source 1\r\n**${token}**\n`,
    aliases: { [token]: "Alice" },
    identities: [],
    sources: [{ id: file.id, sha256: file.sha256, format: "md", path: "/invented/from/client.md" }],
  };
}

test("paired review commits the approved bytes, strips unremembered paths and keeps sources fixed", async (t) => {
  const { request, file, server, store, url, call, headers } = await fixture(t);
  await writeFile(file.path, "Changed on disk");
  const input = await call("/api/sources/" + file.id);
  assert.equal(input.headers.get("cache-control"), "no-store");
  assert.equal(await input.text(), "Original Alice");
  assert.equal((await fetch(url.origin + "/api/draft")).status, 403);
  assert.equal(
    (await fetch(url.origin + "/api/draft", { headers: { ...headers, origin: "https://example.org" } })).status,
    403,
  );
  const wrongHost = await new Promise((ok, fail) => {
    get(url.origin + "/api/draft", { headers: { ...headers, host: "example.org" } }, (response) => {
      response.resume();
      ok(response.statusCode);
    }).on("error", fail);
  });
  assert.equal(wrongHost, 403);
  const payload = makeApproval(request, file);
  assert.equal((await call("/api/approve", { ...payload, requestId: "r_wrongID" })).status, 409);
  assert.equal(
    (await call("/api/approve", { ...payload, sources: [{ ...payload.sources[0], sha256: "0".repeat(64) }] })).status,
    409,
  );
  assert.equal(store.requests().length, 0);
  assert.equal((await call("/api/approve", payload)).status, 200);
  assert.deepEqual(await server.result, { requestId: request.requestId, text: payload.text });
  assert.equal(store.get(request.requestId).sources[0].path, undefined);
  assert.equal(store.restore(request.requestId, payload.text).text, "## Source 1\r\n**Alice**\n");
});

test("dashboard remembers authorized file references, retries approvals and rereads a changed source on review again", async (t) => {
  const { request, file, store, call } = await fixture(t, "dashboard");
  const payload = { ...makeApproval(request, file), rememberLocations: true };
  assert.equal((await call("/api/approve", payload)).status, 200);
  assert.equal((await call("/api/approve", payload)).status, 200);
  const reply = Object.keys(payload.aliases)[0] + " sees [FOREIGN_PERSON_NAME_4] and [FOREIGN_PERSON_NAME_4].";
  const restored = await (await call("/api/restore", { requestId: request.requestId, reply })).json();
  assert.equal(restored.unmapped, 2);
  assert.deepEqual(restored.unknownTokens, ["[FOREIGN_PERSON_NAME_4]"]);
  assert.equal(store.get(request.requestId).sources[0].path, file.path);
  assert.equal((await call("/api/sources/" + file.id)).status, 404);
  await writeFile(file.path, "A newer version");
  const reopened = await (await call("/api/draft", { predecessorId: request.requestId })).json();
  assert.equal(reopened.predecessorId, request.requestId);
  assert.notEqual(reopened.requestId, request.requestId);
  assert.equal(await (await call("/api/sources/" + file.id)).text(), "A newer version");
  await rm(file.path);
  const missing = await (await call("/api/draft", { predecessorId: request.requestId })).json();
  assert.deepEqual(missing.missingSources, [file.id]);
  assert.equal(missing.files.length, 0);
});

test("cancel releases a prepare invocation without saving a request", async (t) => {
  const { server, call, store } = await fixture(t);
  assert.equal((await call("/api/cancel", {})).status, 200);
  await assert.rejects(server.result, /cancelled/);
  assert.equal(store.requests().length, 0);
});

test("keep-open hands off files once and restores replies in the same paired dashboard", async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "redact-keep-open-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const outputDirectory = join(parent, "reviewed");
  const notifications = [];
  const { request, file, url, headers, call, server, controller } = await fixture(t, "prepare", {
    keepOpen: true,
    outputName: "reviewed",
    outputDirectory,
    async onApproved(receipt, mode) {
      if (mode === "prepare") assert.deepEqual(await readdir(outputDirectory), ["Source-01.md"]);
      notifications.push({ mode, id: receipt.requestId });
    },
  });
  const input = makeApproval(request, file);
  const copy = Buffer.from(input.text, "utf8");
  const bytes = Buffer.from(zipSync({ "Source-01.md": copy }));
  const hash = (data) => createHash("sha256").update(data).digest("hex");
  input.sources[0].exported = { name: "Source-01.md", sha256: hash(copy) };
  input.archiveDigest = hash(bytes);
  assert.equal((await (await call("/api/draft")).json()).keepOpen, true);
  assert.equal(
    (
      await fetch(url.origin + "/api/archive/" + request.requestId, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/zip" },
        body: bytes,
      })
    ).status,
    200,
  );
  assert.equal((await call("/api/approve", input)).status, 200);
  const dashboard = await (await call("/api/draft")).json();
  assert.equal(dashboard.mode, "dashboard");
  assert.equal(dashboard.savedRequestId, request.requestId);
  assert.equal(dashboard.outputDirectory, undefined);
  assert.equal(dashboard.outputName, undefined);
  assert.equal((await call("/api/sources/" + file.id)).status, 404);
  assert.equal((await call("/api/approve", input)).status, 409);
  const reply = await (
    await call("/api/restore", { requestId: request.requestId, reply: Object.keys(input.aliases)[0] })
  ).json();
  assert.equal(reply.text, "Alice");

  const next = await (await call("/api/draft", {})).json();
  assert.equal(next.savedRequestId, undefined);
  const later = makeApproval(next, file);
  assert.equal((await call("/api/approve", later)).status, 200);
  assert.equal((await call("/api/approve", later)).status, 200);
  assert.deepEqual(notifications, [
    { mode: "prepare", id: request.requestId },
    { mode: "dashboard", id: next.requestId },
  ]);
  assert.deepEqual(await readFile(join(outputDirectory, "Source-01.md")), copy);
  controller.abort();
  assert.deepEqual(await server.result, { requestId: request.requestId, text: input.text, outputDirectory });
});

test("a paired dashboard draft prepares the baseline once and can recover an interrupted download", async (t) => {
  let attempts = 0;
  const { call, url } = await fixture(t, "dashboard", {
    modelDir: undefined,
    async setupModels() {
      if (++attempts === 1) throw new Error("Interrupted model setup.");
      return tmpdir();
    },
  });
  const modelURL = url.origin + "/models/bardsai/eu-pii-anonimization-multilang-v3/config.json";
  assert.equal((await fetch(modelURL)).status, 404);
  assert.equal((await fetch(url.origin + "/api/draft", { method: "POST" })).status, 403);
  assert.equal(attempts, 0);
  assert.equal((await call("/api/draft", {})).status, 400);
  assert.equal((await call("/api/draft", {})).status, 200);
  assert.equal((await call("/api/draft", {})).status, 200);
  assert.equal(attempts, 2);
});

test("Auto reuses a complete verified fp16 install without provisioning and accepts CPU on a cold cache", async (t) => {
  const names = [...variantFiles.fp16.keys()];
  const contents = [Buffer.from("graph"), Buffer.from("weights")];
  const pins = names.map((name, i) => [
    name,
    [contents[i].length, createHash("sha256").update(contents[i]).digest("hex")],
  ]);
  t.mock.method(variantFiles.fp16, Symbol.iterator, () => pins[Symbol.iterator]());
  const { call, url, base } = await fixture(t, "prepare", {
    setupModels() {
      throw new Error("Auto attempted to download GPU weights");
    },
  });
  const automatic = async () => (await call("/api/model", { variant: "auto" })).json();
  const graph = url.origin + "/models/" + modelId + "/" + names[0];
  assert.deepEqual(await automatic(), { variant: "q8" });
  await mkdir(join(base, "onnx"));
  await writeFile(join(base, names[0]), contents[0]);
  assert.equal((await fetch(graph, { method: "HEAD" })).status, 404);
  await writeFile(join(base, names[1]), Buffer.alloc(contents[1].length, 0));
  assert.deepEqual(await automatic(), { variant: "q8" });
  await writeFile(join(base, names[1]), contents[1]);
  assert.equal((await fetch(graph, { method: "HEAD" })).status, 200);
  assert.deepEqual(await automatic(), { variant: "fp16" });
});

test("GPU weights become available only after paired provisioning succeeds", async (t) => {
  const variants = [];
  const started = Promise.withResolvers();
  const download = Promise.withResolvers();
  const { call, url, base } = await fixture(t, "dashboard", {
    async setupModels(variant) {
      variants.push(variant);
      if (variants.length === 1) throw new Error("Interrupted optional model download.");
      started.resolve();
      await download.promise;
      return base;
    },
  });
  await mkdir(join(base, "onnx"));
  await writeFile(join(base, "onnx/model_q4f16.onnx"), "verified by setupModels");
  const weights = url.origin + "/models/bardsai/eu-pii-anonimization-multilang-v3/onnx/model_q4f16.onnx";
  assert.equal((await fetch(weights, { method: "HEAD" })).status, 404);
  assert.equal((await fetch(url.origin + "/api/model", { method: "POST" })).status, 403);
  assert.equal((await call("/api/model", { variant: "constructor" })).status, 400);
  assert.deepEqual(variants, []);
  assert.equal((await call("/api/model", { variant: "q4f16" })).status, 400);
  assert.equal((await fetch(weights)).status, 404);
  const install = call("/api/model", { variant: "q4f16" });
  await started.promise;
  const probe = fetch(weights, { method: "HEAD" });
  // The worker can probe while the paired settings action is still downloading.
  const early = await Promise.race([probe.then((r) => r.status), new Promise((r) => setTimeout(r, 35))]);
  download.resolve();
  assert.equal(early, undefined);
  assert.equal((await install).status, 200);
  assert.equal((await probe).status, 200);
  assert.equal((await fetch(weights)).status, 200);
  assert.equal((await call("/api/model", { variant: "q4f16" })).status, 200);
  assert.deepEqual(variants, ["q4f16", "q4f16"]);
});

test("two writes to the same new destination leave exactly one complete output", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "redact-output-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "result.md");
  const texts = ["Approved A\n", "Approved B\r\n"];
  const results = await Promise.allSettled(texts.map((text) => writeNewFile(path, text)));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(await readFile(path, "utf8"), texts[results.findIndex((r) => r.status === "fulfilled")]);
});

for (const directory of [false, true])
  test(`a ${directory ? "directory" : "ZIP"} destination releases only the files matching its approval`, async (t) => {
    const parent = await mkdtemp(join(tmpdir(), "redact-release-"));
    t.after(() => rm(parent, { recursive: true, force: true }));
    const outputDirectory = directory ? join(parent, "Reviewed files") : undefined;
    const { request, file, store, url, headers, call, server } = await fixture(t, "prepare", {
      outputDirectory,
      outputName: directory ? "Reviewed files" : "reviewed.zip",
    });
    assert.equal((await (await call("/api/draft")).json()).outputDirectory, outputDirectory);
    const payload = makeApproval(request, file);
    const copy = Buffer.from(payload.text, "utf8");
    const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
    const pdf = Buffer.from("%PDF-reviewed");
    const markdown = Buffer.from(
      "## Source-02.pdf\n\nPage 1\n\nna rzecz Pana " + Object.keys(payload.aliases)[0] + ".",
    );
    const bytes = Buffer.from(zipSync({ "Source-01.md": copy, "Source-02.pdf": pdf, "Reviewed.md": markdown }));
    payload.sources[0].exported = { name: "Source-01.md", sha256: hash(copy) };
    payload.sources.push({
      id: "browser-dropped-pdf",
      format: "pdf",
      sha256: hash(Buffer.from("%PDF-original")),
      exported: { name: "Source-02.pdf", sha256: hash(pdf) },
    });
    payload.companion = { name: "Reviewed.md", sha256: hash(markdown) };
    payload.archiveDigest = hash(bytes);
    assert.equal((await call("/api/approve", payload)).status, 409);
    assert.equal(store.requests().length, 0);
    const upload = await fetch(url.origin + "/api/archive/" + request.requestId, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/zip" },
      body: bytes,
    });
    assert.equal(upload.status, 200);
    assert.deepEqual(await upload.json(), { sha256: hash(bytes) });
    assert.equal((await call("/api/approve", { ...payload, archiveDigest: "0".repeat(64) })).status, 409);
    assert.equal(store.requests().length, 0);
    if (directory) await assert.rejects(access(outputDirectory), { code: "ENOENT" });
    assert.equal((await call("/api/approve", payload)).status, 200);
    if (directory) {
      assert.deepEqual((await readdir(outputDirectory)).sort(), ["Reviewed.md", "Source-01.md", "Source-02.pdf"]);
      assert.deepEqual(await readFile(join(outputDirectory, "Source-01.md")), copy);
      assert.deepEqual(await readFile(join(outputDirectory, "Reviewed.md")), markdown);
      assert.equal((await server.result).outputDirectory, outputDirectory);
    } else assert.deepEqual((await server.result).archive, bytes);
    assert.deepEqual(store.get(request.requestId).sources[0].exported, payload.sources[0].exported);
    assert.deepEqual(store.get(request.requestId).companion, payload.companion);
    const saved = await (await call("/api/requests/" + request.requestId)).json();
    assert.deepEqual(saved.exportedFiles, ["Source-01.md", "Source-02.pdf", "Reviewed.md"]);
    assert.equal(saved.sourceCount, 2);
  });

test("a failed directory export leaves no partial or unapproved files and preserves an existing destination", async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "redact-approved-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const destination = join(parent, "copies");
  const files = { "Source-01.txt": Buffer.from("First"), "Source-02.md": Buffer.from("Second") };
  const sources = Object.entries(files).map(([name, bytes]) => ({
    exported: { name, sha256: createHash("sha256").update(bytes).digest("hex") },
  }));
  const markdown = Buffer.from("A reviewed sentence.");
  const approval = {
    sources,
    companion: { name: "Reviewed.md", sha256: createHash("sha256").update(markdown).digest("hex") },
  };
  const entries = { ...files, "Reviewed.md": markdown };
  const archive = zipSync(entries);
  await assert.rejects(writeReviewedDirectory(destination, archive, { sources }), /approved file list/);
  await assert.rejects(writeReviewedDirectory(destination, zipSync(files), approval), /missing an approved file/);
  await assert.rejects(
    writeReviewedDirectory(destination, zipSync({ ...files, "Reviewed.md": Buffer.from("Changed") }), approval),
    /differs from the approved copy/,
  );
  await assert.rejects(
    writeReviewedDirectory(destination, zipSync({ ...entries, "extra.txt": Buffer.from("Extra") }), approval),
    /approved file list/,
  );
  await assert.rejects(
    writeReviewedDirectory(destination, zipSync({ ...entries, "Source-02.md": Buffer.from("Changed") }), approval),
    /differs from the approved copy/,
  );
  await assert.rejects(writeReviewedDirectory(destination, archive, approval, AbortSignal.abort()), {
    name: "AbortError",
  });
  assert.deepEqual(await readdir(parent), []);
  await mkdir(destination);
  await assert.rejects(writeReviewedDirectory(destination, archive, approval));
  assert.deepEqual(await readdir(destination), []);
  await rm(destination, { recursive: true });
  const attempts = await Promise.allSettled([1, 2].map(() => writeReviewedDirectory(destination, archive, approval)));
  assert.equal(attempts.filter((result) => result.status === "fulfilled").length, 1);
  assert.deepEqual((await readdir(destination)).sort(), Object.keys(entries).sort());
  assert.deepEqual(await readdir(parent), ["copies"]);
});
