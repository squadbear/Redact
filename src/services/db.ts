// IndexedDB schema (Dexie). Shared by all services. Bump the version + add an upgrade when changing indexes.
// Large data is split into separate tables so lists never load it: files (original bytes), contents (full text +
// DOCX viewer model), pages (PDF geometry, ~12 bytes/char).
//
// Incognito sessions ("/app/?incognito", src/services/workspace.ts) get the same schema on an in-memory IndexedDB
// (fake-indexeddb, loaded only then), so every service works unchanged while nothing reaches the browser's storage.
import Dexie, { type DexieOptions, type Table, type Transaction } from "dexie";
import { makeSettings } from "../core/pseudo/policy";
import type {
  DocContentRecord,
  DocumentRecord,
  EntityRecord,
  FileRecord,
  MentionRecord,
  PageRecord,
  ProjectRecord,
  ResolverRecord,
} from "./contracts";
import { isIncognito } from "./workspace";

export const DB_NAME = "pseudoano";
/** Name of the in-memory database of an incognito session (never created in the browser's IndexedDB). */
export const INCOGNITO_DB_NAME = "pseudoano-incognito";

export class PseudoanoDB extends Dexie {
  projects!: Table<ProjectRecord, string>;
  documents!: Table<DocumentRecord, string>;
  files!: Table<FileRecord, string>;
  contents!: Table<DocContentRecord, string>;
  pages!: Table<PageRecord, [string, number]>;
  mentions!: Table<MentionRecord, string>;
  entities!: Table<EntityRecord, string>;
  resolvers!: Table<ResolverRecord, string>;

  /** `options` (added for incognito): e.g. { indexedDB, IDBKeyRange } of an in-memory implementation. */
  constructor(name = DB_NAME, options?: DexieOptions) {
    super(name, options);
    this.version(1).stores({
      projects: "id, updatedAt",
      documents: "id, projectId, [projectId+addedAt], status",
      files: "docId",
      contents: "docId",
      pages: "[docId+index], docId",
      mentions: "id, projectId, docId, entityId, [docId+start], [projectId+status]",
      entities: "id, projectId, [projectId+label]",
      resolvers: "projectId",
    });
    // v2 (added by services): duplicate detection on upload (same bytes within a project).
    this.version(2).stores({
      documents: "id, projectId, [projectId+addedAt], status, [projectId+sha256]",
    });
    this.version(3).stores({});
    this.version(4).stores({}).upgrade(migrateOutputModes);
  }
}

async function migrateOutputModes(tx: Transaction): Promise<void> {
  await tx
    .table("projects")
    .toCollection()
    .modify((project) => {
      project.settings.output = makeSettings(project.settings.output);
      delete project.settings.pseudonymLocale;
    });
  // The retired registry also held the resolver's weak-match list. Keep those detection decisions.
  await tx
    .table("resolvers")
    .toCollection()
    .modify((record) => {
      if (Array.isArray(record.registry?.weak)) record.weak = record.registry.weak;
    });
}

// ------------------------------------------------------------------------------------------------ incognito

/** The original postMessage, kept on the prototype itself so every module instance (HMR, tests) sees one state. */
const UNMUTED = Symbol.for("pseudoano.broadcastChannel.unmutedPost");
type MutableChannel = BroadcastChannel & { [UNMUTED]?: BroadcastChannel["postMessage"] };

/**
 * An incognito page never talks to the other tabs of the origin. Dexie posts the keys every transaction touched (ids,
 * content hashes, offsets) on a BroadcastChannel ("x-storagemutated-1" in dexie 4), and nothing else in the page uses
 * BroadcastChannel, so every post from this page is dropped: no dependency on Dexie's internal channel name. Its own
 * live queries are notified in-tab and keep working. Workers have their own globals and are not affected.
 */
export function muteBroadcastChannels(): void {
  if (typeof BroadcastChannel === "undefined") return;
  const proto = BroadcastChannel.prototype as MutableChannel;
  if (Object.hasOwn(proto, UNMUTED)) return;
  proto[UNMUTED] = proto.postMessage;
  proto.postMessage = function postMessage(this: BroadcastChannel, _message: unknown) {
    /* incognito: dropped */
  };
}

/** Test hook: undo muteBroadcastChannels (the patch is global to the JS realm). */
export function __unmuteBroadcastChannelsForTests(): void {
  if (typeof BroadcastChannel === "undefined") return;
  const proto = BroadcastChannel.prototype as MutableChannel;
  if (!Object.hasOwn(proto, UNMUTED)) return;
  proto.postMessage = proto[UNMUTED]!;
  delete proto[UNMUTED];
}

/**
 * A PseudoanoDB that lives only in this JS realm's memory (fake-indexeddb with its own factory: nothing is shared
 * with, or written to, the browser's IndexedDB). Loaded on demand so the normal app never downloads it.
 */
export async function createMemoryDB(name = INCOGNITO_DB_NAME): Promise<PseudoanoDB> {
  const { IDBFactory: MemoryFactory, IDBKeyRange: MemoryKeyRange } = await import("fake-indexeddb");
  muteBroadcastChannels();
  return new PseudoanoDB(name, { indexedDB: new MemoryFactory(), IDBKeyRange: MemoryKeyRange });
}

/**
 * Singleton for the app: the browser's IndexedDB normally, an in-memory database in an incognito session. Tests
 * construct their own PseudoanoDB with fake-indexeddb.
 */
export const db: PseudoanoDB = isIncognito() ? await createMemoryDB() : new PseudoanoDB();
