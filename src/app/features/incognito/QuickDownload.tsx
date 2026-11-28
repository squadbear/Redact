import { Download, FileArchive, HeartPulse, ScanLine, SearchX, SlidersHorizontal } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "@/app/lib/cn";
import { downloadBlob } from "@/app/lib/download";
import { errorMessage, formatPageList, plural } from "@/app/lib/format";
import { useUi } from "@/app/state/ui";
import { Button, Dialog, DialogContent, IconButton, Kbd, Tooltip, toast } from "@/app/ui";
import type { OutputMode } from "@/core/types";
import {
  type DocumentRecord,
  type MentionRecord,
  services,
  useDocuments,
  useProject,
  useProjectMentions,
} from "@/services";
import {
  fixableIssues,
  type QuickDownloadPlan,
  type QuickIssue,
  quickDownloadPlan,
  quickExportOptions,
  quickResult,
} from "./quick-export";
import { useLeakAlert, useSessionDownloads } from "./store";

/** Applies status changes in chunks (same pattern as the review queue's "Accept all"). */
const CHUNK = 50;

/**
 * The incognito session's primary action: one click exports the document (or all of them as a .zip) with the
 * session's output mode, true PDF redaction, clean DOCX and scrubbed metadata, then reports the leak self-check.
 * When a one-click result would silently keep personal data (scanned pages, suggested sensitive phrases) or redact
 * nothing, the click asks first (state "attention").
 */
