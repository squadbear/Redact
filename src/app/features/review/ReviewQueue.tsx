// Review tab: everything that needs a decision (suggestions, ambiguous links, low-confidence detections, entities to
// check, scanned pages, metadata). Keyboard: j/k move (and show in the viewer), a accept, r reject, Enter jump.

import { useVirtualizer } from "@tanstack/react-virtual";
import { Ban, Check, CheckCheck, ChevronRight, Crosshair, EyeOff, Inbox } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { formatCount, plural } from "@/app/lib/format";
import { labelName } from "@/app/lib/labels";
import { useUi } from "@/app/state/ui";
import { Badge, Button, cn, EmptyState, IconButton, Kbd, LabelChip, Spinner } from "@/app/ui";
import { services, useDocuments, useEntities, useProjectMentions } from "@/services";
import { run } from "../viewer/actions";
import { buildReviewQueue, flattenQueue, type QueueRow, type ReviewGroup, type ReviewItem } from "./model";

/** Live queue size per project, published while the Review tab is open (the tab badge prefers it over estimates). */
// While the tab is closed, ReviewCounter (always mounted) publishes the same number from countReviewQueue.
export const useReviewTotal = create<{
  totals: Record<string, number>;
  /** Mounted Review tabs per project: while > 0 the tab's own total is the live one. */
  open: Record<string, number>;
  set(projectId: string, n: number): void;
  mount(projectId: string, delta: 1 | -1): void;
}>((set) => ({
  totals: {},
  open: {},
  set: (projectId, n) => set((s) => (s.totals[projectId] === n ? s : { totals: { ...s.totals, [projectId]: n } })),
  mount: (projectId, delta) =>
    set((s) => ({ open: { ...s.open, [projectId]: Math.max(0, (s.open[projectId] ?? 0) + delta) } })),
}));

/** Items dismissed in this session (no service flag for "reviewed" entities / acknowledged metadata). */
export const useDismissed = create<{ keys: Set<string>; add(k: string): void }>((set) => ({
  keys: new Set(),
  add: (k) => set((s) => ({ keys: new Set(s.keys).add(k) })),
}));

const BULK_CHUNK = 50;
async function setMany(ids: string[], status: "accepted" | "rejected") {
  for (let i = 0; i < ids.length; i += BULK_CHUNK) {
    await Promise.all(ids.slice(i, i + BULK_CHUNK).map((id) => services.setMentionStatus(id, status)));
  }
  return ids.length;
}

