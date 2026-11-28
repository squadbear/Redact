// Area boxes of one PDF page (added for area redaction): hatched in Highlights, solid black in Preview, the box being
// drawn, and the box interactions. Click selects, drag moves, corner handles resize (pointer capture, like the text
// selection drag); a focused box moves with the arrow keys (Shift: 10 pt) and is removed with Delete / Backspace.
// Every change is one service call when the drag ends; the box keeps its new place until the record catches up.

import { type KeyboardEvent, memo, type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { useUi } from "@/app/state/ui";
import { type AreaRedaction, services } from "@/services";
import { run } from "../actions";
import {
  areaToCss,
  CORNERS,
  type Corner,
  type CssRect,
  cssToArea,
  minCssSide,
  moveRect,
  resizeRect,
} from "../model/areas";
import type { PageTransform } from "../model/overlay";
import { clickGuard } from "../types";

export interface AreaLayerProps {
  docId: string;
  page: number;
  /** This page's boxes. */
  areas: readonly AreaRedaction[];
  /** Box id -> 1-based number in the document (accessible names). */
  numbers: ReadonlyMap<string, number>;
  t: PageTransform;
  width: number;
  height: number;
  preview: boolean;
  selectedId?: string;
  /** The box being drawn (PdfPage owns that drag). */
  draft: CssRect | null;
}

interface Drag {
  id: string;
  mode: "move" | Corner;
  x: number;
  y: number;
  orig: CssRect;
  pointerId: number;
  moved: boolean;
}

const style = (r: CssRect) => ({ left: r.x, top: r.y, width: r.w, height: r.h });

export const AreaLayer = memo(function AreaLayer(p: AreaLayerProps) {
  const drag = useRef<Drag | null>(null);
  const [live, setLiveState] = useState<{ id: string; rect: CssRect } | null>(null);
  // Mirror for pointerup, which can arrive before the last move has re-rendered.
  const liveRef = useRef<{ id: string; rect: CssRect } | null>(null);
  const setLive = (v: { id: string; rect: CssRect } | null) => {
    liveRef.current = v;
    setLiveState(v);
  };
  // After a change is sent: shown until the stored boxes change (or the call fails), so the box does not jump back.
  const [pending, setPending] = useState<{ id: string; rect: CssRect } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the stored boxes changing is the signal
  useEffect(() => setPending(null), [p.areas]);

  const commit = (id: string, rect: CssRect) => {
    setPending({ id, rect });
    void run(() => services.updateAreaRedaction(p.docId, id, cssToArea(rect, p.t)), {
      error: "Couldn't move the box",
    }).then((r) => {
      if (!r.ok) setPending(null);
    });
  };
  const remove = (id: string) => {
    if (useUi.getState().selectedAreaId === id) useUi.getState().selectArea(undefined);
    void run(() => services.removeAreaRedactions(p.docId, [id]), { error: "Couldn't remove the box" });
  };

  const local = (e: ReactPointerEvent) => {
    const r = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>, a: AreaRedaction, rect: CssRect) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.focus({ preventScroll: true });
    useUi.getState().selectArea(a.id);
    const corner = (e.target as HTMLElement).dataset.handle as Corner | undefined;
    const [x, y] = local(e);
    drag.current = { id: a.id, mode: corner ?? "move", x, y, orig: rect, pointerId: e.pointerId, moved: false };
    el.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    const [x, y] = local(e);
    if (!d.moved && Math.hypot(x - d.x, y - d.y) < 3) return;
    d.moved = true;
    const rect =
      d.mode === "move"
        ? moveRect(d.orig, x - d.x, y - d.y, p.width, p.height)
        : resizeRect(d.orig, d.mode, x, y, p.width, p.height, minCssSide(p.t));
    setLive({ id: d.id, rect });
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    e.currentTarget.releasePointerCapture?.(d.pointerId);
    if (!d.moved) return;
    clickGuard.suppressUntil = performance.now() + 250;
    const rect = liveRef.current?.id === d.id ? liveRef.current.rect : null;
    setLive(null);
    if (rect) commit(d.id, rect);
  };
  const onPointerCancel = () => {
    drag.current = null;
    setLive(null);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, a: AreaRedaction, rect: CssRect) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      remove(a.id);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.blur();
      useUi.getState().selectArea(undefined);
      useUi.getState().setViewerTool("select");
      return;
    }
    const step = (e.shiftKey ? 10 : 1) * (Math.hypot(p.t.m[0], p.t.m[1]) || 1);
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const dv = delta[e.key];
    if (!dv) return;
    e.preventDefault();
    e.stopPropagation();
    commit(a.id, moveRect(rect, dv[0], dv[1], p.width, p.height));
  };

  return (
    <div className="pointer-events-none absolute inset-0">
      {p.areas.map((a) => {
        const rect = live?.id === a.id ? live.rect : pending?.id === a.id ? pending.rect : areaToCss(a.rect, p.t);
        const sel = a.id === p.selectedId;
        return (
          <button
            key={a.id}
            type="button"
            aria-label={`Box ${p.numbers.get(a.id) ?? 1} on page ${p.page + 1}`}
            aria-keyshortcuts="Delete Backspace ArrowUp ArrowDown ArrowLeft ArrowRight Escape"
            data-area-id={a.id}
            data-sel={sel ? "" : undefined}
            data-preview={p.preview ? "" : undefined}
            className="pii-area"
            style={style(rect)}
            onPointerDown={(e) => onPointerDown(e, a, rect)}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
            onKeyDown={(e) => onKeyDown(e, a, rect)}
            onFocus={() => {
              if (useUi.getState().selectedAreaId !== a.id) useUi.getState().selectArea(a.id);
            }}
          >
            {sel && CORNERS.map((c) => <span key={c} aria-hidden data-handle={c} className="pii-area-handle" />)}
          </button>
        );
      })}
      {p.draft && <div className="pii-area-draft" style={style(p.draft)} />}
    </div>
  );
});
