// Shared state of the entity service: one EntityResolver + PseudonymRegistry per project, their persistence, the
// per-project mutex, and the single transaction that writes mentions, entity records and document statistics.
// The operations built on it live in entity-pipeline.ts, entity-review.ts, entity-search.ts and entity-output.ts;
// src/services/entities.ts is the public entry.
//
// Model
//  - Mentions and entities live in Dexie (MentionRecord / EntityRecord: the UI reads them via liveQuery). The resolver
//    (links, identities) and the registry (surrogates, locks) live in memory per project and are persisted as one
//    ResolverRecord, in the same transaction as every mention / entity write (commit), so the stored row always
//    matches the stored mentions; changes without a commit are saved debounced (≤ 300 ms). On load the record is
//    checked against the stored mentions and rebuilt from them when they disagree (e.g. an older version's debounce).
//  - Several tabs can hold the same collection's state. An operation holds the collection's Web Lock, so the other
//    tabs' operations wait; every write bumps ProjectRecord.entityGen in its transaction, and a state loaded at another
//    value is reloaded before use. Without Web Locks a write from an older state is refused (StaleError) and the
//    operation runs again on the reloaded state, so a tab never writes its older copy over another tab's changes.
//  - Resolver entity ids ("E12") are per project; EntityRecord ids are `${projectId}:E12` (globally unique).
//  - Rejected mentions are removed from the resolver (they never shape entities or propagate) but keep their record
//    and last entityId, so "accept" again restores them.
//  - One async mutex per project serializes every mutation (pipeline + user actions). Texts are loaded one document
//    at a time.

import { PseudonymRegistry, type RegistryState, type Surrogate } from "../core/pseudo/surrogates";
import {
  EntityResolver,
  type LinkReason,
  type MentionLink,
  type ResolvedEntity,
  type ResolverInput,
  type ResolverState,
} from "../core/resolve/cluster";
import { bucketOf, matchKey } from "../core/resolve/normalize";
import { APPLIED_STATUSES, type PiiLabel } from "../core/types";
import type {
  DocContentRecord,
  DocumentRecord,
  EntityRecord,
  MentionRecord,
  ProjectRecord,
  ResolverRecord,
} from "./contracts";
import type { PseudoanoDB } from "./db";

/** Normalization of allow-list entries (case-, diacritic-, quote- and whitespace-insensitive). */
export const normalizeForm = (s: string): string => matchKey(s);

const SAVE_DEBOUNCE_MS = 300;
const RESOLVER_CONTEXT = 30;

export interface ImportedEntry {
  label: PiiLabel;
  bucket: string;
  key?: string;
  keys: string[];
  pseudonym: string;
  locked: boolean;
  ignored: boolean;
  surrogate?: Surrogate;
}

/** What ResolverRecord.registry holds. */
interface RegistryBlob {
  v: 1;
  state: RegistryState;
  imported: ImportedEntry[];
  /** resolver entity id → index into `imported` (an import is applied once per entity). */
  applied: Array<[string, number]>;
  /** Surface forms seen only as low-score model spans. */
  weak?: string[];
}

export interface ProjectState {
  projectId: string;
  resolver: EntityResolver;
  registry: PseudonymRegistry;
  imported: ImportedEntry[];
  applied: Map<string, number>;
  /** Surface forms seen only as low-score model spans (research guard: not propagated). */
  weak: Set<string>;
  strong: Set<string>;
  dirty: boolean;
  timer?: ReturnType<typeof setTimeout>;
  /** ProjectRecord.entityGen this state matches (loaded at, or written by this tab). // added for cleanup */
  gen: number;
}

/** Records to write in one transaction; entity records and document stats are recomputed inside it. */
export interface Batch {
  mentions: MentionRecord[];
  deleteMentions: string[];
  docs: Set<string>;
  /** Imported "ignored" flags newly applied to entities (resolver id → true). */
  ignore?: Set<string>;
  /** Documents that must still exist for the batch to be written (e.g. the source of propagated forms). // added for cleanup */
  requireDocs?: string[];
}

