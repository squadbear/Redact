// Which kind of workspace this page is (added for incognito).
//
//   normal     "/app/"            collections persisted in IndexedDB ("pseudoano"), detection cache, UI prefs in localStorage
//   incognito  "/app/?incognito"  one-off session, like a browser incognito window: the whole services layer runs on an
//                                 in-memory IndexedDB (src/services/db.ts), the detection cache is bypassed, the UI stores
//                                 nothing, and everything dies with the tab
//   launcher   "/app/"            the localhost launcher holds the source snapshot and
//                                 saves approved requests. Browser state uses the same in-memory workspace as incognito.
//
// The package build selects the launcher before any database or preferences are initialized. Only the hosted
// workspace uses the URL to opt into incognito.

export const LOCAL_LAUNCHER = import.meta.env.MODE === "localhost";
export const INCOGNITO_PARAM = "incognito";
export const WORKSPACE_URL = "/app/";
/** URL of a new incognito session (same origin; opened in a new tab by the UI). */
export const INCOGNITO_URL = `${WORKSPACE_URL}?${INCOGNITO_PARAM}`;

let detected: boolean | undefined;
let override: boolean | undefined;

/**
 * True when a URL asks for an incognito session: a query parameter "incognito" (any value, any letter case, so
 * "?incognito=0" fails safe) or the hash "#incognito". Near-miss URLs must never land in the persistent workspace.
 */
export function detectIncognito(url: { search: string; hash: string }): boolean {
  for (const key of new URLSearchParams(url.search).keys())
    if (key.trim().toLowerCase() === INCOGNITO_PARAM) return true;
  return url.hash.replace(/^#/, "").trim().toLowerCase() === INCOGNITO_PARAM;
}

function detect(): boolean {
  try {
    if (typeof window === "undefined" || typeof document === "undefined" || typeof location === "undefined")
      return false;
    return detectIncognito(location);
  } catch {
    return false;
  }
}

/** True in an incognito (one-off, nothing persisted) session. */
export function isIncognito(): boolean {
  if (override !== undefined) return override;
  if (LOCAL_LAUNCHER) return true;
  detected ??= detect();
  return detected;
}

/** Test hook: force the flag (undefined = back to detection). Must be set before modules that read it at import. */
export function __setIncognitoForTests(value: boolean | undefined): void {
  override = value;
}
