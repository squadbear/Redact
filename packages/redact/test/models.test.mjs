import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ensureFile } from "../src/models.mjs";

test("an interrupted or changed download never becomes a valid model; a verified warm cache runs offline", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "redact-assets-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bytes = Buffer.from("example pinned model");
  const options = {
    dir,
    name: "test.onnx",
    size: bytes.length,
    digest: createHash("sha256").update(bytes).digest("hex"),
    log: () => {},
  };
  const remote = t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.subarray(0, 2));
            controller.error(new Error("connection interrupted"));
          },
        }),
      ),
  );
  await assert.rejects(ensureFile(options), /interrupted/);
  assert.deepEqual(await readdir(dir), []);
  remote.mock.mockImplementation(async () => new Response(Buffer.alloc(bytes.length, 1)));
  await assert.rejects(ensureFile(options), /verification failed/);
  assert.deepEqual(await readdir(dir), []);
  remote.mock.mockImplementation(async () => new Response(bytes));
  await ensureFile(options);
  assert.deepEqual(await readFile(join(dir, options.name)), bytes);
  remote.mock.mockImplementation(async () => {
    throw new Error("offline");
  });
  await ensureFile(options);
  assert.equal(remote.mock.callCount(), 3);
  await writeFile(join(dir, options.name), Buffer.alloc(bytes.length, 1));
  await assert.rejects(ensureFile({ ...options, localOnly: true }), /failed verification/);
  assert.equal(remote.mock.callCount(), 3);
});
