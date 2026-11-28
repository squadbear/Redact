import type { HTMLAttributes } from "react";
import { cn } from "@/app/lib/cn";
import { MOD } from "@/app/lib/platform";

export interface KbdProps extends HTMLAttributes<HTMLElement> {
  /** Keys to render as separate caps; "Mod" becomes ⌘ / Ctrl. */
  keys?: string[];
}

/** Keyboard key cap(s): <Kbd>K</Kbd> or <Kbd keys={["Mod", "K"]} />. */
export function Kbd({ keys, children, className, ...props }: KbdProps) {
  const cap =
    "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded border border-border bg-subtle px-1 font-sans text-[10.5px] font-medium leading-none text-muted";
  if (!keys)
    return (
      <kbd className={cn(cap, className)} {...props}>
        {children}
      </kbd>
    );
  return (
    <span className={cn("inline-flex items-center gap-0.5", className)} {...props}>
      {keys.map((k, i) => (
        <kbd key={i} className={cap}>
          {k === "Mod" ? MOD : k}
        </kbd>
      ))}
    </span>
  );
}