/**
 * The collection or a document the in-memory state refers to was deleted (by this tab or another one): nothing is
 * written, the state is dropped and reloads from the database. // added for cleanup
 */
export class GoneError extends Error {
  constructor(what: "collection" | "document") {
    super(`This ${what} no longer exists.`);
    this.name = "GoneError";
  }
}

/**
 * Another tab changed the collection's entity data since this state was loaded: nothing is written, the state is
 * dropped, and `exclusive` runs the operation again on a fresh copy. // added for cleanup
 */
export class StaleError extends Error {
  constructor() {
    super("This collection was changed in another tab. Try again.");
    this.name = "StaleError";
  }
}

/** How often an operation that met a StaleError runs again before the error reaches the caller. */
const STALE_RETRIES = 3;

const genOf = (p: Pick<ProjectRecord, "entityGen"> | undefined): number => p?.entityGen ?? 0;

export const newBatch = (): Batch => ({ mentions: [], deleteMentions: [], docs: new Set() });

export const uuid = (): string => {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return (
    "m-" +
    Date.now().toString(36) +
    "-" +
    Math.random().toString(36).slice(2, 12) +
    Math.random().toString(36).slice(2, 12)
  );
};

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function stripUndefined<T extends object>(o: T): T {
  for (const k of Object.keys(o) as Array<keyof T>) if (o[k] === undefined) delete o[k];
  return o;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function isSurrogate(x: unknown): x is Surrogate {
  return typeof x === "object" && x !== null && typeof (x as { kind?: unknown }).kind === "string";
}

// =================================================================================================================
// Store
// =================================================================================================================

export class EntityStore {
  readonly db: PseudoanoDB;
  private readonly states = new Map<string, ProjectState>();
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(database: PseudoanoDB) {
    this.db = database;
  }

  // ---- ids ------------------------------------------------------------------------------------------------------

  eid(projectId: string, rid: string): string {
    return `${projectId}:${rid}`;
  }
  rid(projectId: string, entityId: string): string {
    const p = projectId + ":";
    if (!entityId.startsWith(p)) throw new Error("That entity belongs to another project.");
    return entityId.slice(p.length);
  }

  // ---- mutex ----------------------------------------------------------------------------------------------------

  /**
   * Runs fn after every earlier operation of the project. fn starts from a timer callback: callers may sit inside a
   * Dexie liveQuery (useReplacements → computeReplacements), whose zone follows promise chains and forbids the
   * read-write transactions a first load / rebuild / save needs. A timer callback runs outside any Dexie zone.
   * Across tabs, fn holds the project's Web Lock, so another tab's operations on the collection wait for it (added
   * for cleanup). Where that lock is unavailable (no Web Locks), fn runs again (up to STALE_RETRIES times) when its
   * write met another tab's newer data (StaleError): nothing was written then and the next state() reloads, so every
   * operation must be safe to start over until its first commit.
   */
  exclusive<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(projectId) ?? Promise.resolve();
    const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
    const once = (): Promise<T> =>
      locks?.request ? locks.request(`pseudoano.entities:${this.db.name}:${projectId}`, () => fn()) : fn();
    const attempt = async (): Promise<T> => {
      for (let i = 0; ; i++) {
        try {
          return await once();
        } catch (e) {
          if (!(e instanceof StaleError) || i >= STALE_RETRIES) throw e;
        }
      }
    };
    const run = prev.then(
      () =>
        new Promise<T>((resolve, reject) => {
          setTimeout(() => {
            attempt().then(resolve, reject);
          }, 0);
        }),
    );
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(projectId, tail);
    void tail.then(() => {
      if (this.locks.get(projectId) === tail) this.locks.delete(projectId);
    });
    return run;
  }

  // ---- loading & persistence ----------------------------------------------------------------------------------------

  async project(projectId: string): Promise<ProjectRecord> {
    const p = await this.db.projects.get(projectId);
    if (!p) throw new Error("Project not found (it may have been deleted).");
    return p;
  }

  async docAndProject(docId: string): Promise<{ doc: DocumentRecord; project: ProjectRecord }> {
    const doc = await this.db.documents.get(docId);
    if (!doc) throw new Error("Document not found (it may have been removed).");
    return { doc, project: await this.project(doc.projectId) };
  }

  async text(docId: string): Promise<string> {
    const c: DocContentRecord | undefined = await this.db.contents.get(docId);
    if (!c) throw new Error("The document text is not available yet (still processing?).");
    return c.text;
  }

  newRegistry(project: ProjectRecord): PseudonymRegistry {
    return new PseudonymRegistry({ projectSecret: project.secret, locale: project.settings.pseudonymLocale });
  }

  /**
   * Must run inside the project's mutex, with `project` read inside it (its entityGen tells whether another tab wrote
   * the collection's entity data since this tab's copy was loaded; that copy is then dropped and reloaded).
   */
  async state(project: ProjectRecord): Promise<ProjectState> {
    let hit = this.states.get(project.id);
    if (hit && hit.gen !== genOf(project)) {
      this.evict(hit);
      hit = undefined;
    }
    if (hit) {
      const o = hit.registry.opts;
      if (o.locale !== project.settings.pseudonymLocale || o.projectSecret !== project.secret) {
        // settings changed: new options for entities still to come, every assigned pseudonym kept
        const reg = this.newRegistry(project);
        reg.importState(hit.registry.exportState());
        const ents = hit.resolver.entities();
        reg.registerReal(ents);
        reg.relink(ents);
        hit.registry = reg;
      }
      return hit;
    }
    const st = await this.load(project);
    this.states.set(project.id, st);
    return st;
  }

  private async load(project: ProjectRecord): Promise<ProjectState> {
    const pid = project.id;
    // One snapshot: the generation, the saved row and (below) the live mention count belong together.
    const { rec, gen, live } = await this.db.transaction(
      "r",
      [this.db.projects, this.db.resolvers, this.db.mentions],
      async () => {
        const gen = genOf(await this.db.projects.get(pid));
        const rec = await this.db.resolvers.get(pid);
        // index counts only (no record is deserialized): does the saved resolver know every live mention?
        let live = 0;
        for (const status of ["auto", "accepted", "suggested"] as const)
          live += await this.db.mentions.where("[projectId+status]").equals([pid, status]).count();
        return { rec, gen, live };
      },
    );
    const { st, restored } = this.decodeState(project, rec, gen);
    if ((rec && !restored) || live !== st.resolver.mentionCount) await this.rebuild(st, project);
    const ents = st.resolver.entities();
    st.registry.registerReal(ents);
    st.registry.relink(ents);
    const weak = new Set((rec?.registry as RegistryBlob | undefined)?.weak ?? []);
    for (const e of ents) for (const v of e.variants) if (!weak.has(v)) st.strong.add(v);
    for (const w of weak) if (!st.strong.has(w)) st.weak.add(w);
    return st;
  }

  private decodeState(project: ProjectRecord, rec: ResolverRecord | undefined, gen: number) {
    const st: ProjectState = {
      projectId: project.id,
      resolver: new EntityResolver(),
      registry: this.newRegistry(project),
      imported: [],
      applied: new Map(),
      weak: new Set(),
      strong: new Set(),
      dirty: false,
      gen,
    };
    let restored = false;
    if (rec) {
      try {
        const rs = rec.resolver as ResolverState;
        const blob = rec.registry as RegistryBlob | undefined;
        if (rs?.version !== 1) throw new Error("unsupported resolver state");
        st.resolver = EntityResolver.fromState(rs);
        if (blob?.v === 1) {
          st.registry.importState(blob.state);
          st.imported = blob.imported ?? [];
          st.applied = new Map(blob.applied ?? []);
        }
        restored = true;
      } catch {
        // corrupt / old record: rebuilt from the mentions below
      }
    }
    return { st, restored };
  }

  /** Decode a detached snapshot for a read-only reply lookup. Repairing or saving a resolver belongs to the workspace. */
  async readOutputState(project: ProjectRecord) {
    const rec = await this.db.resolvers.get(project.id);
    const { st, restored } = this.decodeState(project, rec, genOf(project));
    if (restored) {
      const entities = st.resolver.entities();
      st.registry.registerReal(entities);
      st.registry.relink(entities);
    }
    return st;
  }

  noteStrength(st: ProjectState, m: Pick<MentionRecord, "text" | "source" | "score" | "status">): void {
    if (m.source === "model" && m.score !== undefined && m.score < 0.5 && m.status === "auto") {
      if (!st.strong.has(m.text)) st.weak.add(m.text);
    } else {
      st.strong.add(m.text);
      st.weak.delete(m.text);
    }
  }
  isWeak(st: ProjectState, text: string): boolean {
    return st.weak.has(text) && !st.strong.has(text);
  }

  /**
   * Recovery: rebuild the resolver from the stored mentions (documents in upload order), then restore the stored
   * grouping (user merges / splits / assignments) and the locked / ignored flags of the entities.
   */
  private async rebuild(st: ProjectState, project: ProjectRecord): Promise<void> {
    const pid = project.id;
    const resolver = new EntityResolver();
    const oldEntities = new Map(
      (await this.db.entities.where("projectId").equals(pid).toArray()).map((e) => [e.id, e]),
    );
    const groups = new Map<string, string[]>();
    const docs = await this.db.documents.where("projectId").equals(pid).sortBy("addedAt");
    for (const d of docs) {
      const ms = (await this.db.mentions.where("docId").equals(d.id).toArray())
        .filter((m) => m.status !== "rejected")
        .sort((a, b) => a.start - b.start);
      if (!ms.length) continue;
      const text = (await this.db.contents.get(d.id))?.text;
      resolver.addMentions(
        ms.map((m) => ({
          id: m.id,
          docId: m.docId,
          label: m.label,
          text: m.text,
          start: m.start,
          before: text?.slice(Math.max(0, m.start - RESOLVER_CONTEXT), m.start),
        })),
      );
      for (const m of ms)
        if (m.entityId) {
          const g = groups.get(m.entityId);
          if (g) g.push(m.id);
          else groups.set(m.entityId, [m.id]);
        }
    }
    const registry = this.newRegistry(project);
    const prevBlob = (await this.db.resolvers.get(pid))?.registry as RegistryBlob | undefined;
    const claimed = new Set<string>();
    const moved = new Map<string, string>(); // old entity record id → new entity record id
    for (const [oldId, mids] of groups) {
      const counts = new Map<string, number>();
      for (const mid of mids) {
        const e = resolver.entityOf(mid);
        if (e) counts.set(e, (counts.get(e) ?? 0) + 1);
      }
      let target = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (!target) continue;
      if (claimed.has(target))
        target = resolver.split(
          target,
          mids.filter((mid) => resolver.entityOf(mid) === target),
        );
      claimed.add(target);
      for (const mid of mids) if (resolver.entityOf(mid) !== target) resolver.assign(mid, target);
      moved.set(oldId, this.eid(pid, target));
      // keep the pseudonym: the surrogate is stored with the entity record
      const old = oldEntities.get(oldId);
      if (old?.pseudonymLocked) registry.lock(target, old.pseudonym);
      else if (old && isSurrogate(old.surrogate)) registry.adopt(target, old.surrogate);
    }
    st.resolver = resolver;
    st.registry = registry;
    st.imported = prevBlob?.imported ?? [];
    st.applied = new Map();
    // carry "ignored" over to the new entity ids, then rewrite links and entity records
    const ignore = new Set<string>();
    for (const [oldId, mids] of groups) {
      if (!oldEntities.get(oldId)?.ignored) continue;
      const e = resolver.entityOf(mids[0]);
      if (e) ignore.add(e);
    }
    const all = await this.db.mentions.where("projectId").equals(pid).toArray();
    const b = newBatch();
    b.ignore = ignore;
    const docIds = new Set(docs.map((d) => d.id));
    for (const m of all) {
      if (!docIds.has(m.docId)) {
        b.deleteMentions.push(m.id);
        continue;
      } // document gone: orphan
      if (m.status === "rejected") {
        // keep "accept again" pointing at the same entity under its new id
        const to = m.entityId ? moved.get(m.entityId) : undefined;
        if (m.entityId && to !== m.entityId) {
          const x = { ...m, entityId: to };
          if (!to) delete x.entityId;
          b.mentions.push(x);
        }
        continue;
      }
      const l = resolver.link(m.id);
      if (!l) continue;
      const entityId = this.eid(pid, l.entityId);
      if (m.entityId !== entityId) {
        b.mentions.push({ ...m, entityId, linkReason: l.reason, linkConfidence: l.confidence });
        b.docs.add(m.docId);
      }
    }
    // The commit saves the rebuilt resolver row too.
    await this.commit(st, project, b, { dropMissing: true });
  }

  /** The resolver row of `st` as it is now. */
  private record(st: ProjectState): ResolverRecord {
    const blob: RegistryBlob = {
      v: 1,
      state: st.registry.exportState(),
      imported: st.imported,
      applied: [...st.applied],
      weak: [...st.weak],
    };
    return { projectId: st.projectId, resolver: st.resolver.exportState(), registry: blob, updatedAt: Date.now() };
  }

  /**
   * Saves changes that no commit wrote (commit saves the row itself). When the collection or a document it refers to
   * is gone, or another tab wrote the collection's entity data since `st` was loaded, nothing is written and the state
   * is dropped: the next operation reloads it (that tab's row wins; what is lost here is rebuilt on demand).
   */
  async save(st: ProjectState): Promise<void> {
    if (st.timer) {
      clearTimeout(st.timer);
      st.timer = undefined;
    }
    if (!st.dirty) return;
    st.dirty = false;
    const rec = this.record(st);
    const docs = [...st.resolver.documentIds()];
    try {
      // Never writes the state of a deleted collection back, nor one that still holds a deleted document's mentions
      // (another tab deleted it), nor an older copy than another tab's: the same transaction checks all three.
      // added for cleanup
      st.gen = await this.db.transaction("rw", [this.db.projects, this.db.documents, this.db.resolvers], async () => {
        await this.assertCurrent(st, docs);
        await this.db.resolvers.put(rec);
        return this.bump(st);
      });
    } catch (e) {
      if (e instanceof GoneError || e instanceof StaleError) {
        this.evict(st);
        return;
      }
      st.dirty = true;
      console.warn("pseudoano: could not save entity state:", errMsg(e));
    }
  }

  /**
   * Throws GoneError when the project or one of `docIds` no longer exists, StaleError when another tab wrote the
   * project's entity data since `st` was loaded. Call inside a read-write transaction that covers projects and
   * documents. // added for cleanup
   */
  private async assertCurrent(st: ProjectState, docIds: ReadonlyArray<string>): Promise<void> {
    const p = await this.db.projects.get(st.projectId);
    if (!p) throw new GoneError("collection");
    if (docIds.length) {
      const found = await this.db.documents
        .where("id")
        .anyOf([...docIds])
        .primaryKeys();
      if (found.length !== new Set(docIds).size) throw new GoneError("document");
    }
    if (genOf(p) !== st.gen) throw new StaleError();
  }

  /** Writes the next entityGen inside the write's transaction; the caller sets `st.gen` to it once that commits. */
  private async bump(st: ProjectState): Promise<number> {
    const gen = st.gen + 1;
    await this.db.projects.update(st.projectId, { entityGen: gen });
    return gen;
  }

  scheduleSave(st: ProjectState): void {
    st.dirty = true;
    if (st.timer) return;
    st.timer = setTimeout(() => {
      st.timer = undefined;
      if (this.states.get(st.projectId) !== st) return;
      void this.exclusive(st.projectId, () => this.save(st));
    }, SAVE_DEBOUNCE_MS);
  }

  /** Persist pending resolver state of every loaded project (e.g. on page hide). */
  async flushAll(): Promise<void> {
    await Promise.all([...this.states.values()].map((st) => this.exclusive(st.projectId, () => this.save(st))));
  }

  /** Persist and drop the in-memory state of a project (project deleted / closed). */
  async dropProject(projectId: string): Promise<void> {
    await this.exclusive(projectId, async () => {
      const st = this.states.get(projectId);
      if (st?.timer) clearTimeout(st.timer);
      this.states.delete(projectId);
    });
  }

  /** Forgets the in-memory state of a project if `st` is still the current one; the next operation reloads it. */
  evict(st: ProjectState): void {
    if (this.states.get(st.projectId) !== st) return;
    if (st.timer) clearTimeout(st.timer);
    this.states.delete(st.projectId);
  }

  // ---- commit: mention writes + entity records + document stats in one transaction --------------------------------

  async commit(
    st: ProjectState,
    project: ProjectRecord,
    b: Batch,
    opts: { dropMissing?: boolean } = {},
  ): Promise<Map<string, ResolvedEntity>> {
    const pid = project.id;
    const ents = st.resolver.entities();
    st.registry.registerReal(ents);
    const byRid = new Map(ents.map((e) => [e.id, e]));
    const importIgnore = this.applyImports(st, ents);
    for (const r of b.ignore ?? []) importIgnore.add(r);
    // Documents the written state refers to: the batch's mentions, the resolver's, and what the caller requires.
    const docs = new Set<string>(b.requireDocs ?? []);
    for (const m of b.mentions) docs.add(m.docId);
    for (const d of st.resolver.documentIds()) docs.add(d);
    try {
      const scope = [this.db.projects, this.db.mentions, this.db.entities, this.db.documents, this.db.resolvers];
      st.gen = await this.db.transaction("rw", scope, async () => {
        // A deleted collection or document is never written back, nor an older copy over another tab's changes
        // (added for cleanup).
        await this.assertCurrent(st, [...docs]);
        if (b.deleteMentions.length) await this.db.mentions.bulkDelete(b.deleteMentions);
        if (b.mentions.length) await this.db.mentions.bulkPut(b.mentions);
        await this.syncEntityRecords(st, pid, ents, importIgnore, opts.dropMissing ?? false);
        for (const docId of b.docs) await this.refreshDocStats(docId);
        // The resolver row goes with the mentions it describes: another tab that loads now never sees them disagree
        // (which would rebuild the resolver and renumber entities). After syncEntityRecords, which may re-assign
        // pseudonyms.
        await this.db.resolvers.put(this.record(st));
        return this.bump(st);
      });
      if (st.timer) clearTimeout(st.timer);
      st.timer = undefined;
      st.dirty = false;
    } catch (e) {
      // the in-memory resolver is now ahead of the database: forget it, the next operation reloads (and rebuilds)
      if (st.timer) clearTimeout(st.timer);
      if (this.states.get(pid) === st) this.states.delete(pid);
      if (e instanceof GoneError || e instanceof StaleError) throw e;
      throw new Error(`Could not save the changes: ${errMsg(e)}`);
    }
    return byRid;
  }

  private async syncEntityRecords(
    st: ProjectState,
    pid: string,
    ents: ResolvedEntity[],
    importIgnore: Set<string>,
    dropMissing: boolean,
  ): Promise<void> {
    const prevList = await this.db.entities.where("projectId").equals(pid).toArray();
    const prev = new Map(prevList.map((e) => [e.id, e]));
    const recs = new Map<string, EntityRecord>();
    for (const e of ents) {
      const id = this.eid(pid, e.id);
      const p = prev.get(id);
      recs.set(
        e.id,
        stripUndefined<EntityRecord>({
          id,
          projectId: pid,
          label: e.label,
          canonical: e.canonical,
          variants: e.variants,
          index: e.index,
          pseudonym: st.registry.pseudonym(e),
          pseudonymLocked: st.registry.isLocked(e.id) || undefined,
          ignored: (dropMissing ? false : p?.ignored) || importIgnore.has(e.id) || undefined,
          mentionCount: e.mentionIds.length,
          docCount: e.docIds.length,
          needsReview: e.needsReview || undefined,
          reviewReasons: e.reviewReasons?.length ? e.reviewReasons : undefined,
        }),
      );
    }
    // pseudonyms must stay unique: an imported / locked one wins, the other entity gets a new one
    const seen = new Map<string, string>();
    for (const e of ents) {
      const r = recs.get(e.id)!;
      const k = bucketOf(e.label) + "\u0001" + matchKey(r.pseudonym);
      const other = seen.get(k);
      if (other === undefined) {
        seen.set(k, e.id);
        continue;
      }
      const loser = st.registry.isLocked(e.id) || st.applied.has(e.id) ? other : e.id;
      if (st.registry.isLocked(loser)) continue;
      st.registry.forget(loser);
      const le = ents.find((x) => x.id === loser)!;
      recs.get(loser)!.pseudonym = st.registry.pseudonym(le);
      if (loser === other) seen.set(k, e.id);
    }
    for (const [rid, r] of recs) {
      const sur = st.registry.peek(rid);
      if (sur) r.surrogate = sur;
    }
    const puts: EntityRecord[] = [];
    for (const r of recs.values()) {
      const p = prev.get(r.id);
      if (!p || !sameJson(stripUndefined({ ...p }), r)) puts.push(r);
    }
    const alive = new Set([...recs.values()].map((r) => r.id));
    let dels = prevList.filter((p) => !alive.has(p.id)).map((p) => p.id);
    if (dels.length) {
      // Safety net (added for cleanup): a record that a stored live mention still points at is never deleted, so a
      // resolver that missed some mentions cannot take their entities, numbers and pseudonyms with it. The mismatch
      // is repaired by the rebuild on the next load (live mention count ≠ the resolver's).
      const pointed = new Set<string>();
      await this.db.mentions
        .where("entityId")
        .anyOf(dels)
        .each((m) => {
          if (m.status !== "rejected" && m.entityId) pointed.add(m.entityId);
        });
      if (pointed.size) dels = dels.filter((id) => !pointed.has(id));
    }
    if (puts.length) await this.db.entities.bulkPut(puts);
    if (dels.length) await this.db.entities.bulkDelete(dels);
  }

  private async refreshDocStats(docId: string): Promise<void> {
    const ms = await this.db.mentions.where("docId").equals(docId).toArray();
    let mentions = 0,
      suggested = 0;
    const byLabel: Partial<Record<PiiLabel, number>> = {};
    for (const m of ms) {
      if (m.status === "suggested") suggested++;
      if (!APPLIED_STATUSES.has(m.status)) continue;
      mentions++;
      byLabel[m.label] = (byLabel[m.label] ?? 0) + 1;
    }
    await this.db.documents
      .where("id")
      .equals(docId)
      .modify((d) => {
        d.stats = { ...(d.stats ?? {}), mentions, byLabel, suggested };
      });
  }

  // ---- imports ------------------------------------------------------------------------------------------------------

  /** Applies imported key-file entries to entities that have not got one yet. Returns entities to mark ignored. */
  private applyImports(st: ProjectState, ents: ResolvedEntity[]): Set<string> {
    const ignore = new Set<string>();
    if (!st.imported.length) return ignore;
    const byKey = new Map<string, number>();
    const byForm = new Map<string, number>();
    st.imported.forEach((x, i) => {
      if (x.key) byKey.set(x.bucket + "\u0001" + x.key, i);
      for (const k of x.keys) if (!byForm.has(x.bucket + "\u0001" + k)) byForm.set(x.bucket + "\u0001" + k, i);
    });
    for (const e of ents) {
      if (st.applied.has(e.id)) continue;
      const b = bucketOf(e.label);
      let idx = byKey.get(b + "\u0001" + e.key);
      if (idx === undefined)
        for (const v of [e.canonical, ...e.variants]) {
          idx = byForm.get(b + "\u0001" + matchKey(v));
          if (idx !== undefined) break;
        }
      if (idx === undefined) continue;
      const x = st.imported[idx];
      st.applied.set(e.id, idx);
      if (x.surrogate && !x.locked) st.registry.adopt(e.id, x.surrogate);
      else {
        st.registry.unlock(e.id);
        st.registry.lock(e.id, x.pseudonym);
      }
      if (x.ignored) ignore.add(e.id);
      st.dirty = true;
    }
    return ignore;
  }

  // ---- mention helpers ----------------------------------------------------------------------------------------------

  private input(m: MentionRecord, text: string | undefined): ResolverInput & { id: string } {
    return {
      id: m.id,
      docId: m.docId,
      label: m.label,
      text: m.text,
      start: m.start,
      before: text?.slice(Math.max(0, m.start - RESOLVER_CONTEXT), m.start),
    };
  }

  applyLink(pid: string, m: MentionRecord, l: MentionLink): void {
    m.entityId = this.eid(pid, l.entityId);
    m.linkReason = l.reason;
    m.linkConfidence = l.confidence;
  }

  /** Adds mentions to the resolver: direct links where given, the rest resolved together. */
  link(
    st: ProjectState,
    pid: string,
    text: string | undefined,
    items: Array<{ m: MentionRecord; entity?: string; reason?: LinkReason; confidence?: number }>,
  ): Map<string, MentionLink> {
    const links = new Map<string, MentionLink>();
    const rest: MentionRecord[] = [];
    for (const it of items) {
      if (it.entity && st.resolver.hasEntity(it.entity)) {
        const l = st.resolver.addLinked(this.input(it.m, text), it.entity, it.reason ?? "manual", it.confidence ?? 1);
        links.set(it.m.id, l);
      } else rest.push(it.m);
    }
    if (rest.length) {
      const ls = st.resolver.addMentions(rest.map((m) => this.input(m, text)));
      ls.forEach((l, i) => links.set(rest[i].id, l));
    }
    for (const it of items) {
      const l = links.get(it.m.id);
      if (l) this.applyLink(pid, it.m, l);
    }
    return links;
  }

  /** Re-reads the resolver links of the given mention records (after merge / split / assign). */
  relinked(st: ProjectState, pid: string, ms: MentionRecord[]): MentionRecord[] {
    const out: MentionRecord[] = [];
    for (const m of ms) {
      const l = st.resolver.link(m.id);
      if (!l) continue;
      const entityId = this.eid(pid, l.entityId);
      if (m.entityId === entityId && m.linkReason === l.reason && m.linkConfidence === l.confidence) continue;
      out.push({ ...m, entityId, linkReason: l.reason, linkConfidence: l.confidence });
    }
    return out;
  }

  async mention(mentionId: string): Promise<MentionRecord> {
    const m = await this.db.mentions.get(mentionId);
    if (!m) throw new Error("Mention not found (it may have been removed).");
    return m;
  }

  async entity(entityId: string): Promise<EntityRecord> {
    const e = await this.db.entities.get(entityId);
    if (!e) throw new Error("Entity not found (it may have been merged or removed).");
    return e;
  }
}
