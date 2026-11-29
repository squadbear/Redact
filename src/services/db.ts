// IndexedDB schema (Dexie). Shared by all services. Bump the version + add an upgrade when changing indexes.
// Large data is split into separate tables so lists never load it: files (original bytes), contents (full text +
// DOCX viewer model), pages (PDF geometry, ~12 bytes/char).
//
// Incognito sessions ("/app/?incognito", src/services/workspace.ts) get the same schema on an in-memory IndexedDB
// (fake-indexeddb, loaded only then), so every service works unchanged while nothing reaches the browser's storage.
import Dexie, { type DexieOptions, type Table, type Transaction } from "dexie";
import type { PseudoSettings } from "../core/pseudo/policy";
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
    // v3 (added for incognito / indexed default): the default output mode changed from "pseudonym" to "indexed".
    // Collections still on the untouched old default follow it; customized ones (settings, or realistic pseudonyms
    // the user locked / imported from a key file) are kept as they are. See migrateDefaultOutputMode.
    this.version(3).stores({}).upgrade(migrateDefaultOutputMode);
  }
}

// ------------------------------------------------------------------------------------------------ v3 migration

/**
 * Output settings as stored up to DB v2. They also had `labelNames` (Polish label names, since removed; readers ignore
 * it, see stripRemovedSettings in src/core/pseudo/policy.ts).
 */
export type PseudoSettingsV2 = PseudoSettings & { labelNames: Record<string, string> };

/**
 * DEFAULT_SETTINGS of src/core/pseudo/policy.ts as shipped up to DB v2 (a frozen copy on purpose: later changes to
 * the defaults must not change which stored settings count as "untouched").
 */
export const LEGACY_DEFAULT_OUTPUT_V2: Readonly<PseudoSettingsV2> = Object.freeze({
  mode: "pseudonym",
  perLabel: { DATE_TIME: "keep", FINANCIAL_AMOUNT: "keep", PERSON_ROLE_OR_TITLE: "keep" },
  redact: { char: "█", preserveLength: true, fixedLength: 6, keepWhitespace: true },
  labelTemplate: "[{label}]",
  indexedTemplate: "[{label}_{n}]",
  labelNames: {},
  dates: { shift: false, minDays: 30, maxDays: 365, keepWeekday: true },
  amounts: { mode: "keep", minFactor: 0.6, maxFactor: 1.4 },
  pseudonymFallback: "label",
}) as PseudoSettingsV2;

/** Structural equality of JSON-like values (key order ignored; `undefined` members count as absent). */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((v, i) => deepEqual(v, bb[i]));
  }
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  if (ka.length !== kb.length) return false;
  return ka.every(
    (k) => Object.hasOwn(b, k) && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

/** True when stored output settings are exactly the pre-v3 default (i.e. the user never customized them). */
export function isLegacyDefaultOutput(output: unknown): boolean {
  return deepEqual(output, LEGACY_DEFAULT_OUTPUT_V2);
}

/** True when a stored resolver row holds pseudonyms imported from a key file (RegistryBlob.imported, entities.ts). */
function hasImportedPseudonyms(r: ResolverRecord | undefined): boolean {
  const imported = (r?.registry as { imported?: unknown } | null | undefined)?.imported;
  return Array.isArray(imported) && imported.length > 0;
}

/**
 * v3 upgrade. A collection moves from "pseudonym" to the new default "indexed" only when nothing shows the user relies
 * on realistic pseudonyms:
 *   - its output settings are exactly the pre-v3 default (LEGACY_DEFAULT_OUTPUT_V2), and
 *   - none of its entities has a pseudonym the user typed / locked (EntityRecord.pseudonymLocked), and
 *   - it never imported pseudonyms from a key file (resolver state).
 * Locked and imported pseudonyms only take effect in "pseudonym" mode, so they count as customizing the output.
 */
export async function migrateDefaultOutputMode(tx: Transaction): Promise<void> {
  const customized = new Set<string>();
  await tx
    .table<EntityRecord, string>("entities")
    .toCollection()
    .each((e) => {
      if (e.pseudonymLocked) customized.add(e.projectId);
    });
  await tx
    .table<ResolverRecord, string>("resolvers")
    .toCollection()
    .each((r) => {
      if (hasImportedPseudonyms(r)) customized.add(r.projectId);
    });
  await tx
    .table<ProjectRecord, string>("projects")
    .toCollection()
    .modify((p) => {
      if (!customized.has(p.id) && p.settings && isLegacyDefaultOutput(p.settings.output))
        p.settings.output.mode = "indexed";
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
