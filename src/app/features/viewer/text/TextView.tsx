// "Text" layout: DOCX document view (all stories, run formatting, tables) or the extracted text of PDF pages.
// Virtualized by top-level blocks with measured heights; selection via the DOM Range API mapped to offsets.

import { useVirtualizer } from "@tanstack/react-virtual";
import { FileText } from "lucide-react";
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { cn } from "@/app/ui";
import { areaTextRanges } from "@/core/pdf/areas";
import { type DocumentRecord, services } from "@/services";
import { bucketByRanges, indexAtOffset, pageRangesFromText } from "../model/mentions";
import { trimRange } from "../model/overlay";
import type { Measurable, ViewProps } from "../types";
import { DocxBlockRow, type RenderCtx, TextBlockRow } from "./Blocks";
import { domPointToOffset, flashRange, rangeForOffsets } from "./dom";
import { contentRanges, docxRows, estimateRowHeight, pdfTextRows, plainRows, STORY_TITLES } from "./rows";

const BASE_FONT = 15;
const NO_RANGES: Array<[number, number]> = [];

/**
 * Document ranges of PDF text under the document's area boxes (added for area redaction). Only the layouts of pages
 * with a box are loaded.
 */
function useAreaTextRanges(doc: DocumentRecord, text: string): Array<[number, number]> {
  const areas = doc.format === "pdf" ? doc.areaRedactions : undefined;
  const [ranges, setRanges] = useState<Array<[number, number]>>(NO_RANGES);
  useEffect(() => {
    if (!areas?.length) {
      setRanges(NO_RANGES);
      return;
    }
    let alive = true;
    const pages = [...new Set(areas.map((a) => a.page))];
    Promise.all(pages.map((p) => services.getPages(doc.id, p, p))).then(
      (recs) => {
        if (alive) setRanges(areaTextRanges(text, recs.flat(), areas, "touch"));
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [doc.id, areas, text]);
  return ranges;
}

export function TextView(props: ViewProps) {
  const {
    doc,
    content,
    mentions,
    zoom,
    mode,
    replacements,
    selectedMentionId,
    focus,
    onSelection,
    onPageChange,
    handleRef,
  } = props;
  const vm = content.docx?.viewer;
  const text = content.text;
  const pageRanges = useMemo(() => (doc.format === "pdf" ? pageRangesFromText(text) : undefined), [doc.format, text]);
  const rows = useMemo(
    () => (vm ? docxRows(vm) : pageRanges ? pdfTextRows(pageRanges) : plainRows(text)),
    [vm, pageRanges, text],
  );
  const { ranges, rowIndex } = useMemo(() => contentRanges(rows), [rows]);
  const rangeStarts = useMemo(() => ranges.map((r) => r.start), [ranges]);
  const byRange = useMemo(() => bucketByRanges(mentions, ranges), [mentions, ranges]);
  const mentionsByRow = useMemo(() => {
    const m = new Map<number, typeof mentions>();
    for (const [ri, ms] of byRange) m.set(rowIndex[ri], ms);
    return m;
  }, [byRange, rowIndex]);

  const fs = BASE_FONT * zoom;
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => estimateRowHeight(rows[i], fs, 90, text),
    overscan: 6,
    paddingStart: 24,
    paddingEnd: 48,
    getItemKey: (i) => rows[i].key,
  });
  useEffect(() => {
    virtualizer.measure();
  }, [fs, virtualizer]);

  const covered = useAreaTextRanges(doc, text);
  const ctx = useMemo<RenderCtx>(
    () => ({ text, mode, replacements, covered: covered.length ? covered : undefined }),
    [text, mode, replacements, covered],
  );
  const selectedRow = useMemo(() => {
    if (!selectedMentionId) return -1;
    const m = mentions.find((x) => x.id === selectedMentionId);
    if (!m) return -1;
    const ri = indexAtOffset(rangeStarts, m.start);
    return ri >= 0 ? rowIndex[ri] : -1;
  }, [selectedMentionId, mentions, rangeStarts, rowIndex]);
  const selCtx = useMemo<RenderCtx>(() => ({ ...ctx, selectedId: selectedMentionId }), [ctx, selectedMentionId]);

  const rowOfOffset = useCallback(
    (offset: number) => {
      const ri = indexAtOffset(rangeStarts, offset);
      return ri >= 0 ? rowIndex[ri] : 0;
    },
    [rangeStarts, rowIndex],
  );

  // ---- current page (PDF text) ----
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !pageRanges) return;
    let raf = 0,
      lastPage = -1;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const it = virtualizer.getVirtualItemForOffset(el.scrollTop + el.clientHeight / 3);
        const row = it ? rows[it.index] : undefined;
        const page = row && (row.kind === "page" || row.kind === "text") ? (row.page ?? 0) : lastPage;
        if (page !== lastPage && page >= 0) {
          lastPage = page;
          onPageChange(page);
        }
      });
    };
    onScroll();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, [virtualizer, rows, pageRanges, onPageChange]);

  useImperativeHandle(
    handleRef,
    () => ({
      scrollToPage: (i) => {
        const idx = rows.findIndex((r) => r.kind === "page" && r.page === i);
        if (idx >= 0) virtualizer.scrollToIndex(idx, { align: "start" });
      },
      topOffset: () => {
        const el = scrollRef.current;
        const it = el ? virtualizer.getVirtualItemForOffset(el.scrollTop) : undefined;
        const row = it ? rows[it.index] : undefined;
        return row && (row.kind === "text" || row.kind === "block") && row.start >= 0 ? row.start : 0;
      },
    }),
    [rows, virtualizer],
  );

  // ---- focus: scroll to the row, then to the exact text, and flash it ----
  // biome-ignore lint/correctness/useExhaustiveDependencies: deliberately re-runs only when the listed values change
  useEffect(() => {
    if (!focus) return;
    const row = rowOfOffset(focus.start);
    virtualizer.scrollToIndex(row, { align: "center" });
    let tries = 0,
      raf = 0;
    const settle = () => {
      const el = scrollRef.current;
      const rowEl = el?.querySelector(`[data-row="${row}"]`);
      const r = rowEl ? rangeForOffsets(rowEl, focus.start, focus.end) : null;
      if (!r || !el) {
        if (tries++ < 30) raf = requestAnimationFrame(settle);
        return;
      }
      const rr = r.getBoundingClientRect(),
        er = el.getBoundingClientRect();
      if (rr.top < er.top + 40 || rr.bottom > er.bottom - 40)
        el.scrollBy({ top: rr.top - er.top - el.clientHeight / 3 });
      flashRange(r);
    };
    raf = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(raf);
  }, [focus?.nonce]);

  // ---- selection ----
  const onMouseUp = useCallback(() => {
    // Let the browser finalize the selection first.
    setTimeout(() => {
      const sel = window.getSelection();
      const el = scrollRef.current;
      if (!sel || sel.isCollapsed || !sel.rangeCount || !el) return;
      const range = sel.getRangeAt(0);
      if (!el.contains(range.commonAncestorContainer)) return;
      const a = domPointToOffset(range.startContainer, range.startOffset);
      const b = domPointToOffset(range.endContainer, range.endOffset);
      if (a === null || b === null || b <= a) return;
      const [s, e] = trimRange(text, a, b);
      if (e <= s) return;
      let last = range.getBoundingClientRect();
      const anchor: Measurable = {
        getBoundingClientRect() {
          const rects = range.getClientRects();
          const r = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
          if (r.width || r.height) last = r;
          return last;
        },
      };
      onSelection({ start: s, end: e, text: text.slice(s, e).replace(/\s+/g, " "), anchor });
    }, 0);
  }, [text, onSelection]);

  if (!rows.length) {
    return (
      <div className="grid h-full place-items-center p-8 text-center text-sm text-muted">
        <div className="flex flex-col items-center gap-2">
          <FileText className="size-5" /> This document has no extractable text.
        </div>
      </div>
    );
  }

  const items = virtualizer.getVirtualItems();
  return (
    <div
      ref={scrollRef}
      className="h-full overflow-auto bg-bg [overflow-anchor:none]"
      onMouseUp={onMouseUp}
      data-testid="text-scroll"
    >
      <div
        className="pii-doc relative mx-auto max-w-[78ch] rounded-sm border border-border bg-panel px-[clamp(16px,5%,56px)] text-text shadow-raised"
        style={{ height: virtualizer.getTotalSize(), fontSize: fs, lineHeight: 1.6 }}
      >
        {items.map((it) => {
          const row = rows[it.index];
          const ms = mentionsByRow.get(it.index);
          const c = it.index === selectedRow ? selCtx : ctx;
          return (
            <div
              key={it.key}
              data-index={it.index}
              data-row={it.index}
              ref={virtualizer.measureElement}
              className="absolute inset-x-[clamp(16px,5%,56px)]"
              style={{ top: it.start }}
            >
              {row.kind === "story" && (
                <div
                  className={cn(
                    "mb-2 flex items-baseline gap-2 border-b border-border pb-1 pt-5 font-sans",
                    it.index === 0 && "pt-0",
                  )}
                >
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                    {row.title ?? STORY_TITLES[row.story]}
                  </span>
                  {row.part && <span className="font-mono text-[10.5px] text-muted/70">{row.part}</span>}
                </div>
              )}
              {row.kind === "page" && (
                <div className="mb-2 mt-4 flex select-none items-center gap-2 font-sans text-[11px] font-medium uppercase tracking-wider text-muted">
                  Page {row.page + 1}
                  <span className="h-px flex-1 bg-border" />
                </div>
              )}
              {row.kind === "block" && vm && (
                <DocxBlockRow block={row.block} vm={vm} mentions={ms} ctx={c} noteStart={row.noteStart} />
              )}
              {row.kind === "text" && <TextBlockRow start={row.start} end={row.end} mentions={ms} ctx={c} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}
