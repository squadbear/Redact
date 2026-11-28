// Incognito sessions from the UI's side (added for incognito). The flag itself lives in src/services/workspace.ts.
import { BRAND } from "@/config/brand";
import { INCOGNITO_URL, isIncognito } from "@/services/workspace";

export { INCOGNITO_URL, isIncognito };

export const INCOGNITO_TITLE = `Incognito · ${BRAND.name}`;
export const INCOGNITO_TOOLTIP = "Redact files in a new tab. Nothing from it is stored in the browser.";

/**
 * Opens a new incognito session in a new tab (entry points: top bar, collection menu, command palette, empty state).
 * "noopener": like a browser incognito window, the session gets its own browsing context group (normally its own
 * renderer process, heap and event loop), so a crash or out-of-memory in a large one-off session never takes the
 * collection tab down, and neither tab holds a reference to the other.
 */
export function openIncognito(): void {
  window.open(INCOGNITO_URL, "_blank", "noopener");
}
