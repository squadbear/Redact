// Entities tab: every entity of the project grouped by label group, filterable, virtualized; expand a row for
// occurrences / find more; multi-select to merge.

import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronRight, GitMerge, Users, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatCount, plural } from "@/app/lib/format";
import { GROUP_INFO, GROUP_ORDER, groupColorClass } from "@/app/lib/labels";
import { useUi } from "@/app/state/ui";
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  EmptyState,
  LabelChip,
  SearchInput,
  Spinner,
} from "@/app/ui";
import { makeSettings } from "@/core/pseudo/policy";
import { LABEL_GROUP, type LabelGroup } from "@/core/types";
import { type EntityRecord, services, useDocuments, useEntities, useProject } from "@/services";
import { run } from "../viewer/actions";
import { EntityDetails } from "./EntityDetails";
import { EntityRow } from "./EntityRow";
import { flattenRows, groupEntities, type EntityRow as Row, rangeIds, replacementPreview } from "./model";

export function EntitiesTab({ projectId }: { projectId: string }) {
  const entities = useEntities(projectId);
  const project = useProject(projectId);
  const docs = useDocuments(projectId);
  const selectedEntityId = useUi((s) => s.selectedEntityId);
  const selectEntity = useUi((s) => s.selectEntity);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<LabelGroup>>(new Set());
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [jumpFor, setJumpFor] = useState<string | undefined>();
  const lastChecked = useRef<string | undefined>(undefined);

  const settings = useMemo(() => makeSettings(project?.settings.output), [project?.settings.output]);
  const groups = useMemo(() => groupEntities(entities ?? [], query, GROUP_ORDER), [entities, query]);
  const rows = useMemo(() => flattenRows(groups, collapsed, selectedEntityId), [groups, collapsed, selectedEntityId]);
  const byId = useMemo(() => new Map((entities ?? []).map((e) => [e.id, e])), [entities]);
  const previews = useMemo(
    () => new Map((entities ?? []).map((e) => [e.id, replacementPreview(e, settings)])),
    [entities, settings],
  );
  const docNames = useMemo(() => new Map((docs ?? []).map((d) => [d.id, d.name])), [docs]);
  const total = entities?.length ?? 0;

  // Drop selections of entities that disappeared (merged / deleted).
  useEffect(() => {
    setChecked((s) => {
      const n = new Set([...s].filter((id) => byId.has(id)));
      return n.size === s.size ? s : n;
    });
  }, [byId]);

  const onToggleCheck = useCallback((id: string, shift: boolean) => {
    setChecked((s) => {
      const n = new Set(s);
      if (shift && lastChecked.current) for (const x of rangeIds(rowsRef.current, lastChecked.current, id)) n.add(x);
      else if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
    lastChecked.current = id;
  }, []);
  const rowsRef = useRef<Row<EntityRecord>[]>(rows);
  rowsRef.current = rows;
  const onOpen = useCallback(
    (id: string) => {
      const open = useUi.getState().selectedEntityId !== id;
      selectEntity(open ? id : undefined);
      setJumpFor(open ? id : undefined);
    },
    [selectEntity],
  );

  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (rows[i].kind === "group" ? 34 : 54),
    overscan: 8,
    getItemKey: (i) => rows[i].key,
  });

  // Selecting an entity elsewhere (mention popover) scrolls it into view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: deliberately re-runs only when the listed values change
  useEffect(() => {
    if (!selectedEntityId) return;
    const i = rows.findIndex((r) => r.kind === "entity" && r.entity.id === selectedEntityId);
    if (i >= 0) virtualizer.scrollToIndex(i, { align: "auto" });
    else {
      const e = byId.get(selectedEntityId);
      if (e)
        setCollapsed((c) => {
          const n = new Set(c);
          n.delete(LABEL_GROUP[e.label]);
          return n;
        });
    }
  }, [selectedEntityId]);

  if (!entities)
    return (
      <div className="grid h-full place-items-center">
        <Spinner />
      </div>
    );
  if (!total) {
    return (
      <EmptyState
        className="h-full"
        icon={<Users />}
        title="No entities yet"
        description="People, companies, addresses and IDs appear here once documents are processed."
      />
    );
  }
  const selected = [...checked].map((id) => byId.get(id)).filter((e): e is EntityRecord => !!e);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-3 pb-2 pt-3">
        <SearchInput
          value={query}
          onValueChange={setQuery}
          placeholder={`Filter ${formatCount(total)} entities…`}
          size="sm"
          className="flex-1"
        />
      </div>
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2" data-testid="entities-list">
        {rows.length === 0 && <p className="px-3 py-6 text-center text-xs text-muted">No entity matches “{query}”.</p>}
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
                {row.kind === "group" ? (
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsed((c) => {
                        const n = new Set(c);
                        if (n.has(row.group)) n.delete(row.group);
                        else n.add(row.group);
                        return n;
                      })
                    }
                    className="focus-ring flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[11px] font-semibold uppercase tracking-wide text-muted hover:text-text"
                    aria-expanded={!row.collapsed}
                  >
                    <ChevronRight className={cn("size-3 transition-transform", !row.collapsed && "rotate-90")} />
                    <span className={cn("size-2 rounded-full", groupColorClass(row.group).dot)} />
                    <span className="flex-1">{GROUP_INFO[row.group].name}</span>
                    <span className="font-normal normal-case tnum">
                      {formatCount(row.count)} · {formatCount(row.mentions)} mentions
                    </span>
                  </button>
                ) : (
                  <>
                    <EntityRow
                      entity={row.entity}
                      preview={previews.get(row.entity.id) ?? replacementPreview(row.entity, settings)}
                      expanded={row.expanded}
                      checked={checked.has(row.entity.id)}
                      onToggleCheck={onToggleCheck}
                      onOpen={onOpen}
                    />
                    {row.expanded && (
                      <EntityDetails
                        entity={row.entity}
                        projectId={projectId}
                        docNames={docNames}
                        jumpOnLoad={jumpFor === row.entity.id}
                      />
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {selected.length > 0 && <MergeBar selected={selected} onClear={() => setChecked(new Set())} />}
    </div>
  );
}

function MergeBar({ selected, onClear }: { selected: EntityRecord[]; onClear(): void }) {
  const [busy, setBusy] = useState(false);
  const mixed = new Set(selected.map((e) => e.label)).size > 1;
  const merge = async (target: EntityRecord) => {
    setBusy(true);
    const sources = selected.filter((e) => e.id !== target.id).map((e) => e.id);
    const r = await run(() => services.mergeEntities(target.id, sources), {
      success: `Merged ${plural(sources.length, "entity", "entities")} into “${target.canonical}”`,
    });
    setBusy(false);
    if (r.ok) onClear();
  };
  return (
    <div
      className="flex shrink-0 items-center gap-2 border-t border-border bg-elevated px-3 py-2 shadow-[0_-4px_12px_-6px_oklch(0_0_0/0.12)]"
      data-testid="merge-bar"
    >
      <span className="flex-1 text-xs">
        <b className="tnum">{selected.length}</b> selected
        {mixed && <span className="text-warn"> · different labels</span>}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="primary" disabled={selected.length < 2 || busy} loading={busy}>
            <GitMerge /> Merge into…
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuLabel>Keep this entity (its pseudonym is used)</DropdownMenuLabel>
          {selected.map((e) => (
            <DropdownMenuItem key={e.id} onSelect={() => void merge(e)}>
              <span className="min-w-0 flex-1 truncate">{e.canonical}</span>
              <LabelChip label={e.label} size="xs" plain />
              <span className="text-xs text-muted tnum">{formatCount(e.mentionCount)}×</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Button size="icon-sm" variant="ghost" aria-label="Clear selection" onClick={onClear}>
        <X />
      </Button>
    </div>
  );
}
