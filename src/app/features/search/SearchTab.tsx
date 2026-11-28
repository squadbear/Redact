// Search tab: literal / regex / inflection-aware search over this document or the whole collection; mark the hits.

import { useVirtualizer } from "@tanstack/react-virtual";
import { CaseSensitive, Highlighter, SearchX, WholeWord } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { errorMessage, formatCount, plural } from "@/app/lib/format";
import { APP_EVENTS } from "@/app/lib/platform";
import { useUi } from "@/app/state/ui";
import {
  Badge,
  Button,
  Checkbox,
  cn,
  EmptyState,
  LabelPicker,
  SearchInput,
  Segmented,
  Select,
  Spinner,
  Tooltip,
} from "@/app/ui";
import { services, useDocuments, useEntities } from "@/services";
import { run } from "../viewer/actions";
import { groupHits, hitKey, regexError } from "./model";
import { SEARCH_LIMIT, useSearch } from "./store";

type Row =
  | { kind: "doc"; key: string; docId: string; keys: string[]; count: number }
  | { kind: "hit"; key: string; index: number };

export function SearchTab({ projectId }: { projectId: string }) {
  const s = useSearch();
  const docId = useUi((st) => st.docId);
  const prefill = useUi((st) => st.searchPrefill);
  const focusRange = useUi((st) => st.focusRange);
  const docs = useDocuments(projectId);
  const entities = useEntities(projectId);
  const inputRef = useRef<HTMLInputElement>(null);
  const docNames = useMemo(() => new Map((docs ?? []).map((d) => [d.id, d.name])), [docs]);

  // Focus requests (Cmd+F in the shell, "All occurrences" in the viewer).
  useEffect(() => {
    const onFocus = () => {
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener(APP_EVENTS.focusSearch, onFocus);
    return () => window.removeEventListener(APP_EVENTS.focusSearch, onFocus);
  }, []);
  useEffect(() => {
    // The tab mounts when opened: put the cursor in the field right away.
    inputRef.current?.focus();
  }, []);
  useEffect(() => {
    if (!prefill || prefill.nonce === useSearch.getState().prefillNonce) return;
    useSearch.getState().set({
      prefillNonce: prefill.nonce,
      query: prefill.query,
      mode: prefill.mode,
      scope: prefill.scope ?? "project",
      wholeWord: prefill.mode !== "regex",
      ...(prefill.label ? { label: prefill.label } : {}),
      entityId: prefill.entityId,
    });
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [prefill]);

  // Debounced search.
  const lastSig = useRef("");
  const regexErr = s.mode === "regex" && s.query ? regexError(s.query, s.caseSensitive) : null;
  const scopeDoc = s.scope === "doc" ? docId : undefined;
  useEffect(() => {
    const q = s.query.trim();
    if (!q || regexErr || (s.scope === "doc" && !docId)) {
      useSearch.getState().set({ hits: null, loading: false, error: undefined });
      return;
    }
    let alive = true;
    const sig = JSON.stringify([q, s.mode, s.caseSensitive, s.wholeWord, scopeDoc]);
    useSearch.getState().set({ loading: true });
    const t = setTimeout(() => {
      services
        .search(
          projectId,
          {
            query: s.query,
            mode: s.mode,
            caseSensitive: s.caseSensitive,
            wholeWord: s.wholeWord,
            docId: scopeDoc,
            excludeMarked: false,
          },
          SEARCH_LIMIT,
        )
        .then(
          (hits) => {
            if (!alive) return;
            // Same query re-run (after marking): keep the user's picks. New query: preselect everything not marked yet.
            const sameQuery = lastSig.current === sig;
            lastSig.current = sig;
            const prevSel = useSearch.getState().selected;
            const selected = new Set(
              hits.filter((h) => !h.overlaps.length && (!sameQuery || prevSel.has(hitKey(h)))).map(hitKey),
            );
            useSearch
              .getState()
              .set({ hits, selected, truncated: hits.length >= SEARCH_LIMIT, loading: false, error: undefined });
          },
          (e: unknown) => {
            if (alive) useSearch.getState().set({ hits: null, loading: false, error: errorMessage(e) });
          },
        );
    }, 280);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [projectId, s.query, s.mode, s.caseSensitive, s.wholeWord, s.scope, scopeDoc, regexErr, s.rerun, docId]);

  const hits = s.hits;
  const groups = useMemo(() => (hits ? groupHits(hits) : []), [hits]);
  const rows = useMemo(() => {
    const out: Row[] = [];
    if (!hits) return out;
    const index = new Map(hits.map((h, i) => [hitKey(h), i]));
    for (const g of groups) {
      out.push({ kind: "doc", key: `d:${g.docId}`, docId: g.docId, keys: g.hits.map(hitKey), count: g.hits.length });
      for (const h of g.hits) out.push({ kind: "hit", key: hitKey(h), index: index.get(hitKey(h))! });
    }
    return out;
  }, [groups, hits]);
  const unmarked = hits?.filter((h) => !h.overlaps.length).length ?? 0;
  const labelEntities = useMemo(
    () =>
      (entities ?? [])
        .filter((e) => e.label === s.label)
        .sort((a, b) => b.mentionCount - a.mentionCount)
        .slice(0, 200),
    [entities, s.label],
  );

  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (rows[i].kind === "doc" ? 32 : 44),
    overscan: 10,
    getItemKey: (i) => rows[i].key,
  });

  const toggle = (keys: string[], on: boolean) => {
    const n = new Set(s.selected);
    for (const k of keys) {
      if (on) n.add(k);
      else n.delete(k);
    }
    s.set({ selected: n });
  };
  const mark = async () => {
    if (!hits) return;
    const reqs = hits
      .filter((h) => s.selected.has(hitKey(h)))
      .map((h) => ({
        docId: h.docId,
        start: h.start,
        end: h.end,
        label: s.label,
        entityId: s.entityId,
        source: "search" as const,
      }));
    const r = await run(() => services.markMany(reqs), {
      success: (ids) => `Marked ${plural(ids.length, "occurrence")}`,
    });
    if (r.ok) s.set({ selected: new Set(), rerun: s.rerun + 1 });
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="search-tab">
      <div className="flex shrink-0 flex-col gap-2 border-b border-border px-3 pb-2.5 pt-3">
        <SearchInput
          ref={inputRef}
          value={s.query}
          onValueChange={(query) => s.set({ query })}
          placeholder={
            s.mode === "regex"
              ? "Regular expression…"
              : s.mode === "inflected"
                ? "Name in any form, e.g. Jan Kowalski…"
                : "Find text…"
          }
          size="sm"
          aria-invalid={!!regexErr || undefined}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && s.selected.size) void mark();
          }}
        />
        <div className="flex items-center gap-1.5">
          <Segmented
            size="sm"
            aria-label="Search mode"
            value={s.mode}
            onChange={(mode) => s.set({ mode })}
            options={[
              { value: "literal", label: "Text" },
              { value: "regex", label: "Regex" },
              {
                value: "inflected",
                label: "Inflected PL",
                title: "Polish inflection-aware: Kowalski also finds Kowalskiego, Kowalskim…",
              },
            ]}
          />
          <Tooltip content="Match case">
            <button
              type="button"
              aria-pressed={s.caseSensitive}
              onClick={() => s.set({ caseSensitive: !s.caseSensitive })}
              className={toggleCls(s.caseSensitive)}
            >
              <CaseSensitive />
            </button>
          </Tooltip>
          <Tooltip content="Whole words">
            <button
              type="button"
              aria-pressed={s.wholeWord}
              onClick={() => s.set({ wholeWord: !s.wholeWord })}
              className={toggleCls(s.wholeWord)}
            >
              <WholeWord />
            </button>
          </Tooltip>
          <span className="flex-1" />
          <Select
            size="sm"
            aria-label="Scope"
            value={s.scope}
            onValueChange={(scope) => s.set({ scope })}
            options={[
              { value: "doc", label: "This doc", disabled: !docId },
              { value: "project", label: "All docs" },
            ]}
            className="w-[104px]"
          />
        </div>
        {regexErr && <p className="text-xs text-danger">{regexErr}</p>}
      </div>

      <div className="flex shrink-0 items-center gap-2 px-3 py-1.5 text-xs text-muted">
        {s.loading ? (
          <>
            <Spinner size={12} /> Searching…
          </>
        ) : hits ? (
          <>
            <span className="flex-1">
              <b className="text-text tnum">{formatCount(hits.length)}</b>
              {s.truncated ? "+" : ""} hits{groups.length > 1 ? ` in ${groups.length} documents` : ""}
              {hits.length > unmarked && <> · {formatCount(hits.length - unmarked)} already marked</>}
            </span>
            {hits.length > 0 && (
              <>
                <button
                  type="button"
                  className="focus-ring rounded px-1 hover:text-text"
                  onClick={() => s.set({ selected: new Set(hits.map(hitKey)) })}
                >
                  All
                </button>
                <button
                  type="button"
                  className="focus-ring rounded px-1 hover:text-text"
                  onClick={() => s.set({ selected: new Set() })}
                >
                  None
                </button>
              </>
            )}
          </>
        ) : (
          <span>
            {s.error ? (
              <span className="text-danger">{s.error}</span>
            ) : (
              "Type to search. Results can be marked in bulk."
            )}
          </span>
        )}
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-1.5" data-testid="search-results">
        {hits && hits.length === 0 && !s.loading && (
          <EmptyState
            size="sm"
            icon={<SearchX />}
            title="No matches"
            description={s.mode === "literal" ? "Try “Inflected PL” for names in other grammatical cases." : undefined}
          />
        )}
        <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {hits &&
            virtualizer.getVirtualItems().map((it) => {
              const row = rows[it.index];
              if (row.kind === "doc") {
                const n = row.keys.filter((k) => s.selected.has(k)).length;
                return (
                  <div
                    key={it.key}
                    data-index={it.index}
                    ref={virtualizer.measureElement}
                    className="absolute inset-x-0 flex h-8 items-center gap-2 px-2 pt-1"
                    style={{ top: it.start }}
                  >
                    <Checkbox
                      checked={n === 0 ? false : n === row.count ? true : "indeterminate"}
                      onCheckedChange={(v) => toggle(row.keys, v === true)}
                      aria-label="Select all in document"
                    />
                    <span className="min-w-0 flex-1 truncate text-[11px] font-semibold uppercase tracking-wide text-muted">
                      {docNames.get(row.docId) ?? row.docId}
                    </span>
                    <span className="text-[11px] text-muted tnum">{row.count}</span>
                  </div>
                );
              }
              const h = hits[row.index];
              const k = row.key;
              const marked = h.overlaps.length > 0;
              return (
                <div
                  key={it.key}
                  data-index={it.index}
                  ref={virtualizer.measureElement}
                  className="absolute inset-x-0"
                  style={{ top: it.start }}
                >
                  <div
                    className={cn(
                      "group flex items-start gap-2 rounded-md px-2 py-1 hover:bg-subtle",
                      marked && "opacity-70",
                    )}
                  >
                    <Checkbox
                      className="mt-0.5"
                      checked={s.selected.has(k)}
                      onCheckedChange={(v) => toggle([k], v === true)}
                      aria-label="Select hit"
                    />
                    <button
                      type="button"
                      className="focus-ring min-w-0 flex-1 text-left text-xs leading-snug"
                      onClick={() => focusRange(h.docId, h.start, h.end)}
                      title="Show in document"
                    >
                      <span className="line-clamp-2 break-words">
                        <span className="text-muted">{trimCtx(h.before, true)}</span>
                        <mark className="rounded-sm bg-accent/18 px-0.5 font-medium text-text">{h.text}</mark>
                        <span className="text-muted">{trimCtx(h.after, false)}</span>
                      </span>
                    </button>
                    {marked && (
                      <Badge variant="ok" className="mt-0.5" title="Already covered by a mention">
                        marked
                      </Badge>
                    )}
                  </div>
                </div>
              );
            })}
        </div>
      </div>

      {hits && hits.length > 0 && (
        <div className="flex shrink-0 flex-col gap-2 border-t border-border bg-elevated px-3 py-2.5">
          <div className="flex items-center gap-2">
            <span className="w-12 shrink-0 text-xs text-muted">Label</span>
            <LabelPicker value={s.label} onSelect={(label) => s.set({ label, entityId: undefined })} side="top" />
          </div>
          <div className="flex items-center gap-2">
            <span className="w-12 shrink-0 text-xs text-muted">Entity</span>
            <Select
              size="sm"
              aria-label="Link to entity"
              className="min-w-0 flex-1"
              value={s.entityId ?? "__auto"}
              onValueChange={(v) => s.set({ entityId: v === "__auto" ? undefined : v })}
              options={[
                { value: "__auto", label: "Automatic (match or create)" },
                ...labelEntities.map((e) => ({ value: e.id, label: e.canonical })),
              ]}
            />
          </div>
          <Button variant="primary" disabled={!s.selected.size} onClick={() => void mark()} data-testid="mark-selected">
            <Highlighter /> Mark {formatCount(s.selected.size)} selected
          </Button>
        </div>
      )}
    </div>
  );
}

function toggleCls(on: boolean) {
  return cn(
    "focus-ring grid size-7 place-items-center rounded-md text-muted hover:bg-subtle hover:text-text [&_svg]:size-4",
    on && "bg-accent/12 text-accent hover:bg-accent/15 hover:text-accent",
  );
}

const trimCtx = (s: string, before: boolean) => {
  const flat = s.replace(/[\s\f]+/g, " ");
  return before ? (flat.length > 40 ? "…" + flat.slice(-40) : flat) : flat.length > 40 ? flat.slice(0, 40) + "…" : flat;
};
