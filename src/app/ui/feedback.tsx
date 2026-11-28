// Display primitives: Progress, Spinner, Separator, ScrollArea, EmptyState, Skeleton.
import * as ProgressPrimitive from "@radix-ui/react-progress";
import * as ScrollAreaPrimitive from "@radix-ui/react-scroll-area";
import { type ComponentPropsWithoutRef, forwardRef, type HTMLAttributes, type ReactNode, type Ref } from "react";
import { cn } from "@/app/lib/cn";

export interface ProgressProps {
  /** 0..1 (clamped). Ignored when indeterminate. */
  value?: number;
  indeterminate?: boolean;
  tone?: "accent" | "ok" | "warn" | "danger" | "muted";
  size?: "xs" | "sm" | "md";
  className?: string;
  "aria-label"?: string;
}

const toneBg = { accent: "bg-accent", ok: "bg-ok", warn: "bg-warn", danger: "bg-danger", muted: "bg-muted" } as const;

export function Progress({
  value = 0,
  indeterminate,
  tone = "accent",
  size = "sm",
  className,
  "aria-label": ariaLabel,
}: ProgressProps) {
  const v = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  return (
    <ProgressPrimitive.Root
      value={indeterminate ? null : Math.round(v * 100)}
      max={100}
      aria-label={ariaLabel}
      className={cn(
        "relative w-full overflow-hidden rounded-full bg-border/70",
        size === "xs" ? "h-[3px]" : size === "sm" ? "h-1" : "h-1.5",
        className,
      )}
    >
      <ProgressPrimitive.Indicator
        className={cn(
          "h-full rounded-full",
          toneBg[tone],
          indeterminate
            ? "w-2/5 animate-indeterminate"
            : "w-full origin-left transition-transform duration-300 ease-out",
        )}
        style={indeterminate ? undefined : { transform: `scaleX(${v})` }}
      />
    </ProgressPrimitive.Root>
  );
}

export function Spinner({
  className,
  size = 16,
  label = "Loading",
}: {
  className?: string;
  size?: number;
  label?: string;
}) {
  return (
    <svg
      role="status"
      aria-label={label}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      className={cn("shrink-0 animate-spin text-muted", className)}
    >
      <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2" />
      <path d="M14.5 8a6.5 6.5 0 0 0-6.5-6.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function Separator({
  orientation = "horizontal",
  className,
}: {
  orientation?: "horizontal" | "vertical";
  className?: string;
}) {
  return (
    <div
      role="separator"
      aria-orientation={orientation}
      className={cn("shrink-0 bg-border", orientation === "horizontal" ? "h-px w-full" : "h-full w-px", className)}
    />
  );
}

export interface ScrollAreaProps extends ComponentPropsWithoutRef<typeof ScrollAreaPrimitive.Root> {
  viewportRef?: Ref<HTMLDivElement>;
  viewportClassName?: string;
  /** Also render a horizontal scrollbar. */
  horizontal?: boolean;
}

/** Overlay-scrollbar container. Pass `viewportRef` to virtualize content (the viewport is the scroll element). */
export const ScrollArea = forwardRef<HTMLDivElement, ScrollAreaProps>(function ScrollArea(
  { className, viewportClassName, viewportRef, horizontal, children, ...props },
  ref,
) {
  return (
    <ScrollAreaPrimitive.Root
      ref={ref}
      type="hover"
      scrollHideDelay={400}
      className={cn("relative overflow-hidden", className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        ref={viewportRef}
        className={cn("size-full rounded-[inherit] [&>div]:!block", viewportClassName)}
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      <ScrollBar orientation="vertical" />
      {horizontal && <ScrollBar orientation="horizontal" />}
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  );
});

function ScrollBar({ orientation }: { orientation: "vertical" | "horizontal" }) {
  return (
    <ScrollAreaPrimitive.Scrollbar
      orientation={orientation}
      className={cn(
        "z-10 flex touch-none select-none p-px transition-opacity duration-150 data-[state=hidden]:opacity-0",
        orientation === "vertical" ? "h-full w-2" : "h-2 flex-col",
      )}
    >
      <ScrollAreaPrimitive.Thumb className="relative flex-1 rounded-full bg-border-strong hover:bg-muted/50" />
    </ScrollAreaPrimitive.Scrollbar>
  );
}

export interface EmptyStateProps {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
  size?: "sm" | "md";
}

export function EmptyState({ icon, title, description, action, className, size = "md" }: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center text-center",
        size === "md" ? "gap-3 p-8" : "gap-2 p-5",
        className,
      )}
    >
      {icon && (
        <div
          className={cn(
            "grid place-items-center rounded-xl border border-border bg-panel text-muted shadow-raised",
            size === "md" ? "size-11 [&_svg]:size-5" : "size-9 [&_svg]:size-4",
          )}
        >
          {icon}
        </div>
      )}
      <div className="flex max-w-sm flex-col gap-1">
        <p className={cn("font-medium text-text", size === "md" ? "text-sm" : "text-[13px]")}>{title}</p>
        {description && <div className="text-[13px] leading-relaxed text-muted">{description}</div>}
      </div>
      {action && <div className="mt-1 flex items-center gap-2">{action}</div>}
    </div>
  );
}

export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden
      className={cn(
        "animate-shimmer rounded-md bg-[linear-gradient(90deg,var(--color-subtle)_0%,var(--color-border)_50%,var(--color-subtle)_100%)] bg-[length:200%_100%]",
        className,
      )}
      {...props}
    />
  );
}
