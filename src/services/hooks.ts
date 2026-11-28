// React hooks over IndexedDB (dexie liveQuery: re-run when the tables/ranges they read change) and the jobs store.
// Hooks never load file blobs, full texts or PDF geometry; use services.getContent / getPages for those.
import Dexie from "dexie";
import { useLiveQuery } from "dexie-react-hooks";
import { useSyncExternalStore } from "react";
import type {
  DocReplacement,
  DocumentRecord,
  EntityRecord,
  MentionRecord,
  ProjectRecord,
  StorageBreakdown,
} from "./contracts";
import { db } from "./db";
import { computeReplacements } from "./entities";
import { getStorageBreakdownSnapshot, refreshStorageBreakdown, subscribeStorageBreakdown } from "./storage";

export { useModelState } from "./inference";
export { useJobs } from "./jobs";

export function useProjects(): ProjectRecord[] | undefined {
  return useLiveQuery(() => db.projects.orderBy("updatedAt").reverse().toArray(), []);
}

export function useProject(id?: string): ProjectRecord | undefined {
  return useLiveQuery(() => (id ? db.projects.get(id) : undefined), [id]);
}

/** Documents of a project, oldest first. */
export function useDocuments(projectId?: string): DocumentRecord[] | undefined {
  return useLiveQuery<DocumentRecord[] | undefined>(
    () =>
      projectId
        ? db.documents
            .where("[projectId+addedAt]")
            .between([projectId, Dexie.minKey], [projectId, Dexie.maxKey])
            .toArray()
        : undefined,
    [projectId],
  );
}

/** Number of documents per collection id (reads the projectId index keys only, never the records). */
export function useDocumentCounts(): Record<string, number> | undefined {
  return useLiveQuery(async () => {
    const out: Record<string, number> = {};
    for (const k of await db.documents.orderBy("projectId").keys()) {
      const id = String(k);
      out[id] = (out[id] ?? 0) + 1;
    }
    return out;
  }, []);
}

export function useDocument(docId?: string): DocumentRecord | undefined {
  return useLiveQuery(() => (docId ? db.documents.get(docId) : undefined), [docId]);
}

/** All mentions of a document (every status), ordered by start offset. */
export function useMentions(docId?: string): MentionRecord[] | undefined {
  return useLiveQuery<MentionRecord[] | undefined>(
    () =>
      docId
        ? db.mentions.where("[docId+start]").between([docId, Dexie.minKey], [docId, Dexie.maxKey]).toArray()
        : undefined,
    [docId],
  );
}

/** Mentions of one entity (when given) or of the whole project, ordered by document then offset. */
export function useProjectMentions(projectId?: string, entityId?: string): MentionRecord[] | undefined {
  return useLiveQuery(async () => {
    if (!projectId) return undefined;
    const rows = entityId
      ? (await db.mentions.where("entityId").equals(entityId).toArray()).filter((m) => m.projectId === projectId)
      : await db.mentions.where("projectId").equals(projectId).toArray();
    return rows.sort((a, b) => (a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : a.start - b.start));
  }, [projectId, entityId]);
}

/** Entities of a project ordered by label, then index. */
export function useEntities(projectId?: string): EntityRecord[] | undefined {
  return useLiveQuery<EntityRecord[] | undefined>(
    () =>
      projectId
        ? db.entities
            .where("[projectId+label]")
            .between([projectId, Dexie.minKey], [projectId, Dexie.maxKey])
            .toArray()
            .then((rows) => rows.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : a.index - b.index)))
        : undefined,
    [projectId],
  );
}

export function useEntity(entityId?: string): EntityRecord | undefined {
  return useLiveQuery(() => (entityId ? db.entities.get(entityId) : undefined), [entityId]);
}

/**
 * Replacement preview of a document; recomputed when its mentions, the project's entities, the project settings
 * or the resolver state change. The explicit key-only reads register those ranges with liveQuery even if
 * computeReplacements awaits something non-Dexie internally (which would end liveQuery's read tracking).
 */
export function useReplacements(docId?: string): DocReplacement[] | undefined {
  return useLiveQuery(async () => {
    if (!docId) return undefined;
    const doc = await db.documents.get(docId);
    if (!doc) return undefined;
    await Promise.all([
      db.projects.get(doc.projectId),
      db.resolvers.where("projectId").equals(doc.projectId).primaryKeys(),
      db.mentions.where("docId").equals(docId).primaryKeys(),
      db.entities.where("projectId").equals(doc.projectId).primaryKeys(),
    ]);
    return computeReplacements(docId);
  }, [docId]);
}

/**
 * What the origin's storage is made of (services.storageBreakdown), shared by every component using it. Measured while
 * mounted: on mount, every 30 s and after deletes / clears / model removal / finished documents. // added for storage breakdown
 */
export function useStorageBreakdown(): {
  value?: StorageBreakdown;
  error?: unknown;
  loading: boolean;
  refresh(): void;
} {
  const s = useSyncExternalStore(subscribeStorageBreakdown, getStorageBreakdownSnapshot, getStorageBreakdownSnapshot);
  return { ...s, refresh: refreshStorageBreakdown };
}
