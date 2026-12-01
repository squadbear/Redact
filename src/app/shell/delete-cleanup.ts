// After a collection or document is deleted, nothing in this page may keep pointing at it (added for cleanup):
//   - UI selection (persisted to localStorage "pseudoano.ui.v1" by setProject / setDoc), focus, selected entity /
//     mention, search prefill
//   - Search tab results (hits carry text and context of the deleted documents)
//   - the document-text LRU of the side panels
// The viewer needs nothing here: it is keyed by document id and destroys its pdf.js document and page bitmaps on
// unmount, which clearing ui.docId causes. The jobs store and the entity resolver are cleaned by the services.

import { forgetDocTexts } from "@/app/features/entities/useDocText";
import { hitKey } from "@/app/features/search/model";
import { useSearch } from "@/app/features/search/store";
import { isIncognito } from "@/app/lib/incognito";
import { saveUi, UI_STORAGE_KEY, useUi } from "@/app/state/ui";
import { type DeletedData, onDataDeleted } from "@/services";

export function forgetDeleted({ projectId, docIds }: DeletedData): void {
  const docs = new Set(docIds);
  const ui = useUi.getState();
  const inProject = (entityId: string | undefined) => !!projectId && !!entityId?.startsWith(`${projectId}:`);
  if (projectId && ui.projectId === projectId) ui.setProject(undefined);
  else if (ui.docId && docs.has(ui.docId)) ui.setDoc(undefined);
  else if (!isIncognito() && storedPointsAt(projectId, docs)) saveUi(); // the stored selection is older than the shown one
  const s = useUi.getState();
  useUi.setState({
    ...(s.focus && docs.has(s.focus.docId) ? { focus: undefined } : {}),
    ...(inProject(s.selectedEntityId) ? { selectedEntityId: undefined } : {}),
    ...(s.searchPrefill && inProject(s.searchPrefill.entityId) ? { searchPrefill: undefined } : {}),
  });

  const search = useSearch.getState();
  if (search.hits?.some((h) => docs.has(h.docId)) || inProject(search.entityId)) {
    const hits = search.hits?.filter((h) => !docs.has(h.docId)) ?? null;
    const keep = new Set((hits ?? []).map(hitKey));
    search.set({
      hits: hits?.length ? hits : null,
      selected: new Set([...search.selected].filter((k) => keep.has(k))),
      ...(inProject(search.entityId) ? { entityId: undefined } : {}),
    });
  }

  forgetDocTexts(docs);
}

/** Whether the selection saved in localStorage refers to a deleted collection or document. */
function storedPointsAt(projectId: string | undefined, docs: ReadonlySet<string>): boolean {
  try {
    const raw = localStorage.getItem(UI_STORAGE_KEY);
    if (!raw) return false;
    const s = JSON.parse(raw) as { projectId?: unknown; docId?: unknown } | null;
    return (!!projectId && s?.projectId === projectId) || (typeof s?.docId === "string" && docs.has(s.docId));
  } catch {
    return false;
  }
}

/** Subscribes once at boot (main.tsx). */
export function bindDeleteCleanup(): () => void {
  return onDataDeleted(forgetDeleted);
}
