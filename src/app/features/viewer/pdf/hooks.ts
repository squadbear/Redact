// PDF data hooks: the pdf.js document (destroyed on doc change / unmount) and lazily loaded page layout records.

import type { PDFDocumentProxy } from "pdfjs-dist";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { errorMessage } from "@/app/lib/format";
import type { PageGeometry, Rect } from "@/core/pdf/geometry";
import { type PageRecord, services } from "@/services";
import { openPdf } from "./pdfjs";

export function usePdfDocument(docId: string): { pdf?: PDFDocumentProxy; error?: string } {
  const [state, setState] = useState<{ pdf?: PDFDocumentProxy; error?: string }>({});
  useEffect(() => {
    let alive = true;
    let task: Awaited<ReturnType<typeof openPdf>> | undefined;
    setState({});
    (async () => {
      try {
        const bytes = await services.getFileBytes(docId);
        if (!alive) return;
        task = await openPdf(bytes);
        if (!alive) {
          void task.destroy();
          return;
        }
        const pdf = await task.promise;
        if (alive) setState({ pdf });
      } catch (e) {
        if (alive) setState({ error: errorMessage(e) });
      }
    })();
    return () => {
      alive = false;
      // Destroys the document, its worker-side resources and the worker it owns.
      void task?.destroy();
    };
  }, [docId]);
  return state;
}

export interface PageData {
  index: number;
  start: number;
  end: number;
  box: Rect;
  rotate: number;
  needsOcr: boolean;
  geom: PageGeometry;
}

/** Max page layouts kept in memory (~12 bytes/char, ~35 KB per dense page). */
const MAX_CACHED_PAGES = 48;

function toPageData(r: PageRecord, text: string): PageData {
  return {
    index: r.index,
    start: r.start,
    end: r.end,
    box: r.box,
    rotate: r.rotate,
    needsOcr: r.needsOcr,
    geom: { text: text.slice(r.start, r.end), charLine: r.geom.charLine, charU: r.geom.charU, lines: r.geom.lines },
  };
}

export interface PageRecords {
  get(index: number): PageData | undefined;
  /** Loads the layouts of pages from..to (inclusive) that are not cached yet. */
  ensure(from: number, to: number): void;
  /** Bumps whenever new pages arrive (use as a memo/effect dependency). */
  version: number;
  /** Box/rotate of the first loaded page (estimate for pages not loaded yet). */
  fallback?: { box: Rect; rotate: number };
  error?: string;
}

export function usePageRecords(docId: string, pageCount: number, text: string): PageRecords {
  const cache = useRef(new Map<number, PageData>());
  const inflight = useRef(new Set<number>());
  const center = useRef(0);
  const fallback = useRef<{ box: Rect; rotate: number } | undefined>(undefined);
  const [version, bump] = useReducer((x: number) => x + 1, 0);
  const [error, setError] = useState<string>();
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    cache.current = new Map();
    inflight.current = new Set();
    fallback.current = undefined;
    setError(undefined);
    bump();
    return () => {
      alive.current = false;
      cache.current = new Map();
    };
  }, [docId]);

  const ensure = useCallback(
    (from: number, to: number) => {
      const a = Math.max(0, from),
        b = Math.min(pageCount - 1, to);
      if (b < a) return;
      center.current = (a + b) >> 1;
      let lo = -1,
        hi = -1;
      for (let i = a; i <= b; i++) {
        if (cache.current.has(i) || inflight.current.has(i)) continue;
        if (lo < 0) lo = i;
        hi = i;
      }
      if (lo < 0) return;
      for (let i = lo; i <= hi; i++) inflight.current.add(i);
      const requested = docId;
      services
        .getPages(docId, lo, hi)
        .then(
          (recs) => {
            if (!alive.current || requested !== docId) return;
            for (const r of recs) {
              const d = toPageData(r, text);
              cache.current.set(r.index, d);
              if (!fallback.current) fallback.current = { box: d.box, rotate: d.rotate };
            }
            // Evict the layouts farthest from the area being viewed.
            if (cache.current.size > MAX_CACHED_PAGES) {
              const keys = [...cache.current.keys()].sort(
                (x, y) => Math.abs(y - center.current) - Math.abs(x - center.current),
              );
              for (const k of keys.slice(0, cache.current.size - MAX_CACHED_PAGES)) cache.current.delete(k);
            }
            bump();
          },
          (e: unknown) => {
            if (alive.current) setError(errorMessage(e));
          },
        )
        .finally(() => {
          for (let i = lo; i <= hi; i++) inflight.current.delete(i);
        });
    },
    [docId, pageCount, text],
  );

  const get = useCallback((i: number) => cache.current.get(i), []);
  // Stable identity between page arrivals so memoized pages do not re-render on unrelated updates.
  return useMemo(() => ({ get, ensure, version, fallback: fallback.current, error }), [get, ensure, version, error]);
}
