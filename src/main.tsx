import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { App } from "@/app/App";
import { bootIncognitoPage } from "@/app/features/incognito";
import { bootCollection } from "@/app/features/projects";
import { isIncognito } from "@/app/lib/incognito";
import { bindDeleteCleanup } from "@/app/shell/delete-cleanup";
import { ErrorBoundary } from "@/app/shell/ErrorBoundary";
import { bindModelPrefs } from "@/app/shell/ModelStatus";

// Before anything can start processing: the queue's model loads must use the user's performance preferences.
bindModelPrefs();
// Deleted collections / documents: clear UI state, search results and cached texts that still refer to them.
bindDeleteCleanup();
if (isIncognito()) bootIncognitoPage();
void bootCollection();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
