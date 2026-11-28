// One PDF page: pdf.js canvas (rendered via a small queue, cached as ImageBitmaps) + absolutely positioned overlay
// with mention boxes, the text selection and focus flashes. Selection works on the geometry (hit testing), not on a
// DOM text layer, so it maps exactly onto the document offsets the mentions use. With the area tool a drag draws a
// box instead (AreaLayer shows and edits the boxes); a click still reaches mentions and a double-click still selects
// a word.

import { ScanLine } from "lucide-react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { memo, type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from "react";
import type { ViewerMode, ViewerTool } from "@/app/state/ui";
import type { Rect } from "@/core/pdf/geometry";
import { LABEL_GROUP } from "@/core/types";
import type { AreaRedaction, DocReplacement, MentionRecord } from "@/services";
import { type CssRect, cssToArea, minCssSide, rectFromPoints } from "../model/areas";
import { type Box, boxStyle, hitTestCss, pageTransform, spanBoxes, trimRange, wordAt } from "../model/overlay";
import { clickGuard } from "../types";
import { AreaLayer } from "./AreaLayer";
import type { BitmapLru } from "./bitmapCache";
import type { PageData } from "./hooks";

// ------------------------------------------------------------------------------------------------ render queue

/** At most two pages render at once; later requests wait (and drop out if their page unmounts). */
const MAX_PARALLEL = 2;
let running = 0;
const waiting: Array<() => void> = [];

function acquire(): Promise<() => void> {
  return new Promise((resolve) => {
    const grant = () => {
      running++;
      let released = false;
      resolve(() => {
        if (released) return;
        released = true;
        running--;
        waiting.shift()?.();
      });
    };
    if (running < MAX_PARALLEL) grant();
    else waiting.push(grant);
  });
}

const isCancel = (e: unknown) => e instanceof Error && e.name === "RenderingCancelledException";

interface CanvasProps {
  pdf: PDFDocumentProxy;
  docId: string;
  index: number;
  scale: number;
  cache: BitmapLru;
}

const PageCanvas = memo(function PageCanvas({ pdf, docId, index, scale, cache }: CanvasProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"empty" | "ready" | "error">("empty");

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const px = scale * dpr;
    const key = `${docId}:${index}@${px.toFixed(3)}`;
    const draw = (bmp: ImageBitmap) => {
      if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
        canvas.width = bmp.width;
        canvas.height = bmp.height;
      }
      canvas.getContext("2d")?.drawImage(bmp, 0, 0);
      setState("ready");
    };
    const hit = cache.get(key);
    if (hit) {
      draw(hit);
      return;
    }

    let cancelled = false;
    let task: RenderTask | undefined;
    let release: (() => void) | undefined;
    // Small delay: pages flying by during a fast scroll never start rendering.
    const timer = setTimeout(async () => {
      let tmp: HTMLCanvasElement | undefined;
      try {
        release = await acquire();
        if (cancelled) return;
        const page = await pdf.getPage(index + 1);
        if (cancelled) return;
        // CSS scale already includes 96/72; pdf.js viewport scale 1 = 1 px per point.
        const vp = page.getViewport({ scale: px });
        tmp = document.createElement("canvas");
        tmp.width = Math.max(1, Math.round(vp.width));
        tmp.height = Math.max(1, Math.round(vp.height));
        task = page.render({ canvas: tmp, viewport: vp, background: "#ffffff" });
        await task.promise;
        if (cancelled) return;
        const bmp = await createImageBitmap(tmp);
        if (cancelled) {
          bmp.close();
          return;
        }
        cache.set(key, bmp);
        draw(bmp);
      } catch (e) {
        if (!cancelled && !isCancel(e)) setState("error");
      } finally {
        release?.();
        if (tmp) {
          tmp.width = 0;
          tmp.height = 0;
        }
      }
    }, 50);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      task?.cancel();
      release?.();
    };
  }, [pdf, docId, index, scale, cache]);

  // Free pdf.js' per-page parsing data when the page leaves the viewport.
  useEffect(
    () => () => {
      void pdf.getPage(index + 1).then(
        (p) => p.cleanup(),
        () => undefined,
      );
    },
    [pdf, index],
  );

  return (
    <>
      <canvas ref={ref} aria-hidden className="pii-page-canvas absolute inset-0 size-full" />
      {state === "error" && (
        <div className="absolute inset-0 grid place-items-center text-xs text-danger">Could not render this page</div>
      )}
    </>
  );
});

