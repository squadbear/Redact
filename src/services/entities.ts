// Entity service: per-project EntityResolver + PseudonymRegistry, every review operation, propagation ("find more"
// across the collection), search, replacement computation and key-file data.
//
// This file is the public entry. The work is split by job:
//  - entity-store.ts     state per project, persistence, the per-project mutex, the commit transaction
//  - entity-pipeline.ts  detections -> mentions, propagation, removing a document
//  - entity-review.ts    review operations
//  - entity-search.ts    search and "find more"
//  - entity-output.ts    replacements and key-file data

import type { OutputMode, PiiLabel } from "../core/types";
import type {
  DetectedSpan,
  DocReplacement,
  MarkRequest,
  MentionRecord,
  RestoreReplyMode,
  SearchHit,
  SearchQuery,
} from "./contracts";
import { db as defaultDb, type PseudoanoDB } from "./db";
import type { KeyFileData } from "./entity-output";
import * as output from "./entity-output";
import * as pipeline from "./entity-pipeline";
import * as review from "./entity-review";
import * as searching from "./entity-search";
import { EntityStore } from "./entity-store";

export type { KeyFileData } from "./entity-output";
export { SENSITIVE_RULE } from "./entity-pipeline";
export { normalizeForm } from "./entity-store";

export class EntityService {
  private readonly store: EntityStore;

  constructor(database: PseudoanoDB) {
    this.store = new EntityStore(database);
  }

  // ---- pipeline -------------------------------------------------------------------------------------------------
  ingestDetections(
    projectId: string,
    docId: string,
    text: string,
    spans: DetectedSpan[],
  ): Promise<{ mentions: number }> {
    return pipeline.ingestDetections(this.store, projectId, docId, text, spans);
  }
  propagateAfterDocument(projectId: string, docId: string): Promise<{ added: number }> {
    return pipeline.propagateAfterDocument(this.store, projectId, docId);
  }
  removeDocumentFromProject(projectId: string, docId: string, opts: { forget?: boolean } = {}): Promise<void> {
    return pipeline.removeDocumentFromProject(this.store, projectId, docId, opts);
  }

  // ---- review ---------------------------------------------------------------------------------------------------
  markText(req: MarkRequest): Promise<MentionRecord> {
    return review.markText(this.store, req);
  }
  markMany(reqs: MarkRequest[], strict = false): Promise<string[]> {
    return review.markMany(this.store, reqs, strict);
  }
  setMentionStatus(mentionId: string, status: "accepted" | "rejected"): Promise<void> {
    return review.setMentionStatus(this.store, mentionId, status);
  }
  setMentionLabel(mentionId: string, label: PiiLabel): Promise<void> {
    return review.setMentionLabel(this.store, mentionId, label);
  }
  rejectEverywhere(mentionId: string): Promise<number> {
    return review.rejectEverywhere(this.store, mentionId);
  }
  assignMention(mentionId: string, entityId: string): Promise<void> {
    return review.assignMention(this.store, mentionId, entityId);
  }
  splitMention(mentionId: string): Promise<string> {
    return review.splitMention(this.store, mentionId);
  }
  mergeEntities(targetId: string, sourceIds: string[]): Promise<void> {
    return review.mergeEntities(this.store, targetId, sourceIds);
  }
  setEntityIgnored(entityId: string, ignored: boolean): Promise<void> {
    return review.setEntityIgnored(this.store, entityId, ignored);
  }
  setPseudonym(entityId: string, pseudonym: string | null): Promise<void> {
    return review.setPseudonym(this.store, entityId, pseudonym);
  }

  // ---- search ---------------------------------------------------------------------------------------------------
  search(projectId: string, q: SearchQuery, limit = 500): Promise<SearchHit[]> {
    return searching.search(this.store, projectId, q, limit);
  }
  findMore(entityId: string, limit = 1_000): Promise<SearchHit[]> {
    return searching.findMore(this.store, entityId, limit);
  }

