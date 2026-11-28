import { Ban, CircleAlert, Clock, Download, Eye, RotateCw, ScanText, Square, Tag, Trash2 } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, memo } from "react";
import { cn } from "@/app/lib/cn";
import { formatCount, formatDuration, formatPageList, plural } from "@/app/lib/format";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  Progress,
  Spinner,
  Tooltip,
} from "@/app/ui";
import { markdownExtension } from "@/core/ingest/format";
import type { DocumentRecord, JobProgress } from "@/services";
import { docProgress, isProcessing, STATUS_TEXT } from "./doc-status";

export interface DocumentRowActions {
  open(id: string): void;
  reprocess(id: string): void;
  cancel(id: string): void;
  remove(doc: DocumentRecord): void;
  download(doc: DocumentRecord): void;
}

export interface DocumentRowProps {
  doc: DocumentRecord;
  job?: JobProgress;
  selected: boolean;
  actions: DocumentRowActions;
  style?: CSSProperties;
  onKeyDown?(e: KeyboardEvent<HTMLDivElement>): void;
  tabIndex?: number;
}

const FORMAT_STYLE = {
  pdf: "bg-danger/10 text-danger",
  docx: "bg-pii-person/15 text-pii-person",
  txt: "bg-subtle text-muted",
} as const;

/** Format badge; a Markdown file (a "txt" document) shows "md". */
export function FormatIcon({ format, name }: { format: DocumentRecord["format"]; name: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid h-8 w-7 shrink-0 place-items-center rounded-md text-[8.5px] font-bold uppercase tracking-wide",
        FORMAT_STYLE[format] ?? FORMAT_STYLE.txt,
      )}
    >
      {format === "txt" && markdownExtension(name) ? "md" : format}
    </span>
  );
}

/**
 * Icon for pages without a text layer (scans, pictures of text): they are not analysed, so personal data in them is
 * not detected. Shown in the documents list and the export dialog; quiet once every such page is blacked out.
 */
export function ScanBadge({ doc }: { doc: Pick<DocumentRecord, "needsOcrPages" | "redactFullPages"> }) {
  const pages = doc.needsOcrPages ?? [];
  if (!pages.length) return null;
  const blackedOut = new Set(doc.redactFullPages ?? []);
  const open = pages.filter((p) => !blackedOut.has(p));
  const content = open.length
    ? `${plural(open.length, "page")} without a text layer (page ${formatPageList(open)}): personal data in images is not detected. Black ${open.length === 1 ? "it" : "them"} out on export (open the document) or OCR the file first.`
    : `${plural(pages.length, "scanned page")} (page ${formatPageList(pages)}) blacked out on export.`;
  return (
    <Tooltip content={content}>
      <span
        className={cn("inline-flex shrink-0", open.length ? "text-warn" : "text-muted/80")}
        aria-label={open.length ? "Scanned pages not analysed" : "Scanned pages blacked out"}
      >
        <ScanText className="size-3.5" />
      </span>
    </Tooltip>
  );
}

