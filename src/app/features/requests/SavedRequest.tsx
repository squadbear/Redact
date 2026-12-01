import { RotateCcw, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { ReplyRestorer, type RestoredResult } from "@/app/features/export/ReplyRestorer";
import { errorMessage, plural } from "@/app/lib/format";
import { Button, ConfirmDialog } from "@/app/ui";
import type { LocalBridge, RequestSummary } from "./bridge";

export type Saved = RequestSummary & { text: string; exportedFiles?: string[] };

export function SavedRequest({
  bridge,
  request,
  initialReply,
  onAgain,
  onForgotten,
}: {
  bridge: LocalBridge;
  request: Saved;
  /** The reply file passed to redact open ID REPLY. */
  initialReply?: string;
  onAgain(): Promise<void>;
  onForgotten(): void;
}) {
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [error, setError] = useState("");
  const [forget, setForget] = useState(false);
  const exported = request.exportedFiles ?? [];
  async function run(action: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="mx-auto flex max-w-3xl flex-col gap-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Restore a reply</h1>
        <p className="mt-1 text-sm text-muted">
          {request.requestId} · {new Date(request.createdAt).toLocaleString()} · {plural(request.sourceCount, "source")}
        </p>
      </header>
      <details className="rounded-lg border border-border bg-panel p-3 text-sm">
        <summary className="cursor-pointer font-medium">
          {exported.length ? "Files you shared" : "Text you shared"}
        </summary>
        {exported.length ? (
          <ul className="mt-2 list-disc pl-5">
            {exported.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        ) : (
          <pre className="mt-3 max-h-64 overflow-y-auto font-mono text-xs whitespace-pre-wrap wrap-anywhere">
            {request.text}
          </pre>
        )}
      </details>
      <ReplyRestorer
        label="Paste AI reply"
        inputId="ai-reply"
        initialReply={initialReply}
        restore={(reply) => bridge.json<RestoredResult>("restore", "POST", { requestId: request.requestId, reply })}
      />
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <div className="flex gap-2 border-t border-border pt-3">
        <Button disabled={busy} onClick={() => void run(onAgain)}>
          <RotateCcw />
          Review again
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => setForget(true)}>
          <Trash2 />
          Forget review
        </Button>
      </div>
      <ConfirmDialog
        open={forget}
        onOpenChange={setForget}
        title="Forget this review?"
        description="This removes its approved text and private restoration mapping from this computer. Saved copies remain wherever you put them."
        confirmLabel="Forget review"
        destructive
        onConfirm={() =>
          void run(async () => {
            await bridge.json(`requests/${encodeURIComponent(request.requestId)}`, "DELETE");
            onForgotten();
          })
        }
      />
    </section>
  );
}
