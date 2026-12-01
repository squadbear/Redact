// Global keyboard shortcuts (single source for the handler and the "?" help dialog).
import { useEffect } from "react";
import { triggerQuickDownload } from "@/app/features/incognito";
import { openFilePicker } from "@/app/features/upload";
import { isIncognito } from "@/app/lib/incognito";
import { APP_EVENTS, emitAppEvent, hasMod, isTypingTarget } from "@/app/lib/platform";
import { showRightPanel, toggleLeftPanel, toggleRightPanel } from "@/app/shell/panels";
import { useUi } from "@/app/state/ui";
import { resolveShortcut } from "./keymap";

/** Opens the search tab in the review column and asks it to focus its input. */
export function openSearchPanel(): void {
  useUi.getState().setPanel("search");
  showRightPanel();
  // Let the panel mount (or switch tabs) before asking it to focus.
  requestAnimationFrame(() => requestAnimationFrame(() => emitAppEvent(APP_EVENTS.focusSearch)));
}

type Action = () => void;

export function useGlobalShortcuts(available?: Record<string, Action>): void {
  useEffect(() => {
    const actions: Record<string, Action> = available ?? {
      command: () => {
        const s = useUi.getState();
        s.openDialog("command", !s.dialogs.command);
      },
      search: () => {
        useUi.getState().openDialog("command", false);
        openSearchPanel();
      },
      export: () => useUi.getState().openDialog("export"),
      settings: () => useUi.getState().openSettings(),
      upload: openFilePicker,
      "quick-download": triggerQuickDownload,
      shortcuts: () => useUi.getState().openDialog("shortcuts"),
      "toggle-left": toggleLeftPanel,
      "toggle-right": toggleRightPanel,
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const id = resolveShortcut(e, isTypingTarget(e.target), hasMod(e));
      if (!id || !actions[id]) return;
      // Mod+S is the incognito quick download; the normal app leaves it to the browser.
      if (id === "quick-download" && !isIncognito()) return;
      // While a modal (dialog, sheet) is open, shortcuts would act behind it; only Mod+K may close the palette.
      const ui = useUi.getState();
      const modalOpen =
        Object.values(ui.dialogs).some(Boolean) || !!document.querySelector("[role=dialog][data-state=open]");
      if (modalOpen && !(id === "command" && ui.dialogs.command)) return;
      e.preventDefault();
      actions[id]?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [available]);
}
