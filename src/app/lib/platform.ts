// Keyboard/platform helpers shared by shortcuts, the command palette and <Kbd/>.
import type { KeyboardEvent as ReactKeyboardEvent } from "react";

export const isMac: boolean =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad|iPod/i.test(
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
      navigator.platform ??
      navigator.userAgent,
  );

/** Display name of the primary modifier ("⌘" on macOS, "Ctrl" elsewhere). */
export const MOD = isMac ? "⌘" : "Ctrl";

/** True when Cmd (macOS) or Ctrl (others) is the only "primary" modifier held. */
export function hasMod(e: KeyboardEvent | ReactKeyboardEvent): boolean {
  return isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/** Events coming from text fields should not trigger single-key shortcuts like "?". */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (target as HTMLInputElement).type;
    return !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"].includes(type);
  }
  return false;
}

/** Custom DOM events the UI features use to talk across the tree without prop drilling. */
export const APP_EVENTS = {
  /** Fired after ui.setPanel("search") so the search panel can focus its input. */
  focusSearch: "pseudoano:focus-search",
} as const;

export function emitAppEvent(name: (typeof APP_EVENTS)[keyof typeof APP_EVENTS]): void {
  window.dispatchEvent(new CustomEvent(name));
}