  // ---- output ---------------------------------------------------------------------------------------------------
  computeReplacements(docId: string, modeOverride?: OutputMode): Promise<DocReplacement[]> {
    return output.computeReplacements(this.store, docId, modeOverride);
  }
  restoreAgentReply(projectId: string, text: string, mode?: RestoreReplyMode) {
    return output.restoreAgentReply(this.store, projectId, text, mode);
  }
  exportKeyData(projectId: string, modeOverride?: OutputMode): Promise<KeyFileData> {
    return output.exportKeyData(this.store, projectId, modeOverride);
  }
  importKeyData(projectId: string, data: KeyFileData): Promise<{ entities: number }> {
    return output.importKeyData(this.store, projectId, data);
  }

  // ---- state ----------------------------------------------------------------------------------------------------
  /** Persist pending resolver state of every loaded project (e.g. on page hide). */
  flushAll(): Promise<void> {
    return this.store.flushAll();
  }
  /** Persist and drop the in-memory state of a project (project deleted / closed). */
  dropProject(projectId: string): Promise<void> {
    return this.store.dropProject(projectId);
  }
}

// =================================================================================================================
// Default instance (app database) and the function API used by src/services
// =================================================================================================================

export function createEntityService(database: PseudoanoDB): EntityService {
  return new EntityService(database);
}

const service = new EntityService(defaultDb);
if (typeof addEventListener === "function") {
  try {
    addEventListener("pagehide", () => {
      void service.flushAll();
    });
  } catch {
    /* not a window */
  }
}

export const ingestDetections = (
  projectId: string,
  docId: string,
  text: string,
  spans: DetectedSpan[],
): Promise<{ mentions: number }> => service.ingestDetections(projectId, docId, text, spans);
export const propagateAfterDocument = (projectId: string, docId: string): Promise<{ added: number }> =>
  service.propagateAfterDocument(projectId, docId);
export const removeDocumentFromProject = (
  projectId: string,
  docId: string,
  opts?: { forget?: boolean },
): Promise<void> => service.removeDocumentFromProject(projectId, docId, opts);
export const markText = (req: MarkRequest): Promise<MentionRecord> => service.markText(req);
export const markMany = (reqs: MarkRequest[]): Promise<string[]> => service.markMany(reqs);
export const setMentionStatus = (mentionId: string, status: "accepted" | "rejected"): Promise<void> =>
  service.setMentionStatus(mentionId, status);
export const setMentionLabel = (mentionId: string, label: PiiLabel): Promise<void> =>
  service.setMentionLabel(mentionId, label);
export const rejectEverywhere = (mentionId: string): Promise<number> => service.rejectEverywhere(mentionId);
export const assignMention = (mentionId: string, entityId: string): Promise<void> =>
  service.assignMention(mentionId, entityId);
export const splitMention = (mentionId: string): Promise<string> => service.splitMention(mentionId);
export const mergeEntities = (targetId: string, sourceIds: string[]): Promise<void> =>
  service.mergeEntities(targetId, sourceIds);
export const setEntityIgnored = (entityId: string, ignored: boolean): Promise<void> =>
  service.setEntityIgnored(entityId, ignored);
export const setPseudonym = (entityId: string, pseudonym: string | null): Promise<void> =>
  service.setPseudonym(entityId, pseudonym);
export const search = (projectId: string, q: SearchQuery, limit?: number): Promise<SearchHit[]> =>
  service.search(projectId, q, limit);
export const findMore = (entityId: string): Promise<SearchHit[]> => service.findMore(entityId);
export const computeReplacements = (docId: string, modeOverride?: OutputMode): Promise<DocReplacement[]> =>
  service.computeReplacements(docId, modeOverride);
export const restoreAgentReply = (projectId: string, text: string, mode?: RestoreReplyMode) =>
  service.restoreAgentReply(projectId, text, mode);
export const exportKeyData = (projectId: string, modeOverride?: OutputMode): Promise<KeyFileData> =>
  service.exportKeyData(projectId, modeOverride);
export const importKeyData = (projectId: string, data: KeyFileData): Promise<{ entities: number }> =>
  service.importKeyData(projectId, data);
/** Persist pending entity state (all projects). // added by review-logic */
export const flushEntityState = (): Promise<void> => service.flushAll();
/** Drop a project's in-memory resolver (call after deleting a project). // added by review-logic */
export const dropProjectEntityState = (projectId: string): Promise<void> => service.dropProject(projectId);
