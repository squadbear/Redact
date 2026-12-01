import { ArrowLeft, Download, FileText, FolderOpen, History, Settings } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { LocalModelSettings } from "@/app/features/settings/LocalModelSettings";
import { chooseFiles, DropOverlay } from "@/app/features/upload";
import { downloadBlob } from "@/app/lib/download";
import { errorMessage, plural } from "@/app/lib/format";
import { useMediaQuery } from "@/app/lib/hooks";
import { MQ_RIGHT_INLINE } from "@/app/shell/panels";
import { TopBar } from "@/app/shell/TopBar";
import { useUi } from "@/app/state/ui";
import { Button, Textarea } from "@/app/ui";
import type { Draft, LocalBridge, RequestSummary } from "./bridge";
import { DocumentStart, PasteSource } from "./DocumentStart";
import { PrepareRequest } from "./PrepareRequest";
import { RememberedIdentities } from "./RememberedIdentities";
import { type Saved, SavedRequest } from "./SavedRequest";

type View = "loading" | "home" | "prepare" | "recent" | "saved" | "identities" | "finished" | "cancelled";

export function LocalReview({ bridge }: { bridge: LocalBridge }) {
  const compact = !useMediaQuery(MQ_RIGHT_INLINE);
  const [view, setView] = useState<View>("loading");
  const [draft, setDraft] = useState<Draft>();
  const [saved, setSaved] = useState<Saved>();
  const [recent, setRecent] = useState<RequestSummary[]>([]);
  const [finished, setFinished] = useState<{ id: string; text: string; copied: boolean; archive?: Blob }>({
    id: "",
    text: "",
    copied: false,
  });
  const [showCopy, setShowCopy] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [initialFiles, setInitialFiles] = useState<File[]>([]);
  const [paste, setPaste] = useState(false);
  const opening = useRef(false);
  const pendingFiles = useRef<File[]>([]);
  const outgoing = useRef<HTMLTextAreaElement>(null);
  const canOpenSavedReview = draft?.mode === "dashboard" || draft?.keepOpen;
  const paired = view !== "cancelled" && (view !== "finished" || canOpenSavedReview);
  useEffect(() => {
    let here = true;
    async function start() {
      try {
        const value = await bridge.json<Draft>("draft");
        const request = value.savedRequestId
          ? await bridge.json<Saved>(`requests/${encodeURIComponent(value.savedRequestId)}`)
          : undefined;
        if (!here) return;
        setDraft(value);
        setSaved(request);
        setView(request ? "saved" : value.mode === "prepare" ? "prepare" : "home");
      } catch (err) {
        if (here) setError(errorMessage(err));
      }
    }
    void start();
    return () => {
      here = false;
    };
  }, [bridge]);
  useEffect(() => {
    if (!paired || !draft) return;
    const timer = window.setInterval(() => {
      void bridge.json("heartbeat", "POST", {}).catch(() => {});
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [bridge, paired, draft]);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  async function prepare(predecessorId?: string, files: File[] = []) {
    pendingFiles.current.push(...files);
    if (opening.current) return;
    opening.current = true;
    setPreparing(true);
    try {
      setDraft(await bridge.json<Draft>("draft", "POST", predecessorId ? { predecessorId } : {}));
      setInitialFiles(pendingFiles.current);
      setView("prepare");
    } finally {
      pendingFiles.current = [];
      opening.current = false;
      setPreparing(false);
    }
  }
  async function listRecent() {
    setRecent(await bridge.json<RequestSummary[]>("requests"));
    setView("recent");
  }
  async function openSaved(id: string) {
    setSaved(await bridge.json<Saved>(`requests/${encodeURIComponent(id)}`));
    setView("saved");
  }
  async function cancel() {
    await bridge.json("cancel", "POST", {});
    setInitialFiles([]);
    setView(draft?.mode === "prepare" ? "cancelled" : "home");
  }
  async function approved(id: string, text: string, archive?: Blob) {
    setInitialFiles([]);
    let copied = false;
    if (archive) {
      if (!draft?.outputName && !draft?.outputDirectory) downloadBlob(archive, "reviewed-files.zip");
    } else if (draft?.mode === "dashboard") {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch {
        /* manual copy available */
      }
    }
    setShowCopy(false);
    setFinished({ id, text, copied, archive: draft?.outputDirectory ? undefined : archive });
    setView("finished");
  }
  function startFiles(files: File[]) {
    if (!files.length) return;
    if (opening.current) pendingFiles.current.push(...files);
    else void run(() => prepare(undefined, files));
  }
  function home() {
    // A reply handed over by redact open ID REPLY is shown once. Reopening the review starts with an empty field.
    setDraft((current) => current && { ...current, reply: undefined });
    setError("");
    setSaved(undefined);
    setFinished({ id: "", text: "", copied: false });
    setView("home");
  }

  const Content = view === "prepare" ? "div" : "main";
  return (
    <div className="flex h-dvh flex-col bg-bg text-text">
      {paired && draft && <LocalModelSettings bridge={bridge} />}
      {view !== "prepare" && <DropOverlay disabled={view !== "home" || paste} onFiles={startFiles} />}
      {paste && <PasteSource onClose={() => setPaste(false)} onAdd={(file) => startFiles([file])} />}
      {view !== "prepare" && (
        <TopBar compact={compact} workspace={<span className="truncate text-sm font-medium">Local review</span>}>
          {view === "home" && (
            <Button size="sm" variant="secondary" onClick={() => useUi.getState().openSettings("performance")}>
              <Settings /> Model settings
            </Button>
          )}
          {canOpenSavedReview && ["recent", "identities", "saved", "finished"].includes(view) && (
            <Button className="ml-auto" variant="ghost" disabled={preparing} onClick={home}>
              <ArrowLeft />
              Back to start
            </Button>
          )}
        </TopBar>
      )}
      <Content className={view === "prepare" ? "min-h-0 flex-1" : "min-h-0 flex-1 overflow-auto p-5 sm:p-9"}>
        {preparing && (
          <p role="status" className="mx-auto mb-4 max-w-3xl text-sm text-muted">
            Preparing the local detector. The first review downloads 343 MB. Progress appears in the terminal.
          </p>
        )}
        {error && (
          <p role="alert" className="mx-auto mb-4 max-w-3xl rounded-md border border-danger/40 p-3 text-sm text-danger">
            {error}
          </p>
        )}
        {view === "loading" && !error && (
          <p className="text-center text-sm text-muted">Connecting to the local launcher…</p>
        )}
        {view === "home" && (
          <section className="mx-auto flex min-h-[65vh] max-w-2xl flex-col justify-center">
            <DocumentStart onAddFiles={() => chooseFiles(startFiles)} onPasteText={() => setPaste(true)} />
            <div className="flex justify-center border-t border-border pt-4">
              <Button variant="secondary" disabled={busy} onClick={() => void run(listRecent)}>
                <History /> Restore a reply
              </Button>
            </div>
          </section>
        )}
        {view === "prepare" && draft && (
          <PrepareRequest
            key={draft.requestId}
            bridge={bridge}
            initialFiles={initialFiles}
            draft={draft}
            onApprove={(id, text, archive) => void approved(id, text, archive)}
            onCancel={() => void run(cancel)}
          />
        )}
        {view === "recent" && (
          <section className="mx-auto grid max-w-3xl gap-4">
            <h1 className="text-2xl font-semibold tracking-tight">Saved reviews</h1>
            <p className="text-sm text-muted">Choose the review you shared to restore its reply.</p>
            {recent.length ? (
              <ul className="divide-y divide-border rounded-lg border border-border bg-panel">
                {recent.map((r) => (
                  <li key={r.requestId}>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void run(() => openSaved(r.requestId))}
                      className="focus-ring flex w-full items-center gap-3 p-3 text-left hover:bg-subtle"
                    >
                      <FileText className="size-4 text-muted" />
                      <span className="grid gap-1">
                        <strong className="text-sm">
                          {new Date(r.createdAt).toLocaleString()} · {plural(r.sourceCount, "source")}
                        </strong>
                        <small className="text-muted">
                          {r.requestId}
                          {r.collectionName ? ` · ${r.collectionName}` : ""}
                        </small>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">Each review you approve will appear here.</p>
            )}
            <details className="border-t border-border pt-3 text-sm">
              <summary className="cursor-pointer text-muted">Reusable placeholders</summary>
              <Button className="mt-2" variant="ghost" onClick={() => setView("identities")}>
                <FolderOpen /> Manage saved names
              </Button>
            </details>
          </section>
        )}
        {view === "saved" && saved && (
          <SavedRequest
            key={saved.requestId}
            bridge={bridge}
            request={saved}
            initialReply={saved.requestId === draft?.savedRequestId ? draft.reply : undefined}
            onAgain={() => prepare(saved.requestId)}
            onForgotten={() => void run(listRecent)}
          />
        )}
        {view === "identities" && <RememberedIdentities bridge={bridge} />}
        {view === "cancelled" && (
          <section className="mx-auto max-w-3xl">
            <h1 className="text-2xl font-semibold">Review closed</h1>
            <p className="mt-2 text-sm">You can close this tab.</p>
          </section>
        )}
        {view === "finished" && (
          <section className="mx-auto grid max-w-3xl gap-4">
            <h1 className="text-2xl font-semibold tracking-tight">Review saved</h1>
            <p className="text-sm">
              {draft?.outputDirectory ? (
                <>
                  Your reviewed files were saved in <code className="break-all">{draft.outputDirectory}</code>.
                </>
              ) : finished.archive ? (
                draft?.outputName ? (
                  `The ZIP was returned to the launcher to save as ${draft.outputName}.`
                ) : (
                  "Your reviewed ZIP is ready to share."
                )
              ) : draft?.mode !== "dashboard" ? (
                "The approved text was returned to the launcher."
              ) : finished.copied ? (
                "The approved text was copied."
              ) : (
                "Copy the approved text to share."
              )}{" "}
              Your restore reference is <code>{finished.id}</code>.
            </p>
            <div className="flex flex-wrap gap-2">
              {finished.archive && (
                <Button onClick={() => downloadBlob(finished.archive!, "reviewed-files.zip")}>
                  <Download /> Download ZIP
                </Button>
              )}
              {!finished.archive && draft?.mode === "dashboard" && (
                <Button
                  onClick={() =>
                    void run(async () => {
                      try {
                        await navigator.clipboard.writeText(finished.text);
                        setFinished({ ...finished, copied: true });
                        setShowCopy(false);
                      } catch {
                        setShowCopy(true);
                        requestAnimationFrame(() => {
                          outgoing.current?.focus();
                          outgoing.current?.select();
                        });
                        setError("Use your device’s Copy command to copy the selected text.");
                      }
                    })
                  }
                >
                  Copy for AI
                </Button>
              )}
              {canOpenSavedReview && (
                <Button variant="primary" disabled={busy} onClick={() => void run(() => openSaved(finished.id))}>
                  Paste AI reply
                </Button>
              )}
            </div>
            {showCopy && (
              <label className="grid gap-2 text-sm" htmlFor="approved-text">
                Approved text
                <Textarea
                  ref={outgoing}
                  id="approved-text"
                  className="min-h-28 font-mono"
                  spellCheck={false}
                  readOnly
                  value={finished.text}
                />
              </label>
            )}
            {draft?.mode === "prepare" && !draft.keepOpen && (
              <p className="text-sm text-muted">
                Run the command printed in your terminal to reopen this review and paste a reply.
              </p>
            )}
          </section>
        )}
        {draft && view !== "prepare" && (
          <details className="mx-auto mt-8 max-w-3xl border-t border-border pt-3 text-xs text-muted">
            <summary className="cursor-pointer">Where my data is stored</summary>
            <p className="mt-2">
              Approved text, restore mappings and remembered identities are saved on this computer in{" "}
              <code className="wrap-anywhere">{draft.dataDirectory}</code>.
            </p>
          </details>
        )}
      </Content>
    </div>
  );
}
