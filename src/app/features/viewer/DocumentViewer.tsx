// One open document: loads its content, derives the visible mentions once, and hosts the shared interaction layer
// (hover card, mention popover, selection toolbar, j/k navigation, the area tool's keys) for whichever view is active.

import { FileWarning, Loader2 } from "lucide-react";
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorMessage } from "@/app/lib/format";
import { isTypingTarget } from "@/app/lib/platform";
import { useUi } from "@/app/state/ui";
import { EmptyState, Progress } from "@/app/ui";
import { LABEL_GROUP, type LabelGroup, type PiiLabel } from "@/core/types";
import {
  type DocContentRecord,
  type DocumentRecord,
  type MentionRecord,
  services,
  useMentions,
  useReplacements,
} from "@/services";
import { run } from "./actions";
import { type HoverTarget, MentionHoverCard } from "./interactions/MentionHoverCard";
import { MentionPopover, type PopoverTarget } from "./interactions/MentionPopover";
import { SelectionToolbar } from "./interactions/SelectionToolbar";
import { stepMention, topLabels, visibleSorted } from "./model/mentions";
import { Notices } from "./Notices";
import { PdfView } from "./pdf/PdfView";
import { TextView } from "./text/TextView";
import { clickGuard, elementAnchor, type ViewerSelection, type ViewHandle } from "./types";
import { ViewerToolbar } from "./ViewerToolbar";
import "./viewer.css";

const EMPTY: MentionRecord[] = [];
const QUICK_FALLBACK: PiiLabel[] = ["PERSON_NAME", "ORGANIZATION_NAME", "POSTAL_ADDRESS", "PERSON_IDENTIFIER"];
const PENDING = new Set(["queued", "extracting"]);

function useDocContent(doc: DocumentRecord): { content?: DocContentRecord; error?: string; pending: boolean } {
  const [state, setState] = useState<{ content?: DocContentRecord; error?: string }>({});
  const pending = PENDING.has(doc.status);
  // biome-ignore lint/correctness/useExhaustiveDependencies: deliberately re-runs only when the listed values change
  useEffect(() => {
    if (pending && !state.content) return;
    let alive = true;
    services.getContent(doc.id).then(
      (content) => {
        if (alive) setState({ content });
      },
      (e: unknown) => {
        if (alive) setState({ error: errorMessage(e) });
      },
    );
    return () => {
      alive = false;
    };
    // Re-read once extraction finishes, and on each status change while the content is still missing.
  }, [doc.id, pending, state.content ? "loaded" : doc.status]);
  return { ...state, pending: pending && !state.content };
}

export function DocumentViewer({ doc }: { doc: DocumentRecord }) {
  const { content, error, pending } = useDocContent(doc);
  if (error)
    return (
      <EmptyState icon={<FileWarning />} title="Could not load this document" description={error} className="h-full" />
    );
  if (doc.status === "error" && !content) {
    return (
      <EmptyState
        icon={<FileWarning />}
        title="Processing failed"
        description={doc.error ?? "The document could not be processed."}
        className="h-full"
      />
    );
  }
  if (pending || !content) {
    const p = doc.progress;
    return (
      <div className="grid h-full place-items-center p-8">
        <div className="flex w-64 flex-col items-center gap-3 text-center">
          <Loader2 className="size-5 animate-spin text-muted" />
          <p className="text-sm font-medium">{pending ? "Extracting text…" : "Loading document…"}</p>
          <p className="truncate text-xs text-muted">{doc.name}</p>
          {p && p.total > 0 && <Progress value={p.done / p.total} aria-label="Progress" />}
        </div>
      </div>
    );
  }
  return <LoadedViewer doc={doc} content={content} />;
}

