// Projects (collections): lifecycle, settings and cascade deletes.

import { makeSettings, type PseudoSettings, stripRemovedSettings } from "../core/pseudo/policy";
import { PII_LABELS, type PiiLabel } from "../core/types";
import type { DetectionSettings, ProjectRecord, ProjectSettings } from "./contracts";
import { db } from "./db";
import { releaseDetectionCache } from "./detection-cache";
import { removeJob } from "./jobs";
import { notifyDataDeleted, notifyStorageChanged } from "./storage-events";
import { isIncognito } from "./workspace";

export const DEFAULT_PROJECT_NAME = "My first collection";
/** The one project of an incognito session (in-memory database; added for incognito). */
export const INCOGNITO_PROJECT_NAME = "Incognito session";

/** Labels off by default (research: generic dates / amounts / roles are rarely personal and cost < 0.2 pts recall). */
const DEFAULT_DISABLED: ReadonlySet<PiiLabel> = new Set<PiiLabel>([
  "DATE_TIME",
  "FINANCIAL_AMOUNT",
  "PERSON_ROLE_OR_TITLE",
]);

export function defaultDetectionSettings(): DetectionSettings {
  return {
    enabledLabels: PII_LABELS.filter((l) => !DEFAULT_DISABLED.has(l)),
    rules: true,
    suppressNonPersonal: true,
    propagate: true,
    inflectionAware: true,
    flagSensitiveKeywords: true,
  };
}

export function defaultProjectSettings(): ProjectSettings {
  return { detection: defaultDetectionSettings(), output: makeSettings(), pseudonymLocale: "pl" };
}

/** Incognito session: quick redaction by default (everything else, propagation included, as in a new collection). */
export function incognitoProjectSettings(): ProjectSettings {
  const s = defaultProjectSettings();
  return { ...s, output: { ...s.output, mode: "redact" } };
}

/** 32 random bytes, hex. Seeds the deterministic pseudonyms of the project. */
export function randomSecret(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}

function cleanName(name: string): string {
  const n = name.replace(/\s+/g, " ").trim();
  if (!n) throw new Error("Collection name can't be empty.");
  if (n.length > 200) throw new Error("Collection name is too long (max 200 characters).");
  return n;
}

export async function createProject(name: string): Promise<ProjectRecord> {
  const now = Date.now();
  const p: ProjectRecord = {
    id: crypto.randomUUID(),
    name: cleanName(name),
    createdAt: now,
    updatedAt: now,
    settings: defaultProjectSettings(),
    secret: randomSecret(),
    allowList: [],
  };
  await db.projects.add(p);
  return p;
}

let ensuring: Promise<ProjectRecord | undefined> | undefined;

/**
 * Creates "My first collection" when there is no project at all. Returns the created project, or undefined when
 * projects already exist. Safe to call concurrently (React StrictMode double effects, several tabs).
 */
export function ensureDefaultProject(): Promise<ProjectRecord | undefined> {
  ensuring ??= db
    .transaction("rw", db.projects, async () => {
      if ((await db.projects.count()) > 0) return undefined;
      const now = Date.now();
      const p: ProjectRecord = {
        id: crypto.randomUUID(),
        name: DEFAULT_PROJECT_NAME,
        createdAt: now,
        updatedAt: now,
        settings: defaultProjectSettings(),
        secret: randomSecret(),
        allowList: [],
      };
      await db.projects.add(p);
      return p;
    })
    .finally(() => {
      ensuring = undefined;
    });
  return ensuring;
}

let ensuringIncognito: Promise<ProjectRecord> | undefined;

/**
 * Incognito session bootstrap (added for incognito): returns the session's single ephemeral project, creating
 * "Incognito session" (output mode "redact") on first use. Only meant for the in-memory database of an incognito
 * tab, which starts empty on every page load. Safe to call concurrently.
 */