export function ReviewQueue({ projectId }: { projectId: string }) {
  const mentions = useProjectMentions(projectId);
  const entities = useEntities(projectId);
  const docs = useDocuments(projectId);
  const dismissed = useDismissed((s) => s.keys);
  const dismiss = useDismissed((s) => s.add);
  const focusRange = useUi((s) => s.focusRange);
  const setDoc = useUi((s) => s.setDoc);
  const selectEntity = useUi((s) => s.selectEntity);
  const setPanel = useUi((s) => s.setPanel);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [active, setActive] = useState<string | undefined>();

  const groups = useMemo(
    () =>
      mentions && entities && docs ? buildReviewQueue(mentions, entities, docs, { dismissed, labelName }) : undefined,
    [mentions, entities, docs, dismissed],
  );
  const rows = useMemo(() => (groups ? flattenQueue(groups, collapsed) : []), [groups, collapsed]);
  const docNames = useMemo(() => new Map((docs ?? []).map((d) => [d.id, d.name])), [docs]);
  const itemRows = useMemo(
    () => rows.filter((r): r is Extract<QueueRow, { kind: "item" }> => r.kind === "item"),
    [rows],
  );
  const total = groups?.reduce((n, g) => n + g.items.length, 0) ?? 0;
  const publishTotal = useReviewTotal((s) => s.set);
  const mountQueue = useReviewTotal((s) => s.mount);
  useEffect(() => {
    if (groups) publishTotal(projectId, total);
  }, [groups, total, projectId, publishTotal]);
  useEffect(() => {
    mountQueue(projectId, 1);
    return () => mountQueue(projectId, -1);
  }, [projectId, mountQueue]);

  const jump = useCallback(
    (item: ReviewItem) => {
      if ("mention" in item) focusRange(item.mention.docId, item.mention.start, item.mention.end, item.mention.id);
      else if ("entity" in item) {
        selectEntity(item.entity.id);
        setPanel("entities");
      } else setDoc(item.doc.id);
    },
    [focusRange, selectEntity, setPanel, setDoc],
  );

  const decide = useCallback(
    async (item: ReviewItem, accept: boolean) => {
      if ("mention" in item) {
        await run(() => services.setMentionStatus(item.mention.id, accept ? "accepted" : "rejected"));
      } else if ("entity" in item) {
        if (accept) dismiss(item.key);
        else
          await run(() => services.setEntityIgnored(item.entity.id, true), {
            success: `“${item.entity.canonical}” is kept everywhere`,
          });
      } else if (item.kind === "ocr") {
        if (accept) {
          const pages = [...new Set([...(item.doc.redactFullPages ?? []), ...(item.doc.needsOcrPages ?? [])])].sort(
            (a, b) => a - b,
          );
          await run(() => services.setRedactFullPages(item.doc.id, pages), {
            success: `Scanned pages of ${item.doc.name} will be blacked out`,
          });
        } else dismiss(item.key);
      } else {
        dismiss(item.key);
      }
    },
    [dismiss],
  );

  const bulk = useCallback(async (g: ReviewGroup, accept: boolean) => {
    await run(() => setMany(g.mentionIds, accept ? "accepted" : "rejected"), {
      success: (n) => `${accept ? "Accepted" : "Rejected"} ${plural(n, "mention")}`,
    });
  }, []);

  // ---- keyboard ----
  const listRef = useRef<HTMLDivElement>(null);
  const activeIndex = itemRows.findIndex((r) => r.key === active);
  const move = (dir: 1 | -1) => {
    if (!itemRows.length) return;
    const i =
      activeIndex < 0
        ? dir === 1
          ? 0
          : itemRows.length - 1
        : Math.max(0, Math.min(itemRows.length - 1, activeIndex + dir));
    const r = itemRows[i];
    setActive(r.key);
    if ("mention" in r.item) jump(r.item);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const cur = activeIndex >= 0 ? itemRows[activeIndex] : undefined;
    if (e.key === "j" || e.key === "ArrowDown") {
      e.preventDefault();
      move(1);
    } else if (e.key === "k" || e.key === "ArrowUp") {
      e.preventDefault();
      move(-1);
    } else if ((e.key === "a" || e.key === "r") && cur) {
      e.preventDefault();
      // Keep the cursor on the same position: the decided item leaves the queue and the next one slides in.
      const next = itemRows[activeIndex + 1] ?? itemRows[activeIndex - 1];
      void decide(cur.item, e.key === "a").then(() => {
        if (next) {
          setActive(next.key);
          if ("mention" in next.item) jump(next.item);
        }
      });
    } else if (e.key === "Enter" && cur) {
      e.preventDefault();
      jump(cur.item);
    }
  };

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => listRef.current,
    estimateSize: (i) => (rows[i].kind === "header" ? 40 : 58),
    overscan: 8,
    getItemKey: (i) => rows[i].key,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: deliberately re-runs only when the listed values change
  useEffect(() => {
    if (!active) return;
    const i = rows.findIndex((r) => r.key === active);
    if (i >= 0) virtualizer.scrollToIndex(i, { align: "auto" });
  }, [active]);

  if (!groups)
    return (
      <div className="grid h-full place-items-center">
        <Spinner />
      </div>
    );
  if (!total) {
    return (
      <EmptyState
        className="h-full"
        icon={<Inbox />}
        title="Nothing to review"
        description="Suggestions, low-confidence detections and ambiguous links will show up here."
      />
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-3 pb-1.5 pt-3 text-xs text-muted">
        <span className="flex-1">
          <b className="text-text tnum">{formatCount(total)}</b> to review
        </span>
        <span className="hidden items-center gap-1 sm:flex">
          <Kbd>J</Kbd>
          <Kbd>K</Kbd> move <Kbd>A</Kbd> accept <Kbd>R</Kbd> reject
        </span>
      </div>
      <div
        ref={listRef}
        tabIndex={0}
        data-keyscope="review"
        onKeyDown={onKeyDown}
        className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2 outline-none"
        aria-label="Review queue"
        data-testid="review-list"
      >
        <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((it) => {
            const row = rows[it.index];
            return (
              <div
                key={it.key}
                data-index={it.index}
                ref={virtualizer.measureElement}
                className="absolute inset-x-0"
                style={{ top: it.start }}
              >
                {row.kind === "header" ? (
                  <GroupHeader
                    group={row.group}
                    collapsed={collapsed.has(row.group.key)}
                    onToggle={() =>
                      setCollapsed((c) => {
                        const n = new Set(c);
                        if (n.has(row.group.key)) n.delete(row.group.key);
                        else n.add(row.group.key);
                        return n;
                      })
                    }
                    onBulk={bulk}
                  />
                ) : (
                  <ItemRow
                    item={row.item}
                    active={row.key === active}
                    docName={"mention" in row.item ? docNames.get(row.item.mention.docId) : undefined}
                    onActivate={() => setActive(row.key)}
                    onJump={jump}
                    onDecide={decide}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function GroupHeader({
  group: g,
  collapsed,
  onToggle,
  onBulk,
}: {
  group: ReviewGroup;
  collapsed: boolean;
  onToggle(): void;
  onBulk(g: ReviewGroup, accept: boolean): Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const canBulk = g.mentionIds.length > 1;
  const go = async (accept: boolean) => {
    setBusy(true);
    await onBulk(g, accept);
    setBusy(false);
  };
  return (
    <div className="flex h-9 items-center gap-1.5 px-1 pt-1">
      <button
        type="button"
        onClick={onToggle}
        className="focus-ring flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 text-left text-[11px] font-semibold uppercase tracking-wide text-muted hover:text-text"
        aria-expanded={!collapsed}
      >
        <ChevronRight className={cn("size-3 shrink-0 transition-transform", !collapsed && "rotate-90")} />
        <span className="truncate">{g.title}</span>
        <Badge className="ml-0.5 normal-case">{formatCount(g.items.length)}</Badge>
      </button>
      {canBulk && (
        <>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-[11px]"
            disabled={busy}
            onClick={() => void go(true)}
            title={`Accept all ${g.mentionIds.length}`}
          >
            <CheckCheck /> All
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-[11px]"
            disabled={busy}
            onClick={() => void go(false)}
            title={`Reject all ${g.mentionIds.length}`}
          >
            <Ban /> All
          </Button>
        </>
      )}
    </div>
  );
}

const ItemRow = memo(function ItemRow({
  item,
  active,
  docName,
  onActivate,
  onJump,
  onDecide,
}: {
  item: ReviewItem;
  active: boolean;
  docName?: string;
  onActivate(): void;
  onJump(i: ReviewItem): void;
  onDecide(i: ReviewItem, accept: boolean): Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const decide = async (accept: boolean) => {
    setBusy(true);
    await onDecide(item, accept);
    setBusy(false);
  };
  let title: string, sub: React.ReactNode;
  let acceptLabel = "Accept",
    rejectLabel = "Not PII",
    rejectIcon = <Ban />;
  if ("mention" in item) {
    title = item.mention.text;
    sub = (
      <>
        <LabelChip label={item.mention.label} size="xs" plain /> <span className="truncate">{docName ?? ""}</span>
      </>
    );
  } else if ("entity" in item) {
    title = item.entity.canonical;
    sub = (
      <>
        <LabelChip label={item.entity.label} size="xs" plain />{" "}
        <span className="tnum">{formatCount(item.entity.mentionCount)}×</span>
      </>
    );
    acceptLabel = "Looks right";
    rejectLabel = "Not PII";
    rejectIcon = <EyeOff />;
  } else {
    title = item.doc.name;
    sub = null;
    acceptLabel = item.kind === "ocr" ? "Black out pages" : "OK";
    rejectLabel = "Dismiss";
    rejectIcon = <EyeOff />;
  }
  return (
    <div
      onClick={() => {
        onActivate();
        onJump(item);
      }}
      className={cn(
        "group flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-subtle",
        active && "bg-accent/10 ring-1 ring-accent/30",
      )}
      data-review-item={item.key}
    >
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium" title={title}>
          {title}
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted">{sub}</div>
        <div className="truncate text-[11px] text-muted/90" title={item.reason}>
          {item.reason}
        </div>
      </div>
      <div
        className={cn("flex shrink-0 items-center gap-0.5 opacity-60 group-hover:opacity-100", active && "opacity-100")}
        onClick={(e) => e.stopPropagation()}
      >
        <IconButton
          size="icon-sm"
          label={acceptLabel}
          shortcut={<Kbd>A</Kbd>}
          icon={<Check />}
          disabled={busy}
          onClick={() => void decide(true)}
        />
        <IconButton
          size="icon-sm"
          label={rejectLabel}
          shortcut={<Kbd>R</Kbd>}
          icon={rejectIcon}
          disabled={busy}
          onClick={() => void decide(false)}
        />
        <IconButton size="icon-sm" label="Show" icon={<Crosshair />} onClick={() => onJump(item)} />
      </div>
    </div>
  );
});
