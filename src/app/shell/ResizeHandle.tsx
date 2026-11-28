import { type KeyboardEvent, type PointerEvent, useRef } from "react";
import { cn } from "@/app/lib/cn";

export interface ResizeHandleProps {
  /** Which column the handle resizes: the left column grows to the right, the right column to the left. */
  side: "left" | "right";
  width: number;
  min: number;
  max: number;
  defaultWidth: number;
  onResize(width: number): void;
  label: string;
}

/** Vertical splitter between columns: drag, arrow keys (±16px) and double-click to reset. */
export function ResizeHandle({ side, width, min, max, defaultWidth, onResize, label }: ResizeHandleProps) {
  const start = useRef<{ x: number; w: number } | null>(null);
  const clamp = (w: number) => Math.round(Math.max(min, Math.min(max, w)));

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, w: width };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    const dx = e.clientX - start.current.x;
    onResize(clamp(start.current.w + (side === "left" ? dx : -dx)));
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    start.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 48 : 16;
    const grow = side === "left" ? "ArrowRight" : "ArrowLeft";
    const shrink = side === "left" ? "ArrowLeft" : "ArrowRight";
    if (e.key === grow) {
      e.preventDefault();
      onResize(clamp(width + step));
    } else if (e.key === shrink) {
      e.preventDefault();
      onResize(clamp(width - step));
    } else if (e.key === "Home") {
      e.preventDefault();
      onResize(min);
    } else if (e.key === "End") {
      e.preventDefault();
      onResize(max);
    }
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => onResize(defaultWidth)}
      onKeyDown={onKeyDown}
      className={cn(
        "group relative z-10 w-px shrink-0 cursor-col-resize bg-border outline-none",
        "before:absolute before:inset-y-0 before:-left-1.5 before:-right-1.5 before:content-['']",
        "after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:bg-accent after:opacity-0 after:transition-opacity after:content-['']",
        "hover:after:opacity-60 focus-visible:after:opacity-100 active:after:opacity-100",
      )}
    />
  );
}
