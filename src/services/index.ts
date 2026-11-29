// Services entry point for the UI: `services` (ServicesApi), the React hooks and the contract types.
// Importing this module resumes interrupted processing once per page load.
import type { ServicesApi } from "./contracts";
import { sweepDetectionCache } from "./detection-cache";
import * as entities from "./entities";
import { exportDocuments } from "./export";
import { ensureModel, getInference } from "./inference";
import * as pipeline from "./pipeline";
import * as project from "./project";
import { restoreReplyWithKey } from "./restore-key";
import {
  clearInferenceCache,
  removeModelFiles,
  requestPersistence,
  storageBreakdown,
  storageEstimate,
} from "./storage";
import { enableCrossTabDeletes, onDataDeleted } from "./storage-events";
import { exportKey, importKey } from "./vault";
import { isIncognito } from "./workspace";

export * from "./contracts";
export * from "./hooks";
export { setModelDefaults } from "./inference";
export { useJobsStore } from "./jobs";
export { errorMessage, queueSnapshot, whenIdle } from "./pipeline";
export {
  DEFAULT_PROJECT_NAME,
  defaultProjectSettings,
  ensureDefaultProject,
  ensureIncognitoProject,
  INCOGNITO_PROJECT_NAME,
} from "./project";
export { KeyPassphraseRequiredError } from "./restore-key";
export { type DeletedData, onDataDeleted, onStorageChanged } from "./storage-events"; // added for cleanup
export { MIN_PASSPHRASE_LENGTH } from "./vault";
export { INCOGNITO_URL, isIncognito } from "./workspace";

export const services: ServicesApi = {
  // projects
  createProject: project.createProject,
  renameProject: project.renameProject,
  async deleteProject(id) {
    await pipeline.cancelProject(id);
    // Drop the in-memory resolver first so a pending debounced save can't re-create its row after the delete.
    await entities.dropProjectEntityState(id);
    await project.deleteProject(id);
  },
  updateProjectSettings: project.updateProjectSettings,

  // documents & pipeline
  addFiles: pipeline.addFiles,
  removeDocument: pipeline.removeDocument,
  reprocessDocument: pipeline.reprocessDocument,
  cancelDocument: pipeline.cancelDocument,
  setRedactFullPages: pipeline.setRedactFullPages,
  addAreaRedaction: pipeline.addAreaRedaction,
  updateAreaRedaction: pipeline.updateAreaRedaction,
  removeAreaRedactions: pipeline.removeAreaRedactions,
  getFileBytes: pipeline.getFileBytes,
  getContent: pipeline.getContent,
  getPages: pipeline.getPages,

  // model
  loadModel: (opts) => ensureModel(opts),
  unloadModel: () => getInference().unload(),

  // review (the entity service keeps document stats current)
  markText: entities.markText,
  markMany: entities.markMany,
  setMentionStatus: entities.setMentionStatus,
  setMentionLabel: entities.setMentionLabel,
  rejectEverywhere: entities.rejectEverywhere,
  assignMention: entities.assignMention,
  splitMention: entities.splitMention,
  mergeEntities: entities.mergeEntities,
  setEntityIgnored: entities.setEntityIgnored,
  setPseudonym: entities.setPseudonym,

  // search
  search: entities.search,
  findMore: entities.findMore,

  // output
  previewReplacements: (docId) => entities.computeReplacements(docId),
  exportDocuments,
  restoreAgentReply: entities.restoreAgentReply,
  restoreReplyWithKey,
  exportKey,
  importKey,

  // storage
  storageEstimate,
  requestPersistence,
  clearInferenceCache,
  storageBreakdown, // added for storage breakdown
  removeModelFiles, // added for storage breakdown
};

const INIT_FLAG = Symbol.for("pseudoano.services.init");

/**
 * Starts background work once per page (guards Vite HMR re-imports). Errors are non-fatal: the UI still works.
 * An incognito session starts empty (in-memory database): it only creates its ephemeral project, there is nothing
 * to resume and no default collection.
 */
function init(): void {
  const g = globalThis as Record<symbol, unknown>;
  if (g[INIT_FLAG]) return;
  if (isIncognito()) {
    g[INIT_FLAG] = true;
    void project.ensureIncognitoProject().catch(() => undefined);
    return;
  }
  if (typeof indexedDB === "undefined") return;
  g[INIT_FLAG] = true;
  void project
    .ensureDefaultProject()
    .then(() => pipeline.resume())
    .catch((e: unknown) => {
      console.warn("pseudoano: could not resume processing:", pipeline.errorMessage(e));
    });
  // Deletes in another tab (added for cleanup): stop processing those documents here and drop the collection's
  // in-memory entity state (it reloads from the database), so nothing of them is written back from this tab.
  enableCrossTabDeletes();
  onDataDeleted((e) => {
    if (!e.remote) return;
    const pid = e.projectId ?? e.fromProject;
    void (async () => {
      if (pid) await entities.dropProjectEntityState(pid);
      await pipeline.stopDeleted(e.docIds);
    })().catch(() => undefined);
  });
  // Rows left by a delete that was interrupted or raced with another tab, and detection-cache rows of documents
  // deleted while the cache was unavailable (added for cleanup).
  setTimeout(() => {
    void project.sweepOrphans().then(() => sweepDetectionCache());
  }, 5_000);
}

init();
