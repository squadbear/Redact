import * as DialogPrimitive from "@radix-ui/react-dialog";
import type { ReactNode } from "react";
import { cn } from "@/app/lib/cn";
import { DialogOverlay } from "./dialog";

export interface SheetProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  side?: "left" | "right";
  /** Accessible title (visually hidden: sheets host panels that render their own headers). */
  title: string;
  className?: string;
  children: ReactNode;
}

/** Side drawer used for the documents / review columns on narrow screens. */
export function Sheet({ open, onOpenChange, side = "right", title, className, children }: SheetProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogOverlay />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          tabIndex={-1}
          // Focus the sheet itself rather than its first button (which would pop that button's tooltip).
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement | null)?.focus();
          }}
          className={cn(
            "fixed inset-y-0 z-50 flex w-[min(92vw,400px)] flex-col border-border bg-panel shadow-popover outline-none",
            side === "right"
              ? "right-0 border-l data-[state=open]:animate-sheet-in-right"
              : "left-0 border-r data-[state=open]:animate-sheet-in-left",
            "data-[state=closed]:animate-fade-out",
            className,
          )}
        >
          <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