export function ensureIncognitoProject(): Promise<ProjectRecord> {
  ensuringIncognito ??= db
    .transaction("rw", db.projects, async () => {
      const existing = await db.projects.orderBy("updatedAt").first();
      if (existing) return existing;
      const now = Date.now();
      const p: ProjectRecord = {
        id: crypto.randomUUID(),
        name: INCOGNITO_PROJECT_NAME,
        createdAt: now,
        updatedAt: now,
        settings: incognitoProjectSettings(),
        secret: randomSecret(),
        allowList: [],
      };
      await db.projects.add(p);
      return p;
    })
    .finally(() => {
      ensuringIncognito = undefined;
    });
  return ensuringIncognito;
}

export async function getProjectOrThrow(id: string): Promise<ProjectRecord> {
  const p = await db.projects.get(id);
  if (!p) throw new Error("This collection no longer exists.");
  return p;
}

export async function renameProject(id: string, name: string): Promise<void> {
  const n = cleanName(name);
  const changed = await db.projects.update(id, { name: n, updatedAt: Date.now() });
  if (!changed && !(await db.projects.get(id))) throw new Error("This collection no longer exists.");
}

export async function touchProject(id: string): Promise<void> {
  await db.projects.update(id, { updatedAt: Date.now() });
}

type Plain = Record<string, unknown>;
const isPlain = (v: unknown): v is Plain =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !ArrayBuffer.isView(v);

/** Recursive merge: plain objects merge, arrays and scalars replace, `undefined` deletes the key. */
function deepMerge<T>(base: T, patch: unknown): T {
  if (!isPlain(base) || !isPlain(patch)) return (patch === undefined ? base : patch) as T;
  const out: Plain = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete out[k];
    else out[k] = isPlain(out[k]) && isPlain(v) ? deepMerge(out[k], v) : v;
  }
  return out as T;
}

/** Per-label maps are replaced as a whole (so the UI can remove an override by omitting its key). */
function compact<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as T;
}

/**
 * Deep-merges a settings patch (the UI may send partial nested objects). Never mutates `cur`. Output keys older builds
 * stored and that no longer exist (`labelNames`) are dropped from `cur` and from the patch.
 */
export function mergeSettings(cur: ProjectSettings, patch: Partial<ProjectSettings>): ProjectSettings {
  const { output: po, ...rest } = patch as Partial<Omit<ProjectSettings, "output">> & {
    output?: Partial<PseudoSettings>;
  };
  const out = deepMerge(cur, rest);
  const valid = new Set<string>(PII_LABELS);
  out.detection = {
    ...out.detection,
    enabledLabels: [...new Set(out.detection.enabledLabels)].filter((l) => valid.has(l)),
  };
  const curOutput = stripRemovedSettings(cur.output);
  out.output = curOutput;
  if (po) {
    const merged = deepMerge(curOutput, { ...stripRemovedSettings(po), perLabel: undefined });
    merged.perLabel = compact(po.perLabel ?? curOutput.perLabel);
    out.output = merged;
  }
  return out;
}

export async function updateProjectSettings(id: string, patch: Partial<ProjectSettings>): Promise<void> {
  await db.transaction("rw", db.projects, async () => {
    const p = await getProjectOrThrow(id);
    await db.projects.update(id, { settings: mergeSettings(p.settings, patch), updatedAt: Date.now() });
  });
}

/** Deletes everything stored for one document (one transaction). Entity bookkeeping is the caller's job. */
export async function deleteDocumentData(docId: string): Promise<void> {
  await db.transaction("rw", [db.documents, db.files, db.contents, db.pages, db.mentions], () =>
    deleteDocumentRows(docId),
  );
}

/** The deletes of deleteDocumentData, inside a transaction that covers those five tables. */
async function deleteDocumentRows(docId: string): Promise<void> {
  await db.mentions.where("docId").equals(docId).delete();
  await db.pages.where("docId").equals(docId).delete();
  await db.contents.delete(docId);
  await db.files.delete(docId);
  await db.documents.delete(docId);
}

