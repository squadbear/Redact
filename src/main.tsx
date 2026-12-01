import { type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { App, BrowserWorkspace } from "@/app/App";
import { bootIncognitoPage } from "@/app/features/incognito";
import { bootCollection } from "@/app/features/projects";
import { LocalBridge } from "@/app/features/requests/bridge";
import { LocalReview } from "@/app/features/requests/LocalReview";
import { isIncognito } from "@/app/lib/incognito";
import { bindDeleteCleanup } from "@/app/shell/delete-cleanup";
import { ErrorBoundary } from "@/app/shell/ErrorBoundary";
import { bindModelPrefs } from "@/app/shell/ModelStatus";
import { LOCAL_LAUNCHER } from "@/services/workspace";

// Before anything can start processing: the queue's model loads must use the user's performance preferences.
bindModelPrefs();
// Deleted collections / documents: clear UI state, search results and cached texts that still refer to them.
bindDeleteCleanup();
let session: ReactNode;
if (LOCAL_LAUNCHER) {
  const bridge = new LocalBridge(window.location.hash.slice(1));
  window.history.replaceState(null, "", window.location.pathname);
  session = <LocalReview bridge={bridge} />;
} else {
  if (isIncognito()) bootIncognitoPage();
  void bootCollection();
  session = <BrowserWorkspace />;
}

const app = (
  <ErrorBoundary>
    <App>{session}</App>
  </ErrorBoundary>
);
createRoot(document.getElementById("root")!).render(LOCAL_LAUNCHER ? app : <StrictMode>{app}</StrictMode>);
