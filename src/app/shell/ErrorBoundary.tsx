import { Component, type ErrorInfo, type ReactNode } from "react";
import { isIncognito } from "@/services/workspace";

interface State {
  error?: Error;
}

/** Last-resort boundary: a friendly screen with "Try again" (re-render) and "Reset view" (clears UI prefs). */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = {};

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Message + component stack only: never document text.
    console.error("pseudoano UI crashed:", error.message, info.componentStack);
  }

  private resetView = () => {
    // An incognito tab never touches the main app's stored preferences (and reloading it starts a fresh session).
    if (!isIncognito()) {
      try {
        localStorage.removeItem("pseudoano.ui.v1");
      } catch {
        /* storage unavailable */
      }
    }
    location.reload();
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="grid h-full place-items-center bg-bg p-6 text-text">
        <div
          role="alert"
          className="flex w-full max-w-md flex-col gap-4 rounded-xl border border-border bg-panel p-6 shadow-popover"
        >
          <div className="flex flex-col gap-1">
            <h1 className="text-[15px] font-semibold">Something went wrong</h1>
            <p className="text-[13px] leading-relaxed text-muted">
              {isIncognito()
                ? "The interface hit an unexpected error. This incognito session lives in this tab's memory only: try again first, reloading discards its documents."
                : "The interface hit an unexpected error. Your documents and review decisions are stored in this browser and are not affected."}
            </p>
          </div>
          <pre className="max-h-32 overflow-auto rounded-md bg-subtle p-2.5 font-mono text-[11px] leading-relaxed text-muted whitespace-pre-wrap break-words">
            {error.message || error.name}
          </pre>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={this.resetView}
              className="focus-ring inline-flex h-8 items-center rounded-md border border-border bg-panel px-3 text-[13px] font-medium hover:bg-subtle"
            >
              {isIncognito() ? "Reload (discards the session)" : "Reset view"}
            </button>
            <button
              type="button"
              onClick={() => this.setState({ error: undefined })}
              className="focus-ring inline-flex h-8 items-center rounded-md bg-accent px-3 text-[13px] font-medium text-accent-fg hover:bg-accent/90"
            >
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }
}
