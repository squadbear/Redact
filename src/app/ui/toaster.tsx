import { Toaster as Sonner } from "sonner";
import { useResolvedTheme } from "@/app/lib/theme";

/** App toaster (sonner) styled with the design tokens. Use `toast` from "@/app/ui". */
export function Toaster() {
  const theme = useResolvedTheme();
  return (
    <Sonner
      theme={theme}
      position="bottom-left"
      visibleToasts={4}
      gap={8}
      // Above the privacy note at the bottom of the app (LocalNote publishes its height).
      offset={{ bottom: "calc(var(--local-note-h, 0px) + 12px)", left: 16 }}
      mobileOffset={{ bottom: "calc(var(--local-note-h, 0px) + 12px)" }}
      closeButton
      toastOptions={{
        classNames: {
          toast:
            "!rounded-lg !border !border-border !bg-elevated !text-text !shadow-popover !text-[13px] !gap-2.5 !py-3 !px-3.5 !font-sans",
          title: "!font-medium !leading-snug",
          description: "!text-muted !text-xs !leading-snug",
          actionButton: "!bg-accent !text-accent-fg !rounded-md !text-xs !font-medium !h-7 !px-2.5",
          cancelButton: "!bg-subtle !text-text !rounded-md !text-xs !h-7 !px-2.5",
          closeButton: "!bg-elevated !border-border !text-muted hover:!text-text",
          error: "[&_[data-icon]]:!text-danger",
          warning: "[&_[data-icon]]:!text-warn",
          success: "[&_[data-icon]]:!text-ok",
          info: "[&_[data-icon]]:!text-accent",
        },
      }}
    />
  );
}

export { toast } from "sonner";
