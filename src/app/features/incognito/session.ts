// Page-level behaviour of an incognito tab: title + favicon, leave guard, ending the session.
// The session's data lives in this page's memory only (src/services/db.ts), so ending it = leaving the page.
import { useEffect } from "react";
import { INCOGNITO_TITLE } from "@/app/lib/incognito";
import incognitoIcon from "@/assets/brand/squadbear-incognito.png";
import { WORKSPACE_URL } from "@/services/workspace";

let ending = false;

/** Call once at boot in an incognito tab (main.tsx). */
export function bootIncognitoPage(): void {
  document.title = INCOGNITO_TITLE;
  document.documentElement.dataset.workspace = "incognito";
  const icon = document.querySelector<HTMLLinkElement>("link[rel~='icon']");
  if (icon) icon.href = incognitoIcon;
}

/**
 * Discards the session: closes the tab when the browser lets a script close it (a tab the app opened, with or without
 * an opener, also after a reload), otherwise goes to the normal app. Nothing needs deleting: the data lives in this
 * page's memory. Tabs are opened with "noopener" (src/app/lib/incognito.ts), so window.opener can't tell them apart.
 */
export function endIncognitoSession(): void {
  ending = true;
  try {
    window.close();
  } catch {
    /* not closable */
  }
  if (window.closed) return;
  location.replace(WORKSPACE_URL);
}

/** Asks before the tab is closed or reloaded while the session holds documents (they can't be recovered). */
export function useLeaveGuard(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (ending) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [active]);
}
