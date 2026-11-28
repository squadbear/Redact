import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { type ComponentPropsWithoutRef, forwardRef, type ReactNode, useRef } from "react";
import { cn } from "@/app/lib/cn";

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;
export const DialogPortal = DialogPrimitive.Portal;

export const DialogOverlay = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>>(
  function DialogOverlay({ className, ...props }, ref) {
    return (
      <DialogPrimitive.Overlay
        ref={ref}
        className={cn(
          "fixed inset-0 z-50 bg-black/30 dark:bg-black/60",
          "data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out",
          className,
        )}
        {...props}
      />
    );
  },
);

export interface DialogContentProps extends Omit<ComponentPropsWithoutRef<typeof DialogPrimitive.Content>, "title"> {
  title: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  /** sm 420px, md 560px, lg 760px, xl 960px. */
  size?: "sm" | "md" | "lg" | "xl";
  /** Visually hide the header (title stays available to screen readers). */
  hideHeader?: boolean;
  /** Remove body padding (lists / custom layouts). */
  flush?: boolean;
  hideClose?: boolean;
}

const sizes = { sm: "max-w-[420px]", md: "max-w-[560px]", lg: "max-w-[760px]", xl: "max-w-[960px]" } as const;

/** Centered modal with header (title + description), scrollable body and optional footer. */
export const DialogContent = forwardRef<HTMLDivElement, DialogContentProps>(function DialogContent(
  { title, description, footer, size = "md", hideHeader, flush, hideClose, className, children, ...props },
  ref,
) {
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        ref={ref}
        className={cn(
          "fixed left-1/2 top-1/2 z-50 flex max-h-[min(88vh,860px)] w-[calc(100vw-24px)] -translate-x-1/2 -translate-y-1/2 flex-col",
          "overflow-hidden rounded-xl border border-border bg-elevated text-text shadow-popover outline-none",
          "data-[state=open]:animate-dialog-in data-[state=closed]:animate-fade-out",
          sizes[size],
          className,
        )}
        {...props}
      >
        <div
          className={cn(
            "flex shrink-0 items-start gap-3 px-5 pb-3 pt-4",
            !hideClose && "pr-12",
            hideHeader && "sr-only",
          )}
        >
          <div className="min-w-0 flex-1">
            <DialogPrimitive.Title className="text-[15px] font-semibold leading-6 tracking-[-0.01em]">
              {title}
            </DialogPrimitive.Title>
            {description ? (
              <DialogPrimitive.Description className="mt-0.5 text-[13px] leading-snug text-muted">
                {description}
              </DialogPrimitive.Description>
            ) : (
              <DialogPrimitive.Description className="sr-only">
                {typeof title === "string" ? title : "Dialog"}
              </DialogPrimitive.Description>
            )}
          </div>
        </div>
        <div className={cn("min-h-0 flex-1 overflow-y-auto", !flush && "px-5 pb-4")}>{children}</div>
        {footer && (
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border bg-panel/60 px-5 py-3">
            {footer}
          </div>
        )}
        {/* Last in DOM order so initial focus lands on the dialog's own content, not on Close. */}
        {!hideClose && (
          <DialogPrimitive.Close
            aria-label="Close"
            className="focus-ring absolute right-3.5 top-3.5 grid size-7 place-items-center rounded-md text-muted hover:bg-subtle hover:text-text"
          >
            <X className="size-4" />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
});

/**
 * Confirmation dialog for destructive or important actions. Focus goes to `initialFocus` on open and back to the element
 * that opened it on close (or to `returnFocus()` when that element is gone or disabled), never to the page body. After
 * the action was confirmed it goes to `confirmedFocus()` when given (e.g. a row whose button the action removes).
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  destructive,
  onConfirm,
  loading,
  children,
  initialFocus,
  returnFocus,
  confirmedFocus,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  loading?: boolean;
  onConfirm(): void;
  children?: ReactNode;
  /**
   * Button focused on open. Defaults to "cancel" for destructive actions (Enter, Enter never destroys anything) and to
   * "confirm" otherwise.
   */
  initialFocus?: "confirm" | "cancel";
  /** Where focus goes on close when the element that opened the dialog no longer exists (e.g. a deleted row). */
  returnFocus?: () => HTMLElement | null | undefined;
  /** Where focus goes when the dialog closes after the action was confirmed (not cancelled). */
  confirmedFocus?: () => HTMLElement | null | undefined;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  /** Confirm was pressed and the dialog was not dismissed since (the caller closes it when the action succeeds). */
  const confirmed = useRef(false);
  const first = initialFocus ?? (destructive ? "cancel" : "confirm");
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        // Radix reports only the user's own closes (Cancel, Escape, outside click): nothing was confirmed then.
        if (!o) confirmed.current = false;
        onOpenChange(o);
      }}
    >
      <DialogContent
        size="sm"
        title={title}
        description={description}
        onOpenAutoFocus={(e) => {
          // Still the element that opened the dialog: focus has not moved into it yet.
          const a = document.activeElement;
          opener.current = a instanceof HTMLElement && a !== document.body ? a : null;
          confirmed.current = false;
          e.preventDefault();
          (first === "cancel" ? cancelRef : confirmRef).current?.focus();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          const o = opener.current;
          opener.current = null;
          const after = confirmed.current ? confirmedFocus?.() : undefined;
          confirmed.current = false;
          const usable = (el: HTMLElement | null | undefined): el is HTMLElement =>
            !!el?.isConnected && !el.closest("[inert]") && !(el as HTMLButtonElement).disabled;
          const target = usable(after) ? after : usable(o) ? o : returnFocus?.();
          target?.focus();
        }}
        footer={
          <>
            <DialogClose asChild>
              <button
                ref={cancelRef}
                type="button"
                className="focus-ring inline-flex h-8 items-center rounded-md border border-border bg-panel px-3 text-[13px] font-medium hover:bg-subtle"
              >
                {cancelLabel}
              </button>
            </DialogClose>
            <button
              ref={confirmRef}
              type="button"
              disabled={loading}
              onClick={() => {
                confirmed.current = true;
                onConfirm();
              }}
              className={cn(
                "focus-ring inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] font-medium shadow-raised disabled:opacity-50",
                destructive ? "bg-danger text-white hover:bg-danger/90" : "bg-accent text-accent-fg hover:bg-accent/90",
              )}
            >
              {loading && (
                <span
                  aria-hidden
                  className="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent"
                />
              )}
              {confirmLabel}
            </button>
          </>
        }
      >
        {children}
      </DialogContent>
    </Dialog>
  );
}
