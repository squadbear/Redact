import { DatabaseZap, KeyRound, Trash2, Upload } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { DeleteProjectDialog } from "@/app/features/projects";
import { cn } from "@/app/lib/cn";
import { errorMessage, formatBytes, plural } from "@/app/lib/format";
import { isIncognito } from "@/app/lib/incognito";
import {
  documentsSource,
  MODEL_KIND_LABEL,
  PERSISTENCE_TEXT,
  releasedText,
  type StoragePart,
  storageParts,
} from "@/app/lib/storage";
import { useUi } from "@/app/state/ui";
import { Button, ConfirmDialog, IconButton, Input, Tooltip, toast } from "@/app/ui";
import {
  type ModelState,
  type ProjectRecord,
  type StorageBreakdown,
  services,
  useDocumentCounts,
  useDocuments,
  useJobs,
  useModelState,
  useProjects,
  useStorageBreakdown,
} from "@/services";
import { type ProjectSettingsHandle, SettingCard, SettingsSection } from "./parts";

export function StorageSection(handle: ProjectSettingsHandle) {
  return isIncognito() ? <IncognitoStorage /> : <BrowserStorage {...handle} />;
}

/** Incognito session: nothing of it is stored; the model files (shared with the main app) are shown read-only. */
function IncognitoStorage() {
  const { value } = useStorageBreakdown();
  const model = useModelState();
  return (
    <SettingsSection title="Storage" description="Nothing from this session is stored in the browser.">
      <SettingCard className="text-[13px]">
        {value ? (
          <ModelFilesRow b={value} model={model} readOnly />
        ) : (
          <p className="px-3 py-2.5 text-xs text-muted">Measuring…</p>
        )}
      </SettingCard>
    </SettingsSection>
  );
}

