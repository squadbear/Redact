// Viewer header: document name, page indicator, zoom, the area tool (PDF Original layout), layout (Original | Text),
// mode (Highlights | Preview), label-group filter and previous/next mention navigation.

import {
  ChevronDown,
  ChevronUp,
  Eye,
  FileText,
  Filter,
  Highlighter,
  Image,
  MoveHorizontal,
  SquareDashed,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatCount } from "@/app/lib/format";
import { GROUP_INFO, GROUP_ORDER, groupColorClass } from "@/app/lib/labels";
import { useUi } from "@/app/state/ui";
import {
  Badge,
  Button,
  cn,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Kbd,
  Segmented,
  Spinner,
} from "@/app/ui";
import type { LabelGroup } from "@/core/types";
import type { DocumentRecord } from "@/services";

export interface ToolbarProps {
  doc: DocumentRecord;
  pageCount: number;
  page: number;
  onGoToPage(i: number): void;
  onFitWidth?(): void;
  /** Mention counts per group in this document (for the filter menu). */
  groupCounts: ReadonlyMap<LabelGroup, number>;
  navPosition: { index: number; total: number };
  onStep(dir: 1 | -1): void;
}

export function ViewerToolbar({
  doc,
  pageCount,
  page,
  onGoToPage,
  onFitWidth,
  groupCounts,
  navPosition,
  onStep,
}: ToolbarProps) {
  const mode = useUi((s) => s.viewerMode);
  const setMode = useUi((s) => s.setViewerMode);
  const layout = useUi((s) => s.viewerLayout);
  const setLayout = useUi((s) => s.setViewerLayout);
  const zoom = useUi((s) => s.zoom);
  const setZoom = useUi((s) => s.setZoom);
  const hidden = useUi((s) => s.hiddenGroups);
  const toggleGroup = useUi((s) => s.toggleGroup);
  const showRejected = useUi((s) => s.showRejected);
  const setShowRejected = useUi((s) => s.setShowRejected);
  const tool = useUi((s) => s.viewerTool);
  const setTool = useUi((s) => s.setViewerTool);
  const isPdf = doc.format === "pdf";
  const effLayout = isPdf ? layout : "text";
  const busy = doc.status !== "ready" && doc.status !== "error" && doc.status !== "cancelled";
  // Compact (icon-only toggles) when the center column is narrow, so the document name stays readable.
  const ref = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setCompact(e.contentRect.width < 980));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      className="flex h-11 shrink-0 items-center gap-1.5 border-b border-border bg-panel px-2"
      data-testid="viewer-toolbar"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 pl-1">
        <FileText className="size-4 shrink-0 text-muted" />
        <span className="truncate text-[13px] font-medium" title={doc.name}>
          {doc.name}
        </span>
        {!compact && <Badge className="uppercase">{doc.format}</Badge>}
        {busy && (
          <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted">
            <Spinner size={12} /> {doc.status}…
          </span>
        )}
      </div>

      {isPdf && pageCount > 0 && <PageInput page={page} count={pageCount} onGo={onGoToPage} />}

      <div className="flex items-center">
        <IconButton
          size="icon-sm"
          label="Zoom out"
          icon={<ZoomOut />}
          onClick={() => setZoom(Math.round((zoom - 0.1) * 100) / 100)}
          disabled={zoom <= 0.25}
        />
        <button
          type="button"
          className="focus-ring h-7 w-12 rounded-md text-center text-xs tnum text-muted hover:bg-subtle hover:text-text"
          onClick={() => setZoom(1)}
          title="Reset zoom"
        >
          {Math.round(zoom * 100)}%
        </button>
        <IconButton
          size="icon-sm"
          label="Zoom in"
          icon={<ZoomIn />}
          onClick={() => setZoom(Math.round((zoom + 0.1) * 100) / 100)}
          disabled={zoom >= 4}
        />
        {effLayout === "original" && onFitWidth && (
          <IconButton size="icon-sm" label="Fit width" icon={<MoveHorizontal />} onClick={onFitWidth} />
        )}
      </div>

      {isPdf && effLayout === "original" && (
        <IconButton
          size="icon-sm"
          label="Draw box"
          shortcut={<Kbd>B</Kbd>}
          icon={<SquareDashed />}
          aria-pressed={tool === "area"}
          className="aria-pressed:bg-accent/12 aria-pressed:text-accent"
          onClick={() => setTool(tool === "area" ? "select" : "area")}
        />
      )}
      {isPdf && (
        <Segmented
          size="sm"
          iconOnly={compact}
          aria-label="Layout"
          value={effLayout}
          onChange={setLayout}
          options={[
            { value: "original", label: "Original", icon: <Image /> },
            { value: "text", label: "Text", icon: <FileText /> },
          ]}
        />
      )}
      <Segmented
        size="sm"
        iconOnly={compact}
        aria-label="Mode"
        value={mode}
        onChange={setMode}
        options={[
          { value: "highlight", label: "Highlights", icon: <Highlighter />, title: "Show detected personal data" },
          { value: "preview", label: "Preview", icon: <Eye />, title: "Show what the export will look like" },
        ]}
      />

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Filter labels"
            className={cn(hidden.length > 0 && "text-accent")}
          >
            <Filter />
            {hidden.length > 0 && <span className="tnum">{GROUP_ORDER.length - hidden.length}</span>}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuLabel>Show in viewer</DropdownMenuLabel>
          {GROUP_ORDER.map((g) => (
            <DropdownMenuCheckboxItem
              key={g}
              checked={!hidden.includes(g)}
              onCheckedChange={() => toggleGroup(g)}
              onSelect={(e) => e.preventDefault()}
            >
              <span className={cn("size-2 shrink-0 rounded-full", groupColorClass(g).dot)} />
              <span className="flex-1">{GROUP_INFO[g].name}</span>
              <span className="text-xs text-muted tnum">{formatCount(groupCounts.get(g) ?? 0)}</span>
            </DropdownMenuCheckboxItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem
            checked={showRejected}
            onCheckedChange={(v) => setShowRejected(!!v)}
            onSelect={(e) => e.preventDefault()}
          >
            Show rejected (struck through)
          </DropdownMenuCheckboxItem>
          {hidden.length > 0 && (
            <DropdownMenuItem
              onSelect={() => {
                for (const g of hidden) toggleGroup(g);
              }}
            >
              Show all labels
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <div className="flex items-center">
        <IconButton
          size="icon-sm"
          label="Previous mention"
          shortcut={<Kbd>K</Kbd>}
          icon={<ChevronUp />}
          onClick={() => onStep(-1)}
          disabled={!navPosition.total}
        />
        <span className="min-w-[52px] text-center text-xs tnum text-muted" data-testid="mention-nav">
          {navPosition.total
            ? `${navPosition.index >= 0 ? navPosition.index + 1 : "–"} / ${formatCount(navPosition.total)}`
            : "0"}
        </span>
        <IconButton
          size="icon-sm"
          label="Next mention"
          shortcut={<Kbd>J</Kbd>}
          icon={<ChevronDown />}
          onClick={() => onStep(1)}
          disabled={!navPosition.total}
        />
      </div>
    </div>
  );
}

function PageInput({ page, count, onGo }: { page: number; count: number; onGo(i: number): void }) {
  const [draft, setDraft] = useState(String(page + 1));
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setDraft(String(page + 1));
  }, [page, editing]);
  const commit = () => {
    setEditing(false);
    const n = Number.parseInt(draft, 10);
    if (Number.isFinite(n)) onGo(Math.max(0, Math.min(count - 1, n - 1)));
  };
  return (
    <div className="flex items-center gap-1 text-xs text-muted" data-testid="page-indicator">
      <input
        aria-label="Page"
        value={draft}
        onFocus={(e) => {
          setEditing(true);
          e.target.select();
        }}
        onChange={(e) => setDraft(e.target.value.replace(/\D/g, ""))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") {
            setEditing(false);
            (e.target as HTMLInputElement).blur();
          }
        }}
        className="focus-ring h-6 w-10 rounded border border-border bg-panel text-center tnum text-text"
      />
      <span className="tnum">/ {count}</span>
    </div>
  );
}
