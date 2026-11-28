// PDF "Original" layout: virtualized vertical page list. Only pages in view (+1 overscan) mount a canvas; page
// layouts (geometry) load for the visible range ±2; rendered bitmaps live in a small LRU that is cleared on unmount.

import { useVirtualizer } from "@tanstack/react-virtual";
import { FileWarning } from "lucide-react";
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useUi } from "@/app/state/ui";
import { EmptyState, Spinner } from "@/app/ui";
import { LIMITS } from "@/config/limits";
import type { Rect } from "@/core/pdf/geometry";
import { services } from "@/services";
import { run } from "../actions";
import { areasByPage, areaToCss, sortAreas } from "../model/areas";
import { bucketByRanges, pageRangesFromText, rangeIndexAt } from "../model/mentions";
import { PDF_TO_CSS, pageCssSize, pageTransform, spanBoxes } from "../model/overlay";
import { selectorAnchor, type ViewProps } from "../types";
import { BitmapLru } from "./bitmapCache";
import { usePageRecords, usePdfDocument } from "./hooks";
import { PdfPage } from "./PdfPage";

const GAP = 16;
const PAD = 20;
const DEFAULT_PAGE = { box: [0, 0, 612, 792] as [number, number, number, number], rotate: 0 };

export function PdfView(props: ViewProps) {
  const { doc, content, mentions, zoom, focus, selection, onSelection, onPageChange, handleRef } = props;
  const { pdf, error } = usePdfDocument(doc.id);
  const pageRanges = useMemo(() => pageRangesFromText(content.text), [content.text]);
  const pageCount = Math.max(doc.pageCount ?? 0, pageRanges.length);
  const records = usePageRecords(doc.id, pageCount, content.text);
  const scale = zoom * PDF_TO_CSS;
  const scrollRef = useRef<HTMLDivElement>(null);
  const cache = useMemo(() => new BitmapLru(LIMITS.maxRenderedPages), []);
  useEffect(() => () => cache.clear(), [cache]);

  const fallback = records.fallback ?? DEFAULT_PAGE;
  // biome-ignore lint/correctness/useExhaustiveDependencies: records.version stands for the page layouts that arrive later
  const sizeOf = useCallback(
    (i: number) => {
      const d = records.get(i) ?? fallback;
      return pageCssSize(d.box, d.rotate, scale);
      // records.version: sizes change when page layouts arrive
    },
    [records.get, records.version, fallback, scale],
  );

  const virtualizer = useVirtualizer({
    count: pageCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => sizeOf(i).height + GAP,
    overscan: 1,
    paddingStart: PAD,
    paddingEnd: PAD,
  });
  useEffect(() => {
    virtualizer.measure();
  }, [virtualizer, sizeOf]);

  const items = virtualizer.getVirtualItems();
  const first = items[0]?.index ?? 0;
  const last = items[items.length - 1]?.index ?? 0;
  useEffect(() => {
    if (pageCount) records.ensure(first - 2, last + 2);
  }, [first, last, pageCount, records.ensure, records.version]);

  const byPage = useMemo(() => bucketByRanges(mentions, pageRanges), [mentions, pageRanges]);
  const contentWidth = useMemo(() => {
    let w = sizeOf(first).width;
    for (const it of items) w = Math.max(w, sizeOf(it.index).width);
    return w;
  }, [items, sizeOf, first]);

  // ---- current page (for the toolbar) ----
  const reportPage = useRef(-1);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const it = virtualizer.getVirtualItemForOffset(el.scrollTop + el.clientHeight / 3);
        if (it && it.index !== reportPage.current) {
          reportPage.current = it.index;
          onPageChange(it.index);
        }
      });
    };
    onScroll();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, [virtualizer, onPageChange]);

  // ---- imperative handle ----
  const setZoom = useUi((s) => s.setZoom);
  useImperativeHandle(
    handleRef,
    () => ({
      scrollToPage: (i) => virtualizer.scrollToIndex(Math.max(0, Math.min(pageCount - 1, i)), { align: "start" }),
      fitWidth: () => {
        const el = scrollRef.current;
        if (!el) return;
        const d = records.get(Math.max(0, reportPage.current)) ?? fallback;
        const wPts = pageCssSize(d.box, d.rotate, 1).width;
        setZoom(Math.max(0.25, (el.clientWidth - 2 * PAD - 8) / (wPts * PDF_TO_CSS)));
      },
      topOffset: () => {
        const el = scrollRef.current;
        const it = el ? virtualizer.getVirtualItemForOffset(el.scrollTop) : undefined;
        return pageRanges[it?.index ?? 0]?.start ?? 0;
      },
    }),
    [virtualizer, pageCount, records, fallback, setZoom, pageRanges],
  );

  // ---- focus requests: scroll the range into view and flash it ----
  const pendingFocus = useRef<typeof focus>(undefined);
  const [flash, setFlash] = useState<{ page: number; start: number; end: number; nonce: number } | null>(null);
  const tryFocus = useCallback(() => {
    const f = pendingFocus.current;
    const el = scrollRef.current;
    if (!f || !el) return;
    const page = Math.max(0, rangeIndexAt(pageRanges, f.start));
    const d = records.get(page);
    if (!d) {
      records.ensure(page - 1, page + 1);
      virtualizer.scrollToIndex(page, { align: "start" });
      return;
    }
    pendingFocus.current = undefined;
    const t = pageTransform(d.box, d.rotate, scale);
    const local: [number, number] = [f.start - d.start, f.end - d.start];
    const bs = spanBoxes(d.geom, local[0], local[1], t.m);
    const top = virtualizer.measurementsCache[page]?.start ?? 0;
    const y = bs.length ? Math.min(...bs.map((b) => b.y)) : 0;
    el.scrollTo({ top: Math.max(0, top + y - el.clientHeight / 3) });
    setFlash({ page, start: local[0], end: local[1], nonce: f.nonce });
  }, [pageRanges, records, scale, virtualizer]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: deliberately re-runs only when the listed values change
  useEffect(() => {
    if (!focus) return;
    pendingFocus.current = focus;
    tryFocus();
  }, [focus?.nonce]);
  useEffect(() => {
    if (pendingFocus.current) tryFocus();
  }, [records.version, tryFocus]);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 1600);
    return () => clearTimeout(t);
  }, [flash]);

  // ---- selection (doc offsets <-> page-local) ----
  const selPage = selection ? rangeIndexAt(pageRanges, selection.start) : -1;
  const selLocal = useMemo(() => {
    if (!selection || selPage < 0) return undefined;
    const d = records.get(selPage);
    return d ? ([selection.start - d.start, selection.end - d.start] as const) : undefined;
  }, [selection, selPage, records]);
  const recordsRef = useRef(records);
  recordsRef.current = records;
  const onSelect = useCallback(
    (index: number, s: number, e: number) => {
      const d = recordsRef.current.get(index);
      const el = scrollRef.current;
      if (!d || !el) return;
      const start = d.start + s,
        end = d.start + e;
      const rect = el.getBoundingClientRect();
      onSelection({
        start,
        end,
        text: content.text.slice(start, end).replace(/\s+/g, " "),
        anchor: selectorAnchor(
          el,
          "[data-selanchor]",
          new DOMRect(rect.left + rect.width / 2, rect.top + rect.height / 2, 0, 0),
        ),
      });
    },
    [content.text, onSelection],
  );

  // ---- area boxes (added for area redaction) ----
  const tool = useUi((s) => s.viewerTool);
  const selectedAreaId = useUi((s) => s.selectedAreaId);
  const areaFocus = useUi((s) => s.areaFocus);
  const areaList = doc.areaRedactions;
  const areaPages = useMemo(() => areasByPage(areaList ?? []), [areaList]);
  const areaNumbers = useMemo(() => new Map(sortAreas(areaList ?? []).map((a, i) => [a.id, i + 1])), [areaList]);
  const onDrawArea = useCallback(
    async (page: number, rect: Rect) => {
      const r = await run(() => services.addAreaRedaction(doc.id, { page, rect }), { error: "Couldn't add the box" });
      if (r.ok) useUi.getState().focusArea(r.value.id);
      return r.ok;
    },
    [doc.id],
  );
  const onPageDown = useCallback(() => {
    if (useUi.getState().selectedAreaId) useUi.getState().selectArea(undefined);
  }, []);
  // Focus requests (notice row, a new box): scroll the box into view once its page layout is loaded, then focus it.
  const pendingArea = useRef<typeof areaFocus>(undefined);
  const tryAreaFocus = useCallback(() => {
    const f = pendingArea.current;
    const el = scrollRef.current;
    const a = f && areaList?.find((x) => x.id === f.id);
    if (!f || !el || !a) return;
    const d = records.get(a.page);
    if (!d) {
      records.ensure(a.page - 1, a.page + 1);
      virtualizer.scrollToIndex(a.page, { align: "start" });
      return;
    }
    const top = virtualizer.measurementsCache[a.page]?.start;
    if (top === undefined) return;
    const r = areaToCss(a.rect, pageTransform(d.box, d.rotate, scale));
    if (top + r.y < el.scrollTop + 8 || top + r.y + r.h > el.scrollTop + el.clientHeight - 8)
      el.scrollTo({ top: Math.max(0, top + r.y - el.clientHeight / 3) });
    let tries = 0;
    const focus = () => {
      const box = el.querySelector<HTMLElement>(`[data-area-id="${CSS.escape(a.id)}"]`);
      if (!box) {
        if (tries++ < 20) requestAnimationFrame(focus);
        return;
      }
      if (pendingArea.current === f) pendingArea.current = undefined;
      box.focus({ preventScroll: true });
    };
    requestAnimationFrame(focus);
  }, [areaList, records, scale, virtualizer]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: deliberately re-runs only when the listed values change
  useEffect(() => {
    if (!areaFocus) return;
    pendingArea.current = areaFocus;
    tryAreaFocus();
  }, [areaFocus?.nonce]);
  useEffect(() => {
    if (pendingArea.current) tryAreaFocus();
  }, [records.version, tryAreaFocus]);

  const selectedPage = useMemo(() => {
    if (!props.selectedMentionId) return -1;
    const m = mentions.find((x) => x.id === props.selectedMentionId);
    return m ? rangeIndexAt(pageRanges, m.start) : -1;
  }, [props.selectedMentionId, mentions, pageRanges]);

  if (error) {
    return <EmptyState icon={<FileWarning />} title="Could not open this PDF" description={error} className="h-full" />;
  }
  const redact = new Set(doc.redactFullPages ?? []);
  const scanned = new Set(doc.needsOcrPages ?? []);

  return (
    <div
      ref={scrollRef}
      className="relative h-full overflow-auto bg-bg [overflow-anchor:none]"
      data-testid="pdf-scroll"
    >
      {!pdf && (
        <div className="pointer-events-none absolute inset-x-0 top-3 z-10 flex justify-center">
          <span className="inline-flex items-center gap-2 rounded-full border border-border bg-elevated px-3 py-1 text-xs text-muted shadow-raised">
            <Spinner size={12} /> Rendering pages…
          </span>
        </div>
      )}
      <div className="relative" style={{ height: virtualizer.getTotalSize(), minWidth: contentWidth + 2 * PAD }}>
        {items.map((it) => {
          const d = records.get(it.index);
          const size = sizeOf(it.index);
          const pm = byPage.get(it.index);
          return (
            <div key={it.key} className="absolute inset-x-0 px-5" style={{ top: it.start, height: it.size }}>
              <PdfPage
                pdf={pdf}
                docId={doc.id}
                index={it.index}
                width={size.width}
                height={size.height}
                scale={scale}
                cache={cache}
                data={d}
                mentions={pm}
                replacements={props.replacements}
                mode={props.mode}
                selectedId={selectedPage === it.index ? props.selectedMentionId : undefined}
                selection={selPage === it.index ? selLocal : undefined}
                flash={flash && flash.page === it.index ? flash : undefined}
                scanned={scanned.has(it.index) || !!d?.needsOcr}
                blackedOut={redact.has(it.index)}
                onSelect={onSelect}
                tool={tool}
                areas={areaPages.get(it.index)}
                areaNumbers={areaNumbers}
                selectedAreaId={selectedAreaId}
                onDrawArea={onDrawArea}
                onPageDown={onPageDown}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