export const DocumentRow = memo(function DocumentRow({
  doc,
  job,
  selected,
  actions,
  style,
  onKeyDown,
  tabIndex = -1,
}: DocumentRowProps) {
  const processing = isProcessing(doc.status);
  const status = job?.status ?? doc.status;
  const progress = docProgress(doc, job);
  const meta = doc.metadata?.length ?? 0;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          role="option"
          aria-selected={selected}
          id={`doc-row-${doc.id}`}
          tabIndex={tabIndex}
          data-doc-id={doc.id}
          style={style}
          onClick={() => actions.open(doc.id)}
          onKeyDown={onKeyDown}
          className={cn(
            "focus-ring group absolute inset-x-0 flex h-14 cursor-default items-center gap-2.5 rounded-lg px-2 outline-none -outline-offset-2",
            selected ? "bg-accent/10 dark:bg-accent/15" : "hover:bg-subtle",
          )}
        >
          <FormatIcon format={doc.format} name={doc.name} />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <span
                className={cn("truncate text-[13px] leading-tight", selected ? "font-medium text-text" : "text-text")}
                title={doc.name}
              >
                {doc.name}
              </span>
              <ScanBadge doc={doc} />
            </div>
            <div className="flex min-w-0 items-center gap-2">
              <div className="min-w-0 flex-1">
                <RowSubline doc={doc} job={job} status={status} progress={progress} actions={actions} />
              </div>
              {meta > 0 && status === "ready" && (
                <Tooltip
                  content={`${plural(meta, "metadata field")} (author, title…) may contain personal data. Always scrubbed on export.`}
                >
                  <span
                    className="inline-flex shrink-0 items-center gap-0.5 text-[11px] text-muted/80"
                    aria-label={`${meta} metadata fields with personal data`}
                  >
                    <Tag className="size-3" />
                    {meta}
                  </span>
                </Tooltip>
              )}
            </div>
          </div>
          <RowTrailing doc={doc} processing={processing} />
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        <ContextMenuItem icon={<Eye />} onSelect={() => actions.open(doc.id)}>
          Open
        </ContextMenuItem>
        {processing ? (
          <ContextMenuItem icon={<Square />} onSelect={() => actions.cancel(doc.id)}>
            Cancel processing
          </ContextMenuItem>
        ) : (
          <ContextMenuItem icon={<RotateCw />} onSelect={() => actions.reprocess(doc.id)}>
            Reprocess
          </ContextMenuItem>
        )}
        <ContextMenuItem icon={<Download />} onSelect={() => actions.download(doc)}>
          Download original
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem icon={<Trash2 />} destructive onSelect={() => actions.remove(doc)}>
          Remove…
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
});

function RowSubline({
  doc,
  job,
  status,
  progress,
  actions,
}: {
  doc: DocumentRecord;
  job?: JobProgress;
  status: DocumentRecord["status"];
  progress?: number;
  actions: DocumentRowActions;
}) {
  if (status === "error") {
    return (
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-danger">
        <CircleAlert className="size-3.5 shrink-0" />
        <span className="truncate" title={doc.error}>
          {doc.error ?? "Processing failed"}
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            actions.reprocess(doc.id);
          }}
          className="focus-ring ml-auto shrink-0 rounded px-1 text-[11px] font-medium text-text hover:bg-subtle"
        >
          Retry
        </button>
      </div>
    );
  }
  if (status === "cancelled") {
    return (
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
        <Ban className="size-3.5 shrink-0" />
        <span className="truncate">Cancelled</span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            actions.reprocess(doc.id);
          }}
          className="focus-ring ml-auto shrink-0 rounded px-1 text-[11px] font-medium text-text hover:bg-subtle"
        >
          Restart
        </button>
      </div>
    );
  }
  if (status === "queued") {
    return (
      <div className="flex items-center gap-1.5 text-xs text-muted">
        <Clock className="size-3.5" />
        Queued{doc.pageCount ? ` · ${plural(doc.pageCount, "page")}` : ""}
      </div>
    );
  }
  if (status === "extracting" || status === "resolving" || status === "detecting") {
    const total = job?.total ?? doc.progress?.total;
    const done = job?.done ?? doc.progress?.done;
    return (
      <div className="flex min-w-0 items-center gap-2 text-xs text-muted">
        <Progress
          value={progress}
          indeterminate={status !== "detecting" || progress === undefined}
          size="xs"
          className="w-16 shrink-0"
          aria-label={STATUS_TEXT[status]}
        />
        <span className="tnum truncate">
          {STATUS_TEXT[status]}
          {status === "detecting" && total ? ` ${formatCount(done)}/${formatCount(total)}` : ""}
          {status === "detecting" && job?.etaSeconds !== undefined ? ` · ${formatDuration(job.etaSeconds)}` : ""}
        </span>
      </div>
    );
  }
  return (
    <div className="tnum flex min-w-0 items-center gap-1 truncate text-xs text-muted">
      {doc.pageCount !== undefined && <span>{plural(doc.pageCount, "page")}</span>}
      {doc.stats && (
        <>
          <span aria-hidden>·</span>
          <span>{plural(doc.stats.mentions, "mention")}</span>
        </>
      )}
    </div>
  );
}

function RowTrailing({ doc, processing }: { doc: DocumentRecord; processing: boolean }) {
  if (processing && doc.status !== "queued")
    return <Spinner size={14} className="text-accent" label={STATUS_TEXT[doc.status]} />;
  return null;
}
