import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { newRequest, openStore } from "../src/store.mjs";

test("the real dashboard restores saved replies without an installed model, even after a failed setup", {
  timeout: 15000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "redact-dashboard-"));
  const db = join(dir, "data");
  const store = openStore(db);
  const req = newRequest();
  const token = "[PERSON_NAME_1]";
  store.save({ ...req, text: token, aliases: { [token]: "Alice" }, sources: [] });
  store.close();
  const child = spawn(process.execPath, [join(import.meta.dirname, "../dist/cli.mjs"), "--no-open"], {
    env: {
      ...process.env,
      REDACT_DATA_DIR: db,
      REDACT_MODEL_DIR: join(dir, "absent"),
      REDACT_CACHE_DIR: join(dir, "unused"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    await rm(dir, { recursive: true, force: true });
  });
  let logs = "";
  const linked = new Promise((ok) =>
    child.stderr.on("data", (chunk) => {
      logs += chunk;
      const link = /http:\/\/127\.0\.0\.1:\d+\/app\/#\S+/.exec(logs);
      if (link) ok(new URL(link[0]));
    }),
  );
  const url = await Promise.race([
    linked,
    exited.then(() => {
      throw new Error("The CLI exited before opening the dashboard.");
    }),
  ]);
  const headers = {
    Authorization: "Bearer " + url.hash.slice(1),
    Origin: url.origin,
    "Content-Type": "application/json",
  };
  const post = (path, data) => fetch(url.origin + path, { method: "POST", headers, body: JSON.stringify(data) });
  const workspace = await fetch(url);
  assert.equal(workspace.status, 200);
  const html = await workspace.text();
  assert.equal(await (await fetch(url.origin)).text(), html);
  assert.doesNotMatch(html, /<script>|redact\.squadbear\.com/);
  assert.equal((await fetch(url.origin + "/models/bardsai/eu-pii-anonimization-multilang-v3/config.json")).status, 404);
  const history = await (await fetch(url.origin + "/api/requests", { headers })).json();
  assert.equal(history[0].requestId, req.requestId);
  for (const attempt of [1, 2]) {
    const failed = await post("/api/draft", {});
    assert.equal(failed.status, 400);
    assert.match((await failed.json()).error, /REDACT_MODEL_DIR/);
    const reply = await (await post("/api/restore", { requestId: req.requestId, reply: token + " signs." })).json();
    assert.equal(reply.text, "Alice signs.", `Restoration after failed model setup ${attempt}`);
  }
  assert.deepEqual(await readdir(dir), ["data"]);
});