// ------------------------------------------------------------------------------------------------ page

export interface PdfPageProps {
  pdf?: PDFDocumentProxy;
  docId: string;
  index: number;
  width: number;
  height: number;
  scale: number;
  cache: BitmapLru;
  data?: PageData;
  /** Visible mentions overlapping this page. */
  mentions?: MentionRecord[];
  replacements?: ReadonlyMap<string, DocReplacement>;
  mode: ViewerMode;
  selectedId?: string;
  /** Committed selection on this page (page-local offsets). */
  selection?: readonly [number, number];
  flash?: { start: number; end: number; nonce: number };
  scanned: boolean;
  blackedOut: boolean;
  onSelect(index: number, start: number, end: number): void;
  // ---- added for area redaction ----
  tool: ViewerTool;
  /** Area boxes on this page. */
  areas?: readonly AreaRedaction[];
  /** Box id -> 1-based number in the document. */
  areaNumbers: ReadonlyMap<string, number>;
  selectedAreaId?: string;
  /** A box was drawn on this page (user space); resolves false when it was not stored. */
  onDrawArea(index: number, rect: Rect): Promise<boolean>;
  /** Pointer down on the page outside every box. */
  onPageDown(): void;
}

const NO_AREAS: readonly AreaRedaction[] = [];

const emCache = new Map<string, number>();
let measureCtx: CanvasRenderingContext2D | null | undefined;
/** Width of `text` in em for the preview font (canvas measureText, cached; heuristic fallback). */
function emWidth(text: string): number {
  let w = emCache.get(text);
  if (w !== undefined) return w;
  if (measureCtx === undefined) measureCtx = document.createElement("canvas").getContext("2d");
  if (measureCtx) {
    measureCtx.font = "100px Helvetica, Arial, sans-serif";
    w = measureCtx.measureText(text).width / 100;
  } else w = text.length * 0.6;
  if (emCache.size > 5000) emCache.clear();
  emCache.set(text, w);
  return w;
}

/** Font size (px) that fits `text` into a box, shrinking like the export's fitText down to ~4 pt, then ellipsis. */
function fitFont(b: Box, text: string, scale: number): number {
  const byHeight = b.h * 0.8;
  const byWidth = (b.w - 3) / Math.max(0.5, emWidth(text));
  return Math.max(4 * scale, Math.min(byHeight, byWidth));
}

