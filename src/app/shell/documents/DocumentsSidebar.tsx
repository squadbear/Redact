import { useVirtualizer } from "@tanstack/react-virtual";
import { FilePlus2, FileText, PanelLeftClose } from "lucide-react";
import { type KeyboardEvent, useCallback, useMemo, useRef, useState } from "react";
import { openFilePicker } from "@/app/features/upload";
import { downloadBlob } from "@/app/lib/download";
import { errorMessage, formatCount, formatDuration, plural } from "@/app/lib/format";
import { useUi } from "@/app/state/ui";
import { ConfirmDialog, EmptyState, IconButton, Kbd, Progress, SearchInput, Skeleton, toast } from "@/app/ui";
import { type DocumentRecord, services, useDocuments, useEntities, useJobs } from "@/services";
import { DocumentRow, type DocumentRowActions } from "./DocumentRow";
import { summarize } from "./doc-status";

const ROW_H = 56;
const ROW_GAP = 2;

const MIME: Record<DocumentRecord["format"], string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
};

export interface DocumentsSidebarProps {
  onCollapse?(): void;
  onAddFiles?(): void;
  onRemoved?(docId: string): void;
  listLabel?: string;
}

export function DocumentsSidebar({
  onCollapse,
  onAddFiles = openFilePicker,
  onRemoved,
  listLabel = "Documents in collection",
}: DocumentsSidebarProps) {
  const projectId = useUi((s) => s.projectId);
  const docId = useUi((s) => s.docId);
  const setDoc = useUi((s) => s.setDoc);
  const docs = useDocuments(projectId);
  const entities = useEntities(projectId);
  const jobs = useJobs();
  const [filter, setFilter] = useState("");
  const [removing, setRemoving] = useState<DocumentRecord>();
  // Reprocessing a processed document drops its review decisions (manual marks included): confirm first.
  const [reprocessing, setReprocessing] = useState<DocumentRecord>();
  const [busy, setBusy] = useState(false);
  const docsRef = useRef(docs);
  docsRef.current = docs;

  const sorted = useMemo(
    () => (docs ? [...docs].sort((a, b) => a.addedAt - b.addedAt || a.name.localeCompare(b.name)) : []),
    [docs],
  );
  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? sorted.filter((d) => d.name.toLowerCase().includes(q)) : sorted;
  }, [sorted, filter]);
  const summary = useMemo(() => summarize(sorted, jobs), [sorted, jobs]);

  const actions = useMemo<DocumentRowActions>(
    () => ({
      open: (id) => setDoc(id),
      reprocess: (id) => {
        const doc = docsRef.current?.find((d) => d.id === id);
        if (doc?.status === "ready") setReprocessing(doc);
        else reprocessNow(id);
      },
      cancel: (id) => {
        services
          .cancelDocument(id)
          .catch((e: unknown) => toast.error("Couldn't cancel", { description: errorMessage(e) }));
      },
      remove: (doc) => setRemoving(doc),
      download: (doc) => {
        services
          .getFileBytes(doc.id)
          .then((bytes) => downloadBlob(new Blob([bytes], { type: MIME[doc.format] }), doc.name))
          .catch((e: unknown) => toast.error("Couldn't read the original", { description: errorMessage(e) }));
      },
    }),
    [setDoc],
  );

  const confirmReprocess = () => {
    if (reprocessing) reprocessNow(reprocessing.id);
    setReprocessing(undefined);
  };

  const confirmRemove = async () => {
    if (!removing) return;
    setBusy(true);
    try {
      await services.removeDocument(removing.id);
      onRemoved?.(removing.id);
      if (useUi.getState().docId === removing.id) setDoc(undefined);
      toast.success(`Removed “${removing.name}”`);
      setRemoving(undefined);
    } catch (e) {
      toast.error("Couldn't remove the document", { description: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_H + ROW_GAP,
    overscan: 8,
  });

  const selectedIndex = visible.findIndex((d) => d.id === docId);
  const focusIndex = selectedIndex >= 0 ? selectedIndex : 0;

  const onRowKey = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      const i = visible.findIndex((d) => d.id === (e.currentTarget.dataset.docId ?? ""));
      if (i < 0) return;
      let next = -1;
      if (e.key === "ArrowDown") next = Math.min(visible.length - 1, i + 1);
      else if (e.key === "ArrowUp") next = Math.max(0, i - 1);
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = visible.length - 1;
      else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        setDoc(visible[i].id);
        return;
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        setRemoving(visible[i]);
        return;
      }
      if (next < 0) return;
      e.preventDefault();
      setDoc(visible[next].id);
      virtualizer.scrollToIndex(next, { align: "auto" });
      requestAnimationFrame(() => document.getElementById(`doc-row-${visible[next].id}`)?.focus());
    },
    [visible, setDoc, virtualizer],
  );

  return (
    <aside aria-label="Documents" className="flex h-full min-h-0 flex-col bg-panel">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border pl-3 pr-1.5">
        <h2 className="text-[13px] font-semibold">Documents</h2>
        {docs && <span className="tnum text-xs text-muted">{formatCount(docs.length)}</span>}
        <div className="ml-auto flex items-center">
          <IconButton
            label="Add documents"
            shortcut={<Kbd keys={["Mod", "O"]} />}
            icon={<FilePlus2 />}
            size="icon-sm"
            onClick={onAddFiles}
          />
          {onCollapse && (
            <IconButton
              label="Hide documents"
              shortcut={<Kbd>[</Kbd>}
              icon={<PanelLeftClose />}
              size="icon-sm"
              onClick={onCollapse}
            />
          )}
        </div>
      </div>

      {docs === undefined ? (
        <div className="flex flex-col gap-2 p-3">
          <Skeleton className="h-12" />
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-11" />
          ))}
        </div>
      ) : (
        <>
          <div className="grid shrink-0 grid-cols-4 gap-px border-b border-border bg-border">
            <Stat label="Docs" value={summary.documents} />
            <Stat label="Pages" value={summary.pages} />
            <Stat label="Entities" value={entities?.length} />
            <Stat label="Mentions" value={summary.mentions} />
          </div>
          {summary.processing > 0 && (
            <div className="flex shrink-0 flex-col gap-1.5 border-b border-border px-3 py-2.5">
              <div className="tnum flex items-center justify-between text-xs">
                <span className="font-medium">Processing {plural(summary.processing, "document")}</span>
                {summary.etaSeconds !== undefined && (
                  <span className="text-muted">~{formatDuration(summary.etaSeconds)} left</span>
                )}
              </div>
              <Progress
                value={summary.progress}
                indeterminate={summary.progress === undefined || summary.progress === 0}
                aria-label="Collection progress"
              />
            </div>
          )}
          {sorted.length > 6 && (
            <div className="shrink-0 px-2 pt-2">
              <SearchInput
                size="sm"
                value={filter}
                onValueChange={setFilter}
                placeholder="Filter documents"
                aria-label="Filter documents"
              />
            </div>
          )}
          {visible.length === 0 ? (
            sorted.length === 0 ? (
              <EmptyState
                size="sm"
                icon={<FileText />}
                title="No documents yet"
                description="Drop PDF, DOCX, text or Markdown files anywhere in the window."
                className="flex-1"
              />
            ) : (
              <EmptyState
                size="sm"
                title="No matches"
                description={`Nothing matches “${filter}”.`}
                className="flex-1"
              />
            )
          ) : (
            <div
              ref={scrollRef}
              role="listbox"
              aria-label={listLabel}
              className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5"
            >
              <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
                {virtualizer.getVirtualItems().map((v) => {
                  const d = visible[v.index];
                  return (
                    <DocumentRow
                      key={d.id}
                      doc={d}
                      job={jobs[d.id]}
                      selected={d.id === docId}
                      actions={actions}
                      tabIndex={v.index === focusIndex ? 0 : -1}
                      onKeyDown={onRowKey}
                      style={{ top: v.start, height: ROW_H }}
                    />
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => {
          if (!o) setRemoving(undefined);
        }}
        destructive
        loading={busy}
        title={`Remove “${removing?.name ?? ""}”?`}
        description="The file and everything derived from it are deleted from this browser. Entities that also appear in other documents are kept."
        confirmLabel="Remove"
        onConfirm={() => void confirmRemove()}
      />
      <ConfirmDialog
        open={!!reprocessing}
        onOpenChange={(o) => {
          if (!o) setReprocessing(undefined);
        }}
        title={`Reprocess “${reprocessing?.name ?? ""}”?`}
        description="Detection runs again from scratch. Review decisions for this document (marked text, accepted or rejected mentions) are discarded; settings and the allow-list are kept."
        confirmLabel="Reprocess"
        onConfirm={confirmReprocess}
      />
    </aside>
  );
}

function reprocessNow(id: string): void {
  services
    .reprocessDocument(id)
    .catch((e: unknown) => toast.error("Couldn't reprocess", { description: errorMessage(e) }));
}

function Stat({ label, value }: { label: string; value: number | undefined }) {
  return (
    <div className="flex flex-col gap-0.5 bg-panel px-3 py-2">
      <span className="tnum text-[13px] font-semibold leading-tight">
        {value === undefined ? "–" : formatCount(value)}
      </span>
      <span className="text-[11px] leading-tight text-muted">{label}</span>
    </div>
  );
}
