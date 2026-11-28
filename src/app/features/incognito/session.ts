// Page-level behaviour of an incognito tab: title + favicon, leave guard, ending the session.
// The session's data lives in this page's memory only (src/services/db.ts), so ending it = leaving the page.
import { useEffect } from "react";
import { INCOGNITO_TITLE } from "@/app/lib/incognito";

const FAVICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%23272040'/%3E" +
  "%3Crect x='7' y='10' width='10' height='4' rx='1.5' fill='white'/%3E%3Crect x='7' y='18' width='18' height='4' rx='1.5' fill='white' fill-opacity='.55'/%3E%3C/svg%3E";

let ending = false;

/** Call once at boot in an incognito tab (main.tsx). */
export function bootIncognitoPage(): void {
  document.title = INCOGNITO_TITLE;
  document.documentElement.dataset.workspace = "incognito";
  const icon = document.querySelector<HTMLLinkElement>("link[rel~='icon']");
  if (icon) icon.href = FAVICON;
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
  location.replace("/");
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