export const PdfPage = memo(function PdfPage(p: PdfPageProps) {
  const { data, scale, mentions, mode, replacements, selectedId } = p;
  const rootRef = useRef<HTMLDivElement>(null);
  const t = useMemo(() => (data ? pageTransform(data.box, data.rotate, scale) : undefined), [data, scale]);

  const boxes = useMemo(() => {
    if (!data || !t || !mentions?.length) return [];
    return mentions.map((m) => ({ m, boxes: spanBoxes(data.geom, m.start - data.start, m.end - data.start, t.m) }));
  }, [data, t, mentions]);

  // In-progress drag selection (page-local); the committed one comes from props.
  const drag = useRef<{ x: number; y: number; idx: number; active: boolean; pointerId: number } | null>(null);
  const [live, setLiveState] = useState<readonly [number, number] | null>(null);
  // Mirror for pointerup, which can arrive before the last move has re-rendered.
  const liveRef = useRef<readonly [number, number] | null>(null);
  const setLive = (v: readonly [number, number] | null) => {
    if (v && liveRef.current && liveRef.current[0] === v[0] && liveRef.current[1] === v[1]) return;
    liveRef.current = v;
    setLiveState(v);
  };
  const sel = live ?? p.selection;
  const selBoxes = useMemo(
    () => (data && t && sel ? spanBoxes(data.geom, sel[0], sel[1], t.m, { padU: 0.3 }) : []),
    [data, t, sel],
  );
  const flashBoxes = useMemo(
    () =>
      data && t && p.flash ? spanBoxes(data.geom, p.flash.start, p.flash.end, t.m, { padU: 2, padVRel: 0.15 }) : [],
    [data, t, p.flash],
  );

  // Area tool: the box being drawn (page CSS px), shown until the stored box arrives.
  const draw = useRef<{ x: number; y: number; active: boolean; pointerId: number } | null>(null);
  const [draft, setDraft] = useState<CssRect | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the stored boxes changing is the signal
  useEffect(() => {
    if (!draw.current) setDraft(null);
  }, [p.areas]);

  const local = (e: ReactPointerEvent) => {
    const r = rootRef.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !data || !t) return;
    // Boxes handle their own drags (AreaLayer).
    if ((e.target as Element).closest?.("[data-area-id]")) return;
    p.onPageDown();
    const [x, y] = local(e);
    if (p.tool === "area") {
      draw.current = { x, y, active: false, pointerId: e.pointerId };
      return;
    }
    drag.current = { x, y, idx: hitTestCss(data.geom, t, x, y, 4), active: false, pointerId: e.pointerId };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const dr = draw.current;
    if (dr) {
      const [x, y] = local(e);
      if (!dr.active) {
        if (Math.hypot(x - dr.x, y - dr.y) < 4) return;
        dr.active = true;
        rootRef.current?.setPointerCapture(dr.pointerId);
      }
      e.preventDefault();
      setDraft(rectFromPoints(dr.x, dr.y, x, y, p.width, p.height));
      return;
    }
    const d = drag.current;
    if (!d || !data || !t) return;
    const [x, y] = local(e);
    if (!d.active) {
      if (Math.hypot(x - d.x, y - d.y) < 4) return;
      d.active = true;
      rootRef.current?.setPointerCapture(d.pointerId);
      if (d.idx < 0) d.idx = hitTestCss(data.geom, t, d.x, d.y, 12);
    }
    e.preventDefault();
    const idx = hitTestCss(data.geom, t, x, y, 12);
    if (d.idx < 0) {
      if (idx >= 0) d.idx = idx;
      return;
    }
    if (idx < 0) return;
    const a = Math.min(d.idx, idx),
      b = Math.max(d.idx, idx) + 1;
    setLive([a, b]);
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const dr = draw.current;
    draw.current = null;
    if (dr) {
      if (!dr.active || !t) return;
      clickGuard.suppressUntil = performance.now() + 250;
      const [x, y] = local(e);
      const r = rectFromPoints(dr.x, dr.y, x, y, p.width, p.height);
      const min = minCssSide(t);
      if (r.w < min || r.h < min) {
        setDraft(null);
        return;
      }
      setDraft(r);
      void p.onDrawArea(p.index, cssToArea(r, t)).then((ok) => {
        if (!ok) setDraft(null);
        else setTimeout(() => setDraft((cur) => (cur === r && !draw.current ? null : cur)), 1000);
      });
      return;
    }
    const d = drag.current;
    drag.current = null;
    if (!d?.active) return;
    clickGuard.suppressUntil = performance.now() + 250;
    const cur = liveRef.current;
    setLive(null);
    if (!cur || !data) return;
    const [s, e2] = trimRange(data.geom.text, cur[0], cur[1]);
    if (e2 > s) p.onSelect(p.index, s, e2);
  };
  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!data || !t) return;
    const r = rootRef.current!.getBoundingClientRect();
    const idx = hitTestCss(data.geom, t, e.clientX - r.left, e.clientY - r.top, 2);
    if (idx < 0) return;
    const [s, e2] = wordAt(data.geom.text, idx);
    if (e2 > s) p.onSelect(p.index, s, e2);
  };

  const preview = mode === "preview";
  return (
    <div
      ref={rootRef}
      data-page={p.index}
      className="relative mx-auto select-none overflow-hidden rounded-[2px] bg-white shadow-[0_0_0_1px_oklch(0_0_0/0.06),0_2px_8px_-2px_oklch(0_0_0/0.16)] dark:shadow-[0_0_0_1px_oklch(1_0_0/0.08),0_4px_16px_-4px_oklch(0_0_0/0.7)]"
      style={{
        width: p.width,
        height: p.height,
        cursor: data ? (p.tool === "area" ? "crosshair" : "text") : undefined,
        // Touch drags draw boxes instead of scrolling while the area tool is on.
        touchAction: p.tool === "area" ? "none" : undefined,
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        drag.current = null;
        setLive(null);
        draw.current = null;
        setDraft(null);
      }}
      onDoubleClick={onDoubleClick}
    >
      {p.pdf ? <PageCanvas pdf={p.pdf} docId={p.docId} index={p.index} scale={scale} cache={p.cache} /> : null}
      <div className="absolute inset-0">
        {boxes.map(({ m, boxes: bs }) => {
          const r = preview ? replacements?.get(m.id) : undefined;
          const prevMode = preview ? (r ? r.mode : replacements ? "keep" : "label") : undefined;
          const text = preview ? (r ? r.replacement : `[${m.label}]`) : "";
          return bs.map((b, i) => {
            const showText =
              preview && i === 0 && prevMode !== "redact" && prevMode !== "keep" && m.status !== "suggested";
            return (
              <div
                key={`${m.id}:${i}`}
                className={preview ? "pii-box pii-prev" : "pii-box"}
                data-mid={m.id}
                data-g={LABEL_GROUP[m.label]}
                data-s={m.status}
                data-sel={m.id === selectedId ? "" : undefined}
                data-mode={prevMode}
                style={showText ? { ...boxStyle(b), fontSize: fitFont(b, text, scale) } : boxStyle(b)}
              >
                {showText ? <span>{text}</span> : null}
              </div>
            );
          });
        })}
        {selBoxes.map((b, i) => (
          <div
            key={`s${i}`}
            className="pii-selection"
            style={boxStyle(b)}
            data-selanchor={!live && i === selBoxes.length - 1 ? "1" : undefined}
          />
        ))}
        {flashBoxes.map((b, i) => (
          <div key={`f${p.flash?.nonce}:${i}`} className="pii-flash" style={boxStyle(b)} />
        ))}
      </div>
      {p.blackedOut && (
        <div
          className={
            preview
              ? "absolute inset-0 bg-black"
              : "pointer-events-none absolute inset-0 bg-[repeating-linear-gradient(135deg,oklch(0_0_0/0.12)_0_6px,transparent_6px_14px)]"
          }
        >
          <span className="absolute left-2 top-2 rounded bg-black/80 px-1.5 py-0.5 text-[11px] font-medium text-white">
            Blacked out on export
          </span>
        </div>
      )}
      {t && (
        <AreaLayer
          docId={p.docId}
          page={p.index}
          areas={p.areas ?? NO_AREAS}
          numbers={p.areaNumbers}
          t={t}
          width={p.width}
          height={p.height}
          preview={preview}
          selectedId={p.selectedAreaId}
          draft={draft}
        />
      )}
      {p.scanned && !p.blackedOut && (
        <span className="pointer-events-none absolute left-2 top-2 inline-flex items-center gap-1 rounded bg-warn/90 px-1.5 py-0.5 text-[11px] font-medium text-black">
          <ScanLine className="size-3" /> Scanned page — no text layer
        </span>
      )}
    </div>
  );
});