function LoadedViewer({ doc, content }: { doc: DocumentRecord; content: DocContentRecord }) {
  const mentionsAll = useMentions(doc.id) ?? EMPTY;
  const mode = useUi((s) => s.viewerMode);
  const layout = useUi((s) => s.viewerLayout);
  const zoom = useUi((s) => s.zoom);
  const hiddenGroups = useUi((s) => s.hiddenGroups);
  const showRejected = useUi((s) => s.showRejected);
  const selectedMentionId = useUi((s) => s.selectedMentionId);
  const focusReq = useUi((s) => s.focus);
  const focusRange = useUi((s) => s.focusRange);
  const selectMention = useUi((s) => s.selectMention);
  const replacementsArr = useReplacements(mode === "preview" ? doc.id : undefined);

  const replacements = useMemo(
    () => (replacementsArr ? new Map(replacementsArr.map((r) => [r.mentionId, r])) : undefined),
    [replacementsArr],
  );
  const hidden = useMemo(() => new Set(hiddenGroups), [hiddenGroups]);
  const visible = useMemo(
    () => visibleSorted(mentionsAll, { hiddenGroups: hidden, showRejected }),
    [mentionsAll, hidden, showRejected],
  );
  const byId = useMemo(() => new Map(mentionsAll.map((m) => [m.id, m])), [mentionsAll]);
  const groupCounts = useMemo(() => {
    const c = new Map<LabelGroup, number>();
    for (const m of mentionsAll)
      if (m.status !== "rejected") c.set(LABEL_GROUP[m.label], (c.get(LABEL_GROUP[m.label]) ?? 0) + 1);
    return c;
  }, [mentionsAll]);
  const quickLabels = useMemo(() => topLabels(mentionsAll, 4, QUICK_FALLBACK), [mentionsAll]);
  const navigable = useMemo(() => visible.filter((m) => m.status !== "rejected"), [visible]);

  const isPdf = doc.format === "pdf";
  const effLayout = isPdf ? layout : "text";
  // The area tool only exists on PDF pages in the Original layout (added for area redaction).
  const canDraw = isPdf && effLayout === "original";
  const tool = useUi((s) => s.viewerTool);
  useEffect(() => {
    if (!canDraw && tool === "area") useUi.getState().setViewerTool("select");
  }, [canDraw, tool]);
  const pageCount = isPdf ? Math.max(doc.pageCount ?? 0, 1) : 0;
  const handleRef = useRef<ViewHandle | null>(null);
  const [page, setPage] = useState(0);
  const focus = focusReq && focusReq.docId === doc.id ? focusReq : undefined;

  // ---- selection ----
  const [selection, setSelection] = useState<ViewerSelection | null>(null);
  const clearSelection = useCallback(() => {
    setSelection(null);
    const s = window.getSelection();
    if (s && !s.isCollapsed && bodyRef.current?.contains(s.anchorNode)) s.removeAllRanges();
  }, []);
  useEffect(() => {
    setSelection(null);
  }, [effLayout, mode]);

  // ---- hover card + popover via event delegation ----
  const bodyRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<HoverTarget | null>(null);
  const [popover, setPopover] = useState<PopoverTarget | null>(null);
  const hoverTimer = useRef(0);
  const onPointerOver = (e: ReactPointerEvent) => {
    const el = (e.target as Element).closest?.("[data-mid]");
    window.clearTimeout(hoverTimer.current);
    if (!el || e.buttons) {
      if (hover) hoverTimer.current = window.setTimeout(() => setHover(null), 80);
      return;
    }
    const id = el.getAttribute("data-mid")!;
    if (hover?.id === id && hover.el === el) return;
    hoverTimer.current = window.setTimeout(() => setHover({ id, el }), hover ? 60 : 350);
  };
  const onPointerLeave = () => {
    window.clearTimeout(hoverTimer.current);
    setHover(null);
  };
  const onClick = (e: React.MouseEvent) => {
    if (performance.now() < clickGuard.suppressUntil) return;
    const el = (e.target as Element).closest?.("[data-mid]");
    if (!el) return;
    const s = window.getSelection();
    if (s && !s.isCollapsed) return; // finishing a text selection, not a click
    const id = el.getAttribute("data-mid")!;
    window.clearTimeout(hoverTimer.current);
    setHover(null);
    selectMention(id);
    setPopover({ id, anchor: elementAnchor(el) });
  };
  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button === 0 && selection) setSelection(null);
  };
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);

  // A notice row that appears or goes (the first area box, "Remove all") would move the page under the pointer: the
  // view scrolls by the same height so the content stays where it was (added for area redaction).
  const noticesRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = noticesRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let last = el.offsetHeight;
    const ro = new ResizeObserver(() => {
      const d = el.offsetHeight - last;
      last += d;
      if (d) bodyRef.current?.querySelector("[data-testid=pdf-scroll], [data-testid=text-scroll]")?.scrollBy(0, d);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ---- j / k navigation ----
  const step = useCallback(
    (dir: 1 | -1) => {
      const m = stepMention(
        navigable,
        dir,
        selectedMentionId && byId.has(selectedMentionId) ? selectedMentionId : undefined,
        handleRef.current?.topOffset() ?? 0,
      );
      if (m) focusRange(doc.id, m.start, m.end, m.id);
    },
    [navigable, selectedMentionId, byId, focusRange, doc.id],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return;
      if (e.target instanceof Element && e.target.closest("[data-keyscope]")) return;
      if (document.querySelector("[role=dialog]")) return;
      const ui = useUi.getState();
      if (e.key === "j") {
        e.preventDefault();
        step(1);
      } else if (e.key === "k") {
        e.preventDefault();
        step(-1);
      } else if ((e.key === "b" || e.key === "B") && canDraw) {
        e.preventDefault();
        ui.setViewerTool(ui.viewerTool === "area" ? "select" : "area");
      } else if (e.key === "Escape") {
        if (selection) clearSelection();
        if (ui.viewerTool === "area") ui.setViewerTool("select");
        if (ui.selectedAreaId) ui.selectArea(undefined);
      } else if ((e.key === "Delete" || e.key === "Backspace") && ui.selectedAreaId) {
        // A selected box whose element does not have focus (a focused one handles the key itself).
        const inViewer =
          e.target === document.body || (e.target instanceof Node && bodyRef.current?.contains(e.target));
        if (!inViewer) return;
        e.preventDefault();
        const id = ui.selectedAreaId;
        ui.selectArea(undefined);
        void run(() => services.removeAreaRedactions(doc.id, [id]), { error: "Couldn't remove the box" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step, selection, clearSelection, canDraw, doc.id]);
  const navIndex = selectedMentionId ? navigable.findIndex((m) => m.id === selectedMentionId) : -1;

  const goToPage = useCallback((i: number) => handleRef.current?.scrollToPage(i), []);
  const viewProps = {
    doc,
    content,
    mentions: visible,
    replacements,
    mode,
    zoom,
    selectedMentionId,
    focus,
    selection,
    onSelection: setSelection,
    onPageChange: setPage,
    handleRef,
  };
  const popMention = popover ? byId.get(popover.id) : undefined;
  const hoverMention = hover ? byId.get(hover.id) : undefined;

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="document-viewer" data-doc={doc.id}>
      <ViewerToolbar
        doc={doc}
        pageCount={pageCount}
        page={page}
        onGoToPage={goToPage}
        onFitWidth={() => handleRef.current?.fitWidth?.()}
        groupCounts={groupCounts}
        navPosition={{ index: navIndex, total: navigable.length }}
        onStep={step}
      />
      <div ref={noticesRef} className="shrink-0">
        <Notices doc={doc} onGoToPage={goToPage} />
      </div>
      <div
        ref={bodyRef}
        className="relative min-h-0 flex-1"
        onPointerOver={onPointerOver}
        onPointerLeave={onPointerLeave}
        onPointerDown={onPointerDown}
        onClick={onClick}
      >
        {effLayout === "original" ? <PdfView key="pdf" {...viewProps} /> : <TextView key="text" {...viewProps} />}
      </div>
      <MentionHoverCard
        target={popover ? null : hover}
        mention={hoverMention}
        replacement={hoverMention && replacements?.get(hoverMention.id)}
        preview={mode === "preview"}
      />
      <MentionPopover
        target={popover}
        mention={popMention}
        replacement={popMention && replacements?.get(popMention.id)}
        projectId={doc.projectId}
        onClose={() => setPopover(null)}
      />
      <SelectionToolbar docId={doc.id} selection={selection} quickLabels={quickLabels} onDone={clearSelection} />
    </div>
  );
}
