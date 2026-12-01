import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { renderRequest } from "../../../src/core/requests/index.ts";
import { newRequest, openStore } from "../src/store.mjs";

const source = { id: "source-1", format: "md", sha256: "a".repeat(64) };
function review(view, choice) {
  const draft = newRequest();
  const approved = renderRequest({
    ...draft,
    question: { text: "Summarize.", mentions: [] },
    sources: [
      {
        text: "Robin Ellis spoke.",
        mentions: [{ start: 0, end: 11, entityId: "e1", label: "PERSON_NAME", canonical: "Robin Ellis" }],
      },
    ],
    collection: view,
    choices: { e1: choice },
  });
  return { ...draft, ...approved, sources: [source], ...(view ? { collectionId: view.id } : {}) };
}

test("atomic snapshot, stable confirmed identities, independent scopes, recovery and cascade", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "redact-store-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const first = openStore(directory);
  const second = openStore(directory);
  t.after(() => second.close());
  const collection = first.collection("Editorial");
  const a = review(collection, "new");
  const b = review(second.collection("Editorial"), "new");
  const req = first.save(a);
  assert.equal(req.text, a.text);
  const token = Object.keys(req.aliases)[0];
  assert.deepEqual(first.save(a), req);
  assert.throws(() => first.save({ ...a, text: a.text + "!" }), { code: "REQUEST_CONFLICT" });
  first.close();
  assert.deepEqual(second.restore(req.requestId, token), {
    text: "Robin Ellis",
    restored: 1,
    ambiguous: 0,
    unmapped: 0,
  });
  assert.throws(() => second.save(b), { code: "STALE_COLLECTION" });
  assert.throws(() => second.get(b.requestId), { code: "NOT_FOUND" });
  let current = second.getCollection(collection.id);
  const linked = review(current, { reuse: current.identities[0].id });
  assert.equal(second.save(linked).aliases[token], "Robin Ellis");
  current = second.editIdentity(
    collection.id,
    current.identities[0].id,
    { canonical: "Robin H.", variants: ["Robin Ellis"], note: "Editor" },
    current.revision,
  );
  assert.equal(current.identities[0].note, "Editor");
  const amended = second.save(review(current, { reuse: current.identities[0].id }));
  assert.equal(second.restore(amended.requestId, token).text, "Robin H.");
  assert.equal(second.restore(req.requestId, token).text, "Robin Ellis");
  const standalone = second.save(review());
  // Placeholders carry no namespace: the same placeholder means each review's own person.
  assert.equal(standalone.aliases[token], "Robin Ellis");
  assert.equal(second.restore(standalone.requestId, "[PERSON_NAME_9]").unmapped, 1);
  const summaries = second.requests();
  assert.equal(summaries.length, 4);
  assert(!JSON.stringify(summaries).includes("Robin"));
  assert.equal(second.collections()[0].identityCount, 1);
  assert.equal(second.collections()[0].requestCount, 3);
  assert.equal(second.forget(req.requestId), true);
  assert.equal(second.getCollection(collection.id).identities.length, 1);
  second.deleteCollection(collection.id);
  assert.deepEqual(
    second.requests().map((s) => s.requestId),
    [standalone.requestId],
  );
  if (process.platform !== "win32") assert.equal(statSync(join(directory, "redact.sqlite3")).mode & 0o077, 0);
});

test("an invalid alias rolls back newly allocated identities alongside the request", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "redact-store-"));
  const store = openStore(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const collection = store.collection("First");
  const active = review(collection, "new");
  active.aliases["[EMAIL_ADDRESS_1]"] = "not in approval";
  assert.throws(() => store.save(active), { code: "INVALID_REQUEST" });
  assert.deepEqual(store.getCollection(collection.id), collection);
  assert.equal(store.requests().length, 0);
});

test("records only source replay anchors and validates their shape", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "redact-store-"));
  const store = openStore(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const request = review();
  const projectionHash = "b".repeat(64);
  const mark = { start: 0, end: 11, label: "PERSON_NAME", status: "accepted" };
  request.sources = [
    { ...source, review: { version: 1, projectionHash, marks: [{ ...mark, original: "Robin Ellis" }] } },
  ];
  assert.deepEqual(store.save(request).sources[0], {
    ...source,
    review: { version: 1, projectionHash, marks: [mark] },
  });
  request.sources[0].review.marks[0].end = 0;
  assert.throws(() => store.save(request), { code: "INVALID_REQUEST" });

  const native = review();
  const pdf = { excludedPages: [2, 1, 2], areas: [{ page: 0, rect: [10, 12, 30, 50], privateNote: "discard" }] };
  native.sources = [
    { ...source, format: "pdf", review: { version: 2, nativeTextHash: projectionHash, marks: [mark], pdf } },
  ];
  assert.deepEqual(store.save(native).sources[0].review.pdf, {
    excludedPages: [1, 2],
    areas: [{ page: 0, rect: [10, 12, 30, 50] }],
  });
  pdf.areas[0].rect[0] = 32;
  assert.throws(() => store.save(native), { code: "INVALID_REQUEST" });
});

test("older reviews reopen and a Markdown companion is bound to its own approval", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "redact-store-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const old = review();
  const original = openStore(directory);
  const record = original.save(old);
  original.close();
  const db = new DatabaseSync(join(directory, "redact.sqlite3"));
  db.exec("ALTER TABLE requests DROP COLUMN companion_sha256; PRAGMA user_version = 1;");
  db.close();

  const store = openStore(directory);
  try {
    assert.deepEqual(store.save(old), record);
    assert.equal(store.restore(record.requestId, Object.keys(record.aliases)[0]).text, "Robin Ellis");
    const request = review();
    const companion = { name: "Reviewed.md", sha256: "b".repeat(64) };
    assert.throws(() => store.save({ ...request, companion }), { code: "INVALID_REQUEST" });
    request.sources = [{ ...source, format: "pdf", exported: { name: "Source-01.pdf", sha256: "a".repeat(64) } }];
    for (const invalid of [
      { ...companion, name: "../Reviewed.md" },
      { ...companion, sha256: "123" },
    ]) {
      assert.throws(() => store.save({ ...request, companion: invalid }), { code: "INVALID_REQUEST" });
    }
    const withMarkdown = store.save({ ...request, companion: { ...companion, privateNote: "discard" } });
    assert.deepEqual(withMarkdown.companion, companion);
    assert.deepEqual(store.save({ ...request, companion }), withMarkdown);
    assert.throws(() => store.save(request), { code: "REQUEST_CONFLICT" });
    assert.throws(() => store.save({ ...request, companion: { ...companion, sha256: "d".repeat(64) } }), {
      code: "REQUEST_CONFLICT",
    });
  } finally {
    store.close();
  }
});
