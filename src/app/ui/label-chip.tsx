import { forwardRef, type HTMLAttributes } from "react";
import { cn } from "@/app/lib/cn";
import { LABEL_INFO, labelColorClass } from "@/app/lib/labels";
import type { PiiLabel } from "@/core/types";

export interface LabelChipProps extends HTMLAttributes<HTMLSpanElement> {
  label: PiiLabel;
  size?: "xs" | "sm" | "md";
  /** Show the raw label id (PERSON_NAME) instead of the display name. */
  raw?: boolean;
  /** Dot only + name, no fill (dense tables). */
  plain?: boolean;
}

/** Coloured label pill (colour by LabelGroup). Tooltip-friendly: forwards ref and props to the span. */
export const LabelChip = forwardRef<HTMLSpanElement, LabelChipProps>(function LabelChip(
  { label, size = "sm", raw, plain, className, ...props },
  ref,
) {
  const c = labelColorClass(label);
  const info = LABEL_INFO[label];
  return (
    <span
      ref={ref}
      title={props.title ?? (raw ? info?.name : label)}
      className={cn(
        "inline-flex max-w-full shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md font-medium leading-none text-text",
        !plain && ["border", c.bg, "border-transparent"],
        size === "xs" && "h-[18px] gap-1 px-1 text-[10.5px]",
        size === "sm" && "h-5 px-1.5 text-[11px]",
        size === "md" && "h-6 px-2 text-xs",
        plain && "h-auto px-0",
        className,
      )}
      {...props}
    >
      <span aria-hidden className={cn("shrink-0 rounded-full", c.dot, size === "md" ? "size-2" : "size-1.5")} />
      <span className={cn("truncate", raw && "font-mono tracking-tight")}>{raw ? label : (info?.name ?? label)}</span>
    </span>
  );
});
