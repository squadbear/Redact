// In-page notifications about stored data (added for storage breakdown / cleanup). No imports on purpose: the
// pipeline, project and storage services all use it without import cycles.
//
//   storage changed  something was written or deleted: the storage breakdown re-measures (debounced by its store)
//   data deleted     a collection or documents are gone: UI state that still points at them is cleared, and other
//                    tabs of the app hear about it too (BroadcastChannel, enableCrossTabDeletes): they stop processing
//                    those documents and drop in-memory state that refers to them

export interface DeletedData {
  /** Set when a whole collection was deleted. */
  projectId?: string;
  docIds: string[];
  /** The collection the removed documents belonged to (document removals). */
  fromProject?: string;
  /** The delete happened in another tab of the app. */
  remote?: boolean;
}

const CHANNEL = "pseudoano.data-deleted";
let channel: BroadcastChannel | undefined;

const changed = new Set<() => void>();
const deleted = new Set<(e: DeletedData) => void>();

export function onStorageChanged(cb: () => void): () => void {
  changed.add(cb);
  return () => {
    changed.delete(cb);
  };
}

export function notifyStorageChanged(): void {
  for (const cb of [...changed]) {
    try {
      cb();
    } catch {
      /* a listener's failure must not break the caller */
    }
  }
}

export function onDataDeleted(cb: (e: DeletedData) => void): () => void {
  deleted.add(cb);
  return () => {
    deleted.delete(cb);
  };
}

function emitDeleted(e: DeletedData): void {
  for (const cb of [...deleted]) {
    try {
      cb(e);
    } catch {
      /* a listener's failure must not break the caller */
    }
  }
  notifyStorageChanged();
}

export function notifyDataDeleted(e: DeletedData): void {
  emitDeleted(e);
  try {
    channel?.postMessage({ projectId: e.projectId, docIds: e.docIds, fromProject: e.fromProject });
  } catch {
    /* channel closed */
  }
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/**
 * Shares deletes with the app's other tabs. Only the persistent app enables it: an incognito session's data is its own
 * (its ids mean nothing elsewhere) and it must never act on the main app's.
 */
export function enableCrossTabDeletes(): void {
  if (channel || typeof BroadcastChannel === "undefined") return;
  try {
    channel = new BroadcastChannel(CHANNEL);
  } catch {
    return;
  }
  // Node (tests): do not keep the process alive.
  (channel as BroadcastChannel & { unref?: () => void }).unref?.();
  channel.onmessage = (ev: MessageEvent<unknown>) => {
    const d = ev.data as Partial<Record<keyof DeletedData, unknown>> | null;
    if (!d || !Array.isArray(d.docIds)) return;
    const docIds = d.docIds.filter((x): x is string => typeof x === "string");
    const projectId = str(d.projectId);
    const fromProject = str(d.fromProject);
    emitDeleted({
      ...(projectId ? { projectId } : {}),
      docIds,
      ...(fromProject ? { fromProject } : {}),
      remote: true,
    });
  };
}

/** Test hook. */
export function __disableCrossTabDeletesForTests(): void {
  channel?.close();
  channel = undefined;
}
