import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, lstatSync, mkdirSync, openSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { unescapeTokens } from "../../../src/core/pseudo/restore.ts";
import { labelPattern, restoreRequest, reviewedMarkdownName, tokenPattern } from "../../../src/core/requests/index.ts";
import { PII_LABELS } from "../../../src/core/types.ts";

function failure(code, message) {
  return Object.assign(new Error(message), { code });
}

const notFound = (kind) => failure("NOT_FOUND", `This ${kind} was not found.`);
const stale = () =>
  failure("STALE_COLLECTION", "The collection changed. Refresh the identity choices and approve the new preview.");
const invalid = (message) => failure("INVALID_REQUEST", message);
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const randomId = () => randomBytes(10).toString("hex").toUpperCase();
export const newRequest = () => ({ requestId: "r_" + randomId() });

function defaultStoreDirectory() {
  if (process.env.REDACT_DATA_DIR) return resolve(process.env.REDACT_DATA_DIR);
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "SquadBear Redact");
  if (process.platform === "win32")
    return join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "SquadBear", "Redact");
  return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "squadbear-redact");
}

function prepareDatabase(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const dir = lstatSync(directory);
  if (!dir.isDirectory() || (process.platform !== "win32" && dir.mode & 0o077))
    throw new Error("The Redact data directory must be private to your user account.");
  const file = join(directory, "redact.sqlite3");
  const fd = openSync(file, constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
  closeSync(fd);
  const stat = lstatSync(file);
  if (!stat.isFile() || (process.platform !== "win32" && stat.mode & 0o077))
    throw new Error("The Redact database must be a private regular file.");
  return file;
}

function stableJSON(value) {
  return JSON.stringify(value, (_, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}

function cleanIdentity(details) {
  if (
    !details ||
    typeof details.canonical !== "string" ||
    !details.canonical.trim() ||
    !Array.isArray(details.variants) ||
    details.variants.some((v) => typeof v !== "string" || !v.trim())
  )
    throw invalid("An identity needs a preferred spelling and valid variants.");
  if (details.note !== undefined && typeof details.note !== "string") throw invalid("Invalid private identity note.");
  return { canonical: details.canonical, variants: [...new Set(details.variants)], note: details.note };
}

function sourceReview(review) {
  const hash = review?.version === 2 ? review.nativeTextHash : review?.projectionHash;
  if (
    (review?.version !== 1 && review?.version !== 2) ||
    typeof hash !== "string" ||
    !/^[A-Fa-f0-9]{64}$/.test(hash) ||
    !Array.isArray(review.marks)
  )
    throw invalid("Invalid source review.");
  const marks = review.marks.map((mark) => {
    if (
      !mark ||
      !Number.isSafeInteger(mark.start) ||
      !Number.isSafeInteger(mark.end) ||
      mark.start < 0 ||
      mark.end <= mark.start ||
      !PII_LABELS.includes(mark.label) ||
      (mark.status !== "accepted" && mark.status !== "rejected")
    )
      throw invalid("Invalid source review selection.");
    return { start: mark.start, end: mark.end, label: mark.label, status: mark.status };
  });
  if (review.version === 1) return { version: 1, projectionHash: hash.toLowerCase(), marks };
  const native = { version: 2, nativeTextHash: hash.toLowerCase(), marks };
  if (review.pdf === undefined) return native;
  const { excludedPages, areas } = review.pdf ?? {};
  const validPage = (page) => Number.isSafeInteger(page) && page >= 0;
  if (!Array.isArray(excludedPages) || !excludedPages.every(validPage) || !Array.isArray(areas))
    throw invalid("Invalid PDF review pages.");
  return {
    ...native,
    pdf: {
      excludedPages: [...new Set(excludedPages)].sort((a, b) => a - b),
      areas: areas.map((area) => {
        const rect = area?.rect;
        if (
          !validPage(area?.page) ||
          !Array.isArray(rect) ||
          rect.length !== 4 ||
          !rect.every(Number.isFinite) ||
          rect[0] >= rect[2] ||
          rect[1] >= rect[3]
        )
          throw invalid("Invalid PDF review box.");
        return { page: area.page, rect };
      }),
    },
  };
}

function sourceReferences(sources) {
  if (!Array.isArray(sources)) throw invalid("Missing source references.");
  const ids = new Set();
  return sources.map((s) => {
    if (
      !s ||
      typeof s.id !== "string" ||
      !s.id ||
      ids.has(s.id) ||
      !["pdf", "docx", "txt", "md"].includes(s.format) ||
      typeof s.sha256 !== "string" ||
      !/^[a-fA-F0-9]{64}$/.test(s.sha256)
    )
      throw invalid("Invalid or repeated source reference.");
    if (s.path !== undefined && (typeof s.path !== "string" || !isAbsolute(s.path)))
      throw invalid("Invalid source location.");
    const exported = s.exported;
    if (
      exported !== undefined &&
      (!exported ||
        typeof exported.name !== "string" ||
        !/^Source-\d+\.(pdf|docx|txt|md|markdown)$/i.test(exported.name) ||
        typeof exported.sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(exported.sha256))
    )
      throw invalid("Invalid reviewed file reference.");
    ids.add(s.id);
    return {
      id: s.id,
      format: s.format,
      sha256: s.sha256.toLowerCase(),
      ...(exported ? { exported: { name: exported.name, sha256: exported.sha256 } } : {}),
      ...(s.path ? { path: s.path } : {}),
      ...(s.review === undefined ? {} : { review: sourceReview(s.review) }),
    };
  });
}

const metadata = `SELECT r.id AS requestId,r.created AS createdAt,r.digest,
  r.collection_id AS collectionId,c.name AS collectionName,r.parent_id AS predecessorId,
  r.source_count AS sourceCount FROM requests r LEFT JOIN collections c ON c.id=r.collection_id`;

function optionalFields(row) {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null));
}

export function openStore(directory = defaultStoreDirectory()) {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
  const dataDirectory = resolve(directory);
  const db = new DatabaseSync(prepareDatabase(dataDirectory));
  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;");
    transaction(() => {
      const { user_version: version } = db.prepare("PRAGMA user_version").get();
      if (version === 2) return;
      if (version === 1) {
        db.exec("ALTER TABLE requests ADD COLUMN companion_sha256 TEXT; PRAGMA user_version = 2;");
        return;
      }
      if (version !== 0) throw new Error("This database was created by a newer Redact version.");
      db.exec(`
        CREATE TABLE collections (
          id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, namespace TEXT NOT NULL UNIQUE, revision INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE identities (
          collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
          id TEXT NOT NULL, label TEXT NOT NULL, ordinal INTEGER NOT NULL,
          canonical TEXT NOT NULL, variants TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
          PRIMARY KEY(collection_id,id), UNIQUE(collection_id,label,ordinal)
        );
        CREATE TABLE requests (
          id TEXT PRIMARY KEY, namespace TEXT NOT NULL UNIQUE, created TEXT NOT NULL,
          collection_id TEXT REFERENCES collections(id) ON DELETE CASCADE,
          parent_id TEXT REFERENCES requests(id) ON DELETE SET NULL,
          body TEXT NOT NULL, digest TEXT NOT NULL, approval_digest TEXT NOT NULL,
          aliases TEXT NOT NULL, sources TEXT NOT NULL, source_count INTEGER NOT NULL, companion_sha256 TEXT
        );
        CREATE INDEX requests_collection ON requests(collection_id);
        PRAGMA user_version = 2;
      `);
    });
  } catch (error) {
    db.close();
    throw error;
  }

  function getCollection(id) {
    // A single SELECT keeps the revision, counters and identities in one SQLite read snapshot.
    const rows = db
      .prepare(`SELECT c.id AS cid,c.name,c.namespace,c.revision,
      i.id,i.label,i.ordinal,i.canonical,i.variants,i.note
      FROM collections c LEFT JOIN identities i ON c.id=i.collection_id
      WHERE c.id=? ORDER BY i.label,i.ordinal`)
      .all(id);
    if (!rows.length) throw notFound("collection");
    const { cid, name, namespace, revision } = rows[0];
    const counters = {};
    const identities = [];
    for (const row of rows) {
      if (!row.id) continue;
      identities.push({
        id: row.id,
        label: row.label,
        index: row.ordinal,
        canonical: row.canonical,
        variants: JSON.parse(row.variants),
        ...(row.note ? { note: row.note } : {}),
      });
      counters[row.label] = row.ordinal;
    }
    return { id: cid, name, namespace, revision, identities, counters };
  }

  function collection(name) {
    if (typeof name !== "string" || !name.trim() || name.trim().length > 200)
      throw invalid("Enter a collection name of 1–200 characters.");
    return transaction(() => {
      name = name.trim();
      const id = db.prepare("SELECT id FROM collections WHERE name=?").get(name)?.id ?? "c_" + randomId();
      db.prepare("INSERT INTO collections(id,name,namespace) VALUES (?,?,?) ON CONFLICT(name) DO NOTHING").run(
        id,
        name,
        "C" + randomId(),
      );
      return getCollection(id);
    });
  }

  function get(requestId) {
    const row = db
      .prepare(`SELECT m.*,r.body AS text,r.aliases,r.sources,r.companion_sha256 FROM (${metadata}) m
      JOIN requests r ON r.id=m.requestId WHERE r.id=?`)
      .get(requestId);
    if (!row) throw notFound("request");
    const { companion_sha256, aliases, sources, ...fields } = row;
    return {
      ...optionalFields(fields),
      aliases: JSON.parse(aliases),
      sources: JSON.parse(sources),
      ...(companion_sha256 ? { companion: { name: reviewedMarkdownName, sha256: companion_sha256 } } : {}),
    };
  }

  function applyIdentities(view, changes) {
    const byId = new Map(view.identities.map((e) => [e.id, e]));
    const seen = new Set();
    let changed = false;
    for (const row of [...changes].sort((a, b) => a.index - b.index)) {
      if (
        !row ||
        !labelPattern.test(row.label) ||
        !Number.isSafeInteger(row.index) ||
        row.index < 1 ||
        row.id !== `[${view.namespace}_${row.label}_${row.index}]` ||
        seen.has(row.id)
      )
        throw invalid("Invalid collection identity.");
      seen.add(row.id);
      const clean = cleanIdentity(row);
      const previous = byId.get(row.id);
      if (previous) {
        if (previous.canonical !== clean.canonical || previous.variants.some((v) => !clean.variants.includes(v)))
          throw stale();
        if (stableJSON(previous.variants) === stableJSON(clean.variants)) continue;
      } else if (row.index <= (view.counters[row.label] ?? 0)) {
        throw stale();
      }
      db.prepare(`INSERT INTO identities(collection_id,id,label,ordinal,canonical,variants) VALUES(?,?,?,?,?,?)
        ON CONFLICT(collection_id,id) DO UPDATE SET variants=excluded.variants`).run(
        view.id,
        row.id,
        row.label,
        row.index,
        clean.canonical,
        JSON.stringify(clean.variants),
      );
      changed = true;
    }
    if (changed) db.prepare("UPDATE collections SET revision=revision+1 WHERE id=?").run(view.id);
  }

  function save(approval) {
    const { requestId, text, aliases, collectionId, collectionRevision, predecessorId } = approval;
    if (
      typeof requestId !== "string" ||
      !/^r_[a-zA-Z0-9_-]{6,64}$/.test(requestId) ||
      typeof text !== "string" ||
      !aliases ||
      typeof aliases !== "object" ||
      Array.isArray(aliases)
    )
      throw invalid("Invalid request snapshot.");
    const sources = sourceReferences(approval.sources);
    const { companion } = approval;
    if (
      companion !== undefined &&
      (companion?.name !== reviewedMarkdownName ||
        typeof companion.sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(companion.sha256) ||
        !sources.some((source) => source.format === "pdf" && source.exported))
    )
      throw invalid("Invalid reviewed Markdown reference.");
    const identities = approval.identities ?? [];
    if (!Array.isArray(identities) || (!collectionId && (identities.length || collectionRevision !== undefined)))
      throw invalid("Invalid identity selection.");
    const approvalDigest = sha256(
      stableJSON({
        requestId,
        text,
        aliases,
        sources,
        companionSha256: companion?.sha256,
        collectionId,
        collectionRevision,
        identities,
        predecessorId,
      }),
    );
    return transaction(() => {
      const existing = db.prepare("SELECT approval_digest FROM requests WHERE id=?").get(requestId);
      if (existing) {
        if (existing.approval_digest !== approvalDigest)
          throw failure("REQUEST_CONFLICT", "This request already has a different approved revision.");
        return get(requestId);
      }
      const view = collectionId ? getCollection(collectionId) : undefined;
      if (view && view.revision !== collectionRevision) throw stale();
      if (predecessorId && !db.prepare("SELECT 1 FROM requests WHERE id=?").get(predecessorId))
        throw notFound("previous request");
      if (view) applyIdentities(view, identities);
      const issued = new Set(text.match(/\[[A-Z][A-Z0-9_]*_\d+\]/g) ?? []);
      for (const [token, value] of Object.entries(aliases)) {
        const parsed = tokenPattern.exec(token);
        if (!parsed || !issued.has(token) || typeof value !== "string" || !value.trim())
          throw invalid("The private alias does not match the reviewed text.");
        // A remembered identity is recognized by its label and number. Other placeholders belong to this review only.
        const rec = view
          ? db
              .prepare("SELECT canonical FROM identities WHERE collection_id=? AND label=? AND ordinal=?")
              .get(view.id, parsed[1], Number(parsed[2]))
          : undefined;
        if (rec && rec.canonical !== value) throw invalid("A token conflicts with the selected collection identity.");
      }
      db.prepare(`INSERT INTO requests(id,namespace,created,collection_id,parent_id,body,digest,approval_digest,aliases,sources,source_count,companion_sha256)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        requestId,
        // Placeholders no longer carry a namespace. Older databases require a unique value in this column, so each review still gets one.
        "R" + randomId(),
        new Date().toISOString(),
        collectionId ?? null,
        predecessorId ?? null,
        text,
        sha256(text),
        approvalDigest,
        JSON.stringify(aliases),
        JSON.stringify(sources),
        sources.length,
        companion?.sha256 ?? null,
      );
      return get(requestId);
    });
  }

  return {
    dataDirectory,
    collection,
    getCollection,
    get,
    save,
    collections: () =>
      db
        .prepare(`SELECT c.*, (SELECT count(*) FROM identities WHERE collection_id=c.id) AS identityCount,
      (SELECT count(*) FROM requests WHERE collection_id=c.id) AS requestCount FROM collections c ORDER BY name`)
        .all()
        .map(optionalFields),
    requests: () => db.prepare(`${metadata} ORDER BY r.created DESC,r.rowid DESC`).all().map(optionalFields),
    restore(requestId, reply, { listUnknown = false } = {}) {
      if (typeof reply !== "string") throw invalid("The reply must be text.");
      const row = db.prepare("SELECT aliases FROM requests WHERE id=?").get(requestId);
      if (!row) throw notFound("request");
      const aliases = JSON.parse(row.aliases);
      const result = restoreRequest(aliases, reply);
      if (!listUnknown) return result;
      const unknown = new Set();
      if (result.unmapped) {
        for (const [token] of unescapeTokens(reply).matchAll(/\[[A-Z][A-Z0-9_]*_\d+\]/g)) {
          if (!Object.hasOwn(aliases, token)) unknown.add(token);
        }
      }
      return { ...result, unknownTokens: [...unknown] };
    },
    editIdentity(collectionId, identityId, details, expectedRevision) {
      const { canonical, variants, note } = cleanIdentity(details);
      return transaction(() => {
        const view = getCollection(collectionId);
        if (view.revision !== expectedRevision) throw stale();
        const updated = db
          .prepare("UPDATE identities SET canonical=?,variants=?,note=COALESCE(?,note) WHERE id=? AND collection_id=?")
          .run(canonical, JSON.stringify(variants), note ?? null, identityId, collectionId);
        if (!updated.changes) throw notFound("identity");
        db.prepare("UPDATE collections SET revision=revision+1 WHERE id=?").run(collectionId);
        return getCollection(collectionId);
      });
    },
    forget: (id) => !!db.prepare("DELETE FROM requests WHERE id=?").run(id).changes,
    deleteCollection: (id) => !!db.prepare("DELETE FROM collections WHERE id=?").run(id).changes,
    close: () => db.close(),
  };
}