export function QuickDownloadButton({ compact = false }: { compact?: boolean }) {
  const projectId = useUi((s) => s.projectId);
  const project = useProject(projectId);
  const docs = useDocuments(projectId);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const mode = project?.settings.output.mode ?? "redact";
  const plan = quickDownloadPlan(docs, mode);
  const actionable = plan.state === "ready" || plan.state === "attention";
  const enabled = actionable && !busy && !!projectId;
  // Suggested mentions to apply from the "Before you download" dialog: loaded while the plan has any, so they are
  // there when the dialog opens.
  const mentions = useProjectMentions(plan.issues.some((i) => i.kind === "suggested") ? projectId : undefined);

  const download = async (kept: readonly QuickIssue[], blackedOutPages: number) => {
    if (!projectId) return;
    setBusy(true);
    useLeakAlert.getState().dismiss();
    try {
      const summary = await services.exportDocuments(projectId, quickExportOptions(plan.docIds, mode, plan.kind));
      downloadBlob(summary.blob, summary.fileName);
      useSessionDownloads.getState().record();
      const r = quickResult(summary, kept, blackedOutPages);
      if (r.alert) useLeakAlert.getState().show({ tone: r.tone === "danger" ? "danger" : "warn", ...r.alert });
      const show = r.tone === "danger" ? toast.error : r.tone === "warning" ? toast.warning : toast.success;
      show(r.title, { description: r.description, duration: r.tone === "success" ? undefined : 20_000 });
    } catch (e) {
      toast.error("Download failed", { description: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const onClick = () => {
    if (!enabled) return;
    if (plan.state === "attention") {
      setAsking(true);
      return;
    }
    void download([], blackedOutCount(docs ?? [], plan.docIds));
  };

  const processing = plan.state === "processing";
  const attention = plan.state === "attention";
  return (
    <div className="flex items-center gap-1">
      <Tooltip
        content={
          actionable ? (
            <span className="flex max-w-80 items-center gap-2">
              {plan.hint} <Kbd keys={["Mod", "S"]} />
            </span>
          ) : (
            plan.hint
          )
        }
      >
        <Button
          size="sm"
          onClick={onClick}
          aria-label={plan.label}
          aria-disabled={!enabled || undefined}
          aria-busy={busy || processing || undefined}
          aria-haspopup={attention ? "dialog" : undefined}
          data-testid="quick-download"
          data-state={plan.state}
          className={cn(
            "h-7 border-0 bg-text font-semibold text-bg shadow-raised hover:bg-text/90 active:bg-text/85",
            compact && "h-11 min-w-11",
            !enabled && "cursor-not-allowed opacity-55 hover:bg-text",
          )}
        >
          {busy || processing ? (
            <span
              aria-hidden
              className="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent"
            />
          ) : plan.kind === "all" ? (
            <FileArchive />
          ) : (
            <Download />
          )}
          <span className="max-sm:sr-only">{plan.label}</span>
          {attention && !busy && (
            <span
              aria-hidden
              data-testid="quick-download-attention"
              className="-mr-0.5 size-2 rounded-full bg-warn ring-2 ring-text"
            />
          )}
        </Button>
      </Tooltip>
      {!compact && (
        <IconButton
          size="icon-sm"
          label="More export options…"
          icon={<SlidersHorizontal />}
          onClick={() => useUi.getState().openDialog("export")}
          aria-disabled={!docs?.length || undefined}
          className="aria-disabled:opacity-45"
        />
      )}
      {asking && projectId && (
        <AttentionDialog
          plan={plan}
          mentions={mentions}
          mode={mode}
          docs={docs ?? []}
          onClose={() => setAsking(false)}
          onDownload={(kept, blackedOut) => {
            setAsking(false);
            void download(kept, blackedOut);
          }}
        />
      )}
    </div>
  );
}

/** Scanned pages of the exported documents that are blacked out (with `extra` pages about to be). */
function blackedOutCount(
  docs: readonly DocumentRecord[],
  docIds: readonly string[],
  extra: ReadonlyMap<string, readonly number[]> = new Map(),
): number {
  let n = 0;
  for (const d of docs) {
    if (!docIds.includes(d.id) || d.format !== "pdf") continue;
    const off = new Set([...(d.redactFullPages ?? []), ...(extra.get(d.id) ?? [])]);
    n += (d.needsOcrPages ?? []).filter((p) => off.has(p)).length;
  }
  return n;
}

function fixLabel(issues: readonly QuickIssue[]): string {
  const fix = fixableIssues(issues);
  const scans = fix.filter((i) => i.kind === "scanned");
  const suggested = fix.some((i) => i.kind === "suggested");
  if (scans.length && suggested) return "Redact all and download";
  if (scans.length) {
    const pages = scans.flatMap((i) => (i.kind === "scanned" ? i.pages : []));
    return pages.length === 1 ? `Black out page ${pages[0] + 1} and download` : "Black out scans and download";
  }
  return "Redact them too and download";
}

/** "Before you download": what a one-click download would keep, with one action that fixes it. */
function AttentionDialog({
  plan,
  mentions,
  mode,
  docs,
  onClose,
  onDownload,
}: {
  plan: QuickDownloadPlan;
  /** The session's mentions (only needed for "suggested" issues). */
  mentions: readonly MentionRecord[] | undefined;
  mode: OutputMode;
  docs: readonly DocumentRecord[];
  onClose(): void;
  onDownload(kept: readonly QuickIssue[], blackedOutPages: number): void;
}) {
  const [fixing, setFixing] = useState(false);
  const issues = plan.issues;
  const fix = fixableIssues(issues);
  const verb = mode === "redact" ? "redacted" : "replaced";

  const fixAndDownload = async () => {
    if (fix.some((i) => i.kind === "suggested") && !mentions) {
      toast.message("Still loading the suggestions", { description: "Try again in a moment." });
      return;
    }
    setFixing(true);
    try {
      const extra = new Map<string, number[]>();
      for (const i of fix) {
        if (i.kind !== "scanned") continue;
        const d = docs.find((x) => x.id === i.docId);
        const pages = [...new Set([...(d?.redactFullPages ?? []), ...i.pages])].sort((a, b) => a - b);
        await services.setRedactFullPages(i.docId, pages);
        extra.set(i.docId, i.pages);
      }
      const suggestedDocs = new Set(fix.filter((i) => i.kind === "suggested").map((i) => i.docId));
      const ids = (mentions ?? [])
        .filter((m) => m.status === "suggested" && suggestedDocs.has(m.docId))
        .map((m) => m.id);
      for (let i = 0; i < ids.length; i += CHUNK) {
        await Promise.all(ids.slice(i, i + CHUNK).map((id) => services.setMentionStatus(id, "accepted")));
      }
      onDownload([], blackedOutCount(docs, plan.docIds, extra));
    } catch (e) {
      toast.error("Couldn't apply the changes", { description: errorMessage(e) });
      setFixing(false);
    }
  };

  const review = () => {
    const first = issues[0];
    const ui = useUi.getState();
    if (first) ui.setDoc(first.docId);
    ui.setPanel("review");
    onClose();
  };

  const many = new Set(issues.map((i) => i.docId)).size > 1 || plan.kind === "all";
  const nothingOnly = !fix.length;
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o && !fixing) onClose();
      }}
    >
      <DialogContent
        size="md"
        title="Before you download"
        description={
          nothingOnly
            ? "The download would contain no replacements."
            : `A one-click download would keep personal data that isn't ${verb} yet.`
        }
        data-testid="quick-download-attention-dialog"
        footer={
          <>
            <Button variant="ghost" className="mr-auto" disabled={fixing} onClick={review}>
              Review
            </Button>
            {nothingOnly ? (
              <Button
                variant="primary"
                autoFocus
                onClick={() => onDownload(issues, blackedOutCount(docs, plan.docIds))}
              >
                <Download /> Download anyway
              </Button>
            ) : (
              <>
                <Button
                  variant="secondary"
                  disabled={fixing}
                  onClick={() => onDownload(fix, blackedOutCount(docs, plan.docIds))}
                >
                  Download as is
                </Button>
                <Button variant="primary" autoFocus loading={fixing} onClick={() => void fixAndDownload()}>
                  <Download /> {fixLabel(issues)}
                </Button>
              </>
            )}
          </>
        }
      >
        <ul className="flex flex-col gap-2">
          {issues.map((i) => (
            <IssueRow key={`${i.kind}:${i.docId}`} issue={i} showName={many} verb={verb} />
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

function IssueRow({ issue, showName, verb }: { issue: QuickIssue; showName: boolean; verb: string }) {
  let icon: ReactNode, title: string, body: string;
  if (issue.kind === "scanned") {
    icon = <ScanLine />;
    title =
      issue.pages.length === 1
        ? `Page ${issue.pages[0] + 1} is a scanned image`
        : `Pages ${formatPageList(issue.pages)} are scanned images`;
    body = `There is no text layer to read, so ${issue.pages.length === 1 ? "its" : "their"} content was not checked or ${verb}. Blacking out removes the whole page.`;
  } else if (issue.kind === "suggested") {
    icon = <HeartPulse />;
    title = `${plural(issue.count, "sensitive phrase")} only suggested`;
    body = `Health or criminal-record wording (special-category data). Suggestions are not ${verb} until you apply them.`;
  } else {
    icon = <SearchX />;
    title = "Nothing was found to redact";
    body = "No personal data was detected or marked. The file would only have its metadata removed.";
  }
  return (
    <li className="flex gap-3 rounded-lg border border-border bg-panel px-3 py-2.5" data-issue={issue.kind}>
      <span
        className={cn(
          "mt-0.5 grid size-7 shrink-0 place-items-center rounded-md [&_svg]:size-4",
          issue.kind === "nothing" ? "bg-subtle text-muted" : "bg-warn/15 text-warn",
        )}
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium leading-snug">
          {title}
          {showName && <span className="font-normal text-muted"> · {issue.docName}</span>}
        </p>
        <p className="mt-0.5 text-xs leading-snug text-muted">{body}</p>
      </div>
    </li>
  );
}

/** Cmd/Ctrl+S in an incognito session = the quick download (registered by the shell). */
export function triggerQuickDownload(): void {
  document.querySelector<HTMLButtonElement>("[data-testid=quick-download]:not([aria-disabled])")?.click();
}