function BrowserStorage({ project }: ProjectSettingsHandle) {
  const docs = useDocuments(project?.id);
  const projects = useProjects();
  const counts = useDocumentCounts();
  const { value: b, error, refresh } = useStorageBreakdown();
  const model = useModelState();
  const jobs = useJobs();
  const processing = Object.keys(jobs).length > 0;
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmModel, setConfirmModel] = useState(false);
  const [removingModel, setRemovingModel] = useState(false);
  /** The collection being deleted; `open`: it is the open collection (Settings closes after the delete). */
  const [deleting, setDeleting] = useState<{ project: ProjectRecord; documents?: number; open: boolean }>();
  const [importFile, setImportFile] = useState<File>();
  const [passphrase, setPassphrase] = useState("");
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  /** A row of the storage card: focused after Clear / Remove, whose buttons then go away or turn disabled. */
  const partRow = (id: string) => rootRef.current?.querySelector<HTMLElement>(`[data-storage-part="${id}"]`);
  /** After deleting a collection from the list: focus moves to the next row's delete button once the row is gone. */
  const afterDelete = useRef<{ gone: string; next?: string; done?: boolean }>(undefined);
  const focusTarget = (): HTMLElement | null => {
    const root = listRef.current;
    const a = afterDelete.current;
    const next = a?.next ? root?.querySelector<HTMLElement>(`[data-collection="${a.next}"] [data-delete]`) : null;
    return next ?? root?.querySelector<HTMLElement>("button:not([disabled])") ?? null;
  };

  // A model that just loaded may have downloaded files.
  useEffect(() => {
    if (model.status === "ready") refresh();
  }, [model.status, refresh]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: focusTarget reads refs only
  useEffect(() => {
    const a = afterDelete.current;
    if (!a || a.done || deleting || !projects || projects.some((p) => p.id === a.gone)) return;
    a.done = true;
    focusTarget()?.focus();
  }, [projects, deleting]);

  const persist = async () => {
    try {
      const ok = await services.requestPersistence();
      if (ok) toast.success("Storage is now persistent");
      else
        toast.warning("The browser declined", {
          description: "It may grant persistence after you bookmark or install the app.",
        });
      refresh();
    } catch (e) {
      toast.error("Couldn't request persistence", { description: errorMessage(e) });
    }
  };

  const clearCache = async () => {
    setClearing(true);
    try {
      await services.clearInferenceCache();
      toast.success("Detection cache cleared");
      setConfirmClear(false);
    } catch (e) {
      toast.error("Couldn't clear the cache", { description: errorMessage(e) });
    } finally {
      setClearing(false);
    }
  };

  const removeModel = async () => {
    setRemovingModel(true);
    try {
      await services.removeModelFiles();
      toast.success("Model files removed");
      setConfirmModel(false);
    } catch (e) {
      toast.error("Couldn't remove the model files", { description: errorMessage(e) });
    } finally {
      setRemovingModel(false);
    }
  };

  const importKey = async () => {
    if (!project || !importFile) return;
    setImporting(true);
    try {
      const r = await services.importKey(project.id, importFile, passphrase || undefined);
      toast.success(`Imported ${plural(r.entities, "pseudonym")}`);
      setImportFile(undefined);
      setPassphrase("");
    } catch (e) {
      toast.error("Couldn't import the key file", { description: errorMessage(e) });
    } finally {
      setImporting(false);
    }
  };

  const parts = b ? storageParts(b) : [];
  const modelBusy =
    model.status === "loading"
      ? "Wait until the model has loaded."
      : processing
        ? "Wait until processing finishes."
        : undefined;
  const askDelete = (p: ProjectRecord, documents: number | undefined) => {
    afterDelete.current = undefined;
    setDeleting({ project: p, documents, open: p.id === useUi.getState().projectId });
  };
  const onDeleted = (p: ProjectRecord) => {
    // The open collection is gone: close Settings rather than silently show the one the app selects next (checked
    // when the confirm opened: another collection may already be selected by now).
    if (deleting?.open) {
      useUi.getState().openDialog("settings", false);
      return;
    }
    if (!projects) return;
    const i = projects.findIndex((x) => x.id === p.id);
    afterDelete.current = { gone: p.id, next: (projects[i + 1] ?? projects[i - 1])?.id };
  };

  return (
    <div ref={rootRef} className="flex flex-col gap-7">
      <SettingsSection title="Browser storage" description="Everything is kept in this browser only.">
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-3">
          {b ? (
            <>
              <div className="tnum flex items-baseline justify-between text-[13px]">
                <span>
                  <span className="font-semibold">{formatBytes(b.usage)}</span> <span className="text-muted">used</span>
                </span>
                <span className="text-xs text-muted">{formatBytes(Math.max(0, b.quota - b.usage))} available</span>
              </div>
              <StackedBar parts={parts} total={b.quota} />
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs leading-snug text-muted">{PERSISTENCE_TEXT[b.persisted ? "yes" : "no"]}</span>
                {!b.persisted && (
                  <Button size="sm" variant="secondary" onClick={() => void persist()}>
                    Make persistent
                  </Button>
                )}
              </div>
            </>
          ) : (
            <p className="text-xs text-muted">
              {error ? `Storage information unavailable: ${errorMessage(error)}` : "Measuring…"}
            </p>
          )}
        </div>

        {b && (
          <SettingCard className="text-[13px]">
            <ModelFilesRow
              b={b}
              model={model}
              action={
                b.model.bytes > 0 && (
                  <Tooltip content={modelBusy}>
                    <span tabIndex={modelBusy ? 0 : undefined} className="inline-flex">
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-label="Remove model files"
                        disabled={!!modelBusy}
                        onClick={() => setConfirmModel(true)}
                      >
                        <Trash2 /> Remove
                      </Button>
                    </span>
                  </Tooltip>
                )
              }
            />
            <PartRow part={storageParts(b)[1]} detail={documentsSource(b)} />
            {b.detectionCache && (
              <PartRow
                part={{ id: "cache", label: "Detection cache" }}
                note={plural(b.detectionCache.entries, "entry", "entries")}
                action={
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label="Clear detection cache"
                    disabled={b.detectionCache.entries === 0}
                    onClick={() => setConfirmClear(true)}
                  >
                    <DatabaseZap /> Clear
                  </Button>
                }
              />
            )}
          </SettingCard>
        )}
      </SettingsSection>

      <SettingsSection
        title="Collections"
        description="Deleting a collection removes its documents, results and pseudonym key from this browser."
      >
        <div
          ref={listRef}
          className="divide-y divide-border rounded-lg border border-border bg-panel text-[13px]"
          data-testid="storage-collections"
        >
          {projects?.length ? (
            projects.map((p) => (
              <div key={p.id} data-collection={p.id} className="flex min-h-10 items-center gap-3 px-3 py-1.5">
                <span className="min-w-0 flex-1 truncate" title={p.name}>
                  {p.name}
                </span>
                <span className="tnum shrink-0 text-xs text-muted">
                  {counts ? plural(counts[p.id] ?? 0, "document") : ""}
                </span>
                <IconButton
                  label={`Delete “${p.name}”`}
                  icon={<Trash2 />}
                  size="icon-sm"
                  onClick={() => askDelete(p, counts?.[p.id] ?? 0)}
                  data-delete=""
                />
              </div>
            ))
          ) : (
            <p className="px-3 py-2.5 text-xs text-muted">{projects ? "There are no collections." : "Loading…"}</p>
          )}
        </div>
      </SettingsSection>

      {project && (
        <SettingsSection
          title="Pseudonym key"
          description="Restore the original ↔ pseudonym mapping from a key file exported earlier (e.g. to continue a collection in another browser)."
        >
          <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-panel p-3">
            <input
              ref={fileRef}
              type="file"
              accept=".csv,.json,.enc,.key,application/json,text/csv"
              className="hidden"
              onChange={(e) => setImportFile(e.target.files?.[0])}
            />
            <div className="flex items-center gap-2">
              <Button size="sm" variant="secondary" onClick={() => fileRef.current?.click()}>
                <KeyRound /> Choose key file
              </Button>
              <span className="min-w-0 truncate text-xs text-muted">
                {importFile ? importFile.name : "No file chosen"}
              </span>
            </div>
            {importFile && (
              <div className="flex items-center gap-2">
                <Input
                  type="password"
                  size="sm"
                  placeholder="Passphrase (if encrypted)"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  className="max-w-64"
                  autoComplete="off"
                />
                <Button size="sm" variant="primary" loading={importing} onClick={() => void importKey()}>
                  <Upload /> Import
                </Button>
              </div>
            )}
          </div>
        </SettingsSection>
      )}

      {project && (
        <SettingsSection title="Danger zone">
          <div className="flex items-center justify-between gap-4 rounded-lg border border-danger/30 bg-danger/5 px-3 py-2.5">
            <div className="flex min-w-0 flex-col gap-0.5">
              <p className="truncate text-[13px] font-medium" title={project.name}>
                Delete “{project.name}”
              </p>
              <p className="text-xs text-muted">
                {docs?.length
                  ? `Removes ${plural(docs.length, "document")}, entities and the pseudonym key from this browser.`
                  : "Removes the collection and its pseudonym key from this browser."}
              </p>
            </div>
            <Button
              size="sm"
              variant="danger"
              aria-label={`Delete collection “${project.name}”`}
              onClick={() => askDelete(project, docs?.length)}
            >
              <Trash2 /> Delete
            </Button>
          </div>
        </SettingsSection>
      )}

      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title="Clear the detection cache?"
        description="Documents keep their results. Reprocessing will run the model again."
        confirmLabel="Clear cache"
        loading={clearing}
        onConfirm={() => void clearCache()}
        confirmedFocus={() => partRow("cache")}
      />
      <ConfirmDialog
        open={confirmModel}
        onOpenChange={setConfirmModel}
        destructive
        title="Remove the model files?"
        description={`This frees ${formatBytes(b?.model.bytes ?? 0)}. The model downloads again the next time detection runs.`}
        confirmLabel="Remove model files"
        loading={removingModel}
        onConfirm={() => void removeModel()}
        confirmedFocus={() => partRow("model")}
      />
      <DeleteProjectDialog
        open={!!deleting}
        onOpenChange={(o) => {
          if (!o) setDeleting(undefined);
        }}
        project={deleting?.project}
        documentCount={deleting?.documents}
        onDeleted={onDeleted}
        returnFocus={focusTarget}
      />
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ parts

const ROW_GRID = "grid grid-cols-[minmax(0,1fr)_auto_6.5rem] items-center gap-x-3";
const ROW_GRID_NO_ACTION = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3";

/** The known parts as shares of `total` (the quota: the rest of the track is what is still available). */
function StackedBar({ parts, total }: { parts: StoragePart[]; total: number }) {
  const known = parts.reduce((a, p) => a + p.bytes, 0);
  const sum = Math.max(1, total, known);
  const label = parts.map((p) => `${p.label} ${formatBytes(p.bytes)}`).join(", ");
  return (
    <div
      role="img"
      aria-label={total > known ? `${label}, of ${formatBytes(total)}` : label}
      className="flex h-2.5 w-full gap-px overflow-hidden rounded-full bg-subtle"
      data-testid="storage-bar"
    >
      {parts
        .filter((p) => p.bytes > 0)
        .map((p) => (
          <span
            key={p.id}
            className={cn("h-full min-w-[3px]", p.swatch)}
            style={{ width: `${(p.bytes / sum) * 100}%` }}
          />
        ))}
    </div>
  );
}

/**
 * One row of the storage card: legend swatch (bar parts only), name, a short note, size, action; a sentence (`detail`)
 * and sub-rows below. Without `action` the action column is left out (read-only list).
 */
function PartRow({
  part,
  note,
  detail,
  action,
  noActionColumn,
  children,
}: {
  /** `swatch`: the bar segment's colour; undefined keeps an empty slot (alignment), null leaves it out (no bar). */
  part: Pick<StoragePart, "label"> & { id: string; bytes?: number; swatch?: string | null };
  note?: ReactNode;
  detail?: ReactNode;
  action?: ReactNode;
  noActionColumn?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      // Focusable by script only: after an action removed or disabled its button (its text is read out).
      tabIndex={-1}
      className="flex flex-col gap-1 px-3 py-2.5 outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-accent"
      data-storage-part={part.id}
    >
      <div className={noActionColumn ? ROW_GRID_NO_ACTION : ROW_GRID}>
        <div className="flex min-w-0 items-center gap-2.5">
          {part.swatch !== null && <span aria-hidden className={cn("size-2.5 shrink-0 rounded-sm", part.swatch)} />}
          <span className="font-medium">{part.label}</span>
          {note && <span className="truncate text-xs text-muted">{note}</span>}
        </div>
        <span className="tnum text-right font-medium">{part.bytes !== undefined && formatBytes(part.bytes)}</span>
        {!noActionColumn && <div className="flex justify-end">{action}</div>}
      </div>
      {detail && <p className="pl-5 text-xs leading-relaxed text-muted">{detail}</p>}
      {children && <div className="flex flex-col pl-5">{children}</div>}
    </div>
  );
}

/** Model files: total, the cached variants (+ tokenizer) with the one in use marked. */
function ModelFilesRow({
  b,
  model,
  action,
  readOnly,
}: {
  b: StorageBreakdown;
  model: ModelState;
  action?: ReactNode;
  /** No action column (incognito session). */
  readOnly?: boolean;
}) {
  return (
    <PartRow
      // Read-only (incognito) has no bar for a legend swatch to refer to.
      part={readOnly ? { ...storageParts(b)[0], swatch: null } : storageParts(b)[0]}
      note={
        // While loading, the files cached so far (e.g. the tokenizer) already count.
        model.status === "loading"
          ? b.model.bytes === 0
            ? "Downloading…"
            : "Loading…"
          : b.model.bytes === 0
            ? "Downloads the next time detection runs."
            : undefined
      }
      detail={releasedText(b)}
      action={action}
      noActionColumn={readOnly}
    >
      {b.model.groups.map((g) => (
        <div key={g.kind} data-model-kind={g.kind} className={cn(readOnly ? ROW_GRID_NO_ACTION : ROW_GRID, "min-h-7")}>
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate">{MODEL_KIND_LABEL[g.kind]}</span>
            {g.current && <span className="shrink-0 text-xs text-muted">In use</span>}
          </div>
          <span className="tnum text-right text-muted">{formatBytes(g.bytes)}</span>
          {!readOnly && <div />}
        </div>
      ))}
    </PartRow>
  );
}