/**
 * Cascade delete. One transaction per document keeps transactions small (a 500-page PDF has ~17 MB of geometry);
 * the project row goes last, so an interrupted delete leaves a consistent (smaller) project that can be deleted again.
 * The detection-cache rows of its documents are released first (best-effort, needs their texts; rows another
 * collection's document also uses stay).
 */
export async function deleteProject(id: string): Promise<void> {
  const docIds = await db.documents.where("projectId").equals(id).primaryKeys();
  await releaseDetectionCache(docIds);
  try {
    for (const docId of docIds) {
      await deleteDocumentData(docId);
      removeJob(docId);
    }
    const tables = [db.projects, db.documents, db.files, db.contents, db.pages, db.mentions, db.entities, db.resolvers];
    await db.transaction("rw", tables, async () => {
      // Documents another tab added after the list above was read (added for cleanup).
      for (const late of await db.documents.where("projectId").equals(id).primaryKeys()) {
        await deleteDocumentRows(late);
        docIds.push(late);
      }
      await db.mentions.where("projectId").equals(id).delete();
      await db.entities.where("projectId").equals(id).delete();
      await db.resolvers.delete(id);
      await db.projects.delete(id);
    });
  } finally {
    notifyDataDeleted({ projectId: id, docIds });
  }
}

/**
 * Deletes rows left without their parent (added for cleanup): document data (file, text, geometry, mentions) whose
 * document is gone, documents whose collection is gone, and entities / resolver state whose collection is gone.
 * Leftovers of a delete that was interrupted (tab closed, crash) or raced with another tab still writing. Children
 * are listed before parents, so a document or collection created meanwhile is never taken for missing, and each
 * delete re-checks inside its transaction. Returns the number of orphaned documents and collections cleaned. Never
 * runs in an incognito session (its database is in memory and starts empty).
 */
export async function sweepOrphans(): Promise<number> {
  if (isIncognito()) return 0;
  let cleaned = 0;
  try {
    const [contentIds, fileIds, pageDocIds, mentionDocIds, entityProjectIds, resolverIds] = await Promise.all([
      db.contents.toCollection().primaryKeys(),
      db.files.toCollection().primaryKeys(),
      db.pages.orderBy("docId").uniqueKeys(),
      db.mentions.orderBy("docId").uniqueKeys(),
      db.entities.orderBy("projectId").uniqueKeys(),
      db.resolvers.toCollection().primaryKeys(),
    ]);
    const docs = await db.documents.toArray();
    const projects = new Set(await db.projects.toCollection().primaryKeys());
    const docIds = new Set(docs.map((d) => d.id));
    const orphanDocs = new Set<string>(docs.filter((d) => !projects.has(d.projectId)).map((d) => d.id));
    for (const k of [...contentIds, ...fileIds, ...pageDocIds, ...mentionDocIds].map(String))
      if (!docIds.has(k)) orphanDocs.add(k);
    for (const docId of orphanDocs) {
      const tables = [db.projects, db.documents, db.files, db.contents, db.pages, db.mentions];
      const done = await db.transaction("rw", tables, async () => {
        const d = await db.documents.get(docId);
        if (d && (await db.projects.get(d.projectId))) return false;
        await deleteDocumentRows(docId);
        return true;
      });
      if (done) cleaned++;
    }
    const orphanProjects = new Set([...entityProjectIds, ...resolverIds].map(String).filter((p) => !projects.has(p)));
    for (const pid of orphanProjects) {
      const done = await db.transaction("rw", [db.projects, db.entities, db.resolvers, db.mentions], async () => {
        if (await db.projects.get(pid)) return false;
        await db.mentions.where("projectId").equals(pid).delete();
        await db.entities.where("projectId").equals(pid).delete();
        await db.resolvers.delete(pid);
        return true;
      });
      if (done) cleaned++;
    }
  } catch (e) {
    console.warn(`pseudoano: could not sweep orphaned rows: ${e instanceof Error ? e.name : "Error"}`);
  }
  if (cleaned) notifyStorageChanged();
  return cleaned;
}
