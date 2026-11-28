// Make sure a collection exists and one is selected. Uses services.ensureDefaultProject when the services layer
// exports it; otherwise creates one with services.createProject when the project list comes back empty.
// Incognito session: the one ephemeral project of the in-memory database (services.ensureIncognitoProject).
import { useEffect } from "react";
import { isNotImplemented } from "@/app/lib/format";
import { isIncognito } from "@/app/lib/incognito";
import { useUi } from "@/app/state/ui";
import * as servicesModule from "@/services";
import { ensureIncognitoProject, type ProjectRecord, services, useProjects } from "@/services";

export const DEFAULT_COLLECTION_NAME = "My first collection";

type EnsureFn = () => Promise<ProjectRecord | undefined>;

/** Optional services export, looked up dynamically so the UI builds whether or not it exists. */
function ensureFn(): EnsureFn | undefined {
  const key = "ensureDefaultProject";
  const fn = (servicesModule as unknown as Record<string, unknown>)[key];
  return typeof fn === "function" ? (fn as EnsureFn) : undefined;
}

let inflight: Promise<ProjectRecord | undefined> | undefined;

/** Deduplicates concurrent calls (StrictMode double effects, boot + hook). */
export function ensureCollection(): Promise<ProjectRecord | undefined> {
  inflight ??= (async () => {
    if (isIncognito()) return ensureIncognitoProject();
    const ensure = ensureFn();
    if (ensure) return ensure();
    return services.createProject(DEFAULT_COLLECTION_NAME);
  })()
    .catch((e: unknown) => {
      if (!isNotImplemented(e)) throw e;
      return undefined;
    })
    .finally(() => {
      inflight = undefined;
    });
  return inflight;
}

/** Boot-time call (main.tsx): selects the default collection if the UI has none persisted. */
export async function bootCollection(): Promise<void> {
  if (!isIncognito() && !ensureFn()) return;
  try {
    const p = await ensureCollection();
    if (p && !useUi.getState().projectId) useUi.getState().setProject(p.id);
  } catch {
    /* surfaced by useProjectBootstrap */
  }
}

/** Keeps ui.projectId pointing at an existing collection; creates the first one when there are none. */
export function useProjectBootstrap(): void {
  const projects = useProjects();
  const projectId = useUi((s) => s.projectId);
  const setProject = useUi((s) => s.setProject);
  useEffect(() => {
    if (!projects) return;
    if (projects.length === 0) {
      let alive = true;
      ensureCollection().then(
        (p) => {
          if (alive && p) setProject(p.id);
        },
        () => {},
      );
      return () => {
        alive = false;
      };
    }
    if (!projectId || !projects.some((p) => p.id === projectId)) {
      const latest = [...projects].sort((a, b) => b.updatedAt - a.updatedAt)[0];
      setProject(latest.id);
    }
    return undefined;
  }, [projects, projectId, setProject]);
}
