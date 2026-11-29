import { Copy, Folder, KeyRound, Replace } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { errorMessage, plural } from "@/app/lib/format";
import { useUi } from "@/app/state/ui";
import { Button, Dialog, DialogContent, Field, Input, Segmented, Select, Textarea } from "@/app/ui";
import {
  KeyPassphraseRequiredError,
  type RestoreReplyMode,
  type RestoreReplyResult,
  services,
  useProject,
} from "@/services";

type ReplyFormat = "default" | RestoreReplyMode;
type RestoreSource = "collection" | "file";

export function RestoreReplyDialog() {
  const open = useUi((s) => s.dialogs.restoreReply);
  const projectId = useUi((s) => s.projectId);
  return open ? <RestoreForm key={projectId} projectId={projectId} /> : null;
}

// Files, passphrases, and drafts live only in this dialog.
function RestoreForm({ projectId }: { projectId?: string }) {
  const project = useProject(projectId);
  const [source, setSource] = useState<RestoreSource>(projectId ? "collection" : "file");
  const [keyFile, setKeyFile] = useState<File>();
  const [passphrase, setPassphrase] = useState("");
  const [needsPassphrase, setNeedsPassphrase] = useState(false);
  const [reply, setReply] = useState("");
  const [format, setFormat] = useState<ReplyFormat>("default");
  const [result, setResult] = useState<RestoreReplyResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const passphraseInput = useRef<HTMLInputElement>(null);
  const output = useRef<HTMLTextAreaElement>(null);
  const showPassphrase = needsPassphrase || keyFile?.name.toLowerCase().endsWith(".encrypted.json");

  useEffect(() => {
    if (needsPassphrase) passphraseInput.current?.focus();
  }, [needsPassphrase]);

  function clearResult() {
    setResult(undefined);
    setError("");
    setCopyStatus("");
  }

  function chooseFile(file?: File) {
    setKeyFile(file);
    setPassphrase("");
    setNeedsPassphrase(false);
    clearResult();
  }

  async function restore() {
    clearResult();
    setBusy(true);
    try {
      if (source === "file" && keyFile) {
        setResult(await services.restoreReplyWithKey(keyFile, reply, passphrase));
      } else if (source === "collection" && projectId) {
        setResult(await services.restoreAgentReply(projectId, reply, format === "default" ? undefined : format));
      }
    } catch (e) {
      if (e instanceof KeyPassphraseRequiredError) setNeedsPassphrase(true);
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!result) return;
    const field = output.current;
    try {
      await navigator.clipboard.writeText(result.text);
      if (output.current === field) setCopyStatus("Restored reply copied.");
    } catch {
      if (!field || output.current !== field) return;
      field.focus();
      field.select();
      setCopyStatus("Text selected. Use your device’s Copy command.");
    }
  }

  return (
    <Dialog open onOpenChange={(open) => useUi.getState().openDialog("restoreReply", open)}>
      <DialogContent
        size="lg"
        title="Restore agent reply"
        description={
          source === "file" ? (
            "Use the CSV or JSON key from the same export as the files you shared. Your key stays on this device."
          ) : (
            <>
              Return original names and details using{" "}
              <strong className="wrap-anywhere">{project?.name ?? "this collection"}</strong>.
            </>
          )
        }
        onCloseAutoFocus={(event) => {
          const action = document.getElementById("restore-reply-action");
          if (action) {
            event.preventDefault();
            action.focus();
          }
        }}
      >
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="text-xs font-medium text-text">Restore from</span>
            <Segmented<RestoreSource>
              aria-label="Restore from"
              value={source}
              onChange={(value) => {
                setSource(value);
                chooseFile(undefined);
              }}
              options={[
                { value: "collection", label: "Current collection", icon: <Folder />, disabled: busy || !projectId },
                { value: "file", label: "Key file", icon: <KeyRound />, disabled: busy },
              ]}
            />
          </div>
          {source === "file" && (
            <>
              <Field label="Exported key file" htmlFor="restore-agent-key">
                <input
                  id="restore-agent-key"
                  type="file"
                  accept=".csv,.json,text/csv,application/json"
                  className="focus-ring w-full min-w-0 truncate rounded-md border border-border bg-panel p-1 text-[13px] text-muted file:mr-2 file:cursor-pointer file:rounded file:border-0 file:bg-subtle file:px-2 file:py-1 file:font-medium file:text-text"
                  disabled={busy}
                  onChange={(event) => chooseFile(event.target.files?.[0])}
                />
              </Field>
              {showPassphrase && (
                <Field label="Key passphrase" htmlFor="restore-agent-passphrase">
                  <Input
                    ref={passphraseInput}
                    id="restore-agent-passphrase"
                    type="password"
                    autoComplete="off"
                    value={passphrase}
                    disabled={busy}
                    onChange={(event) => {
                      setPassphrase(event.target.value);
                      clearResult();
                    }}
                  />
                </Field>
              )}
            </>
          )}
          <Field
            label="Agent reply"
            htmlFor="restore-agent-input"
            hint="Paste plain text or Markdown. The reply stays in this tab and clears when you close the dialog."
          >
            <Textarea
              id="restore-agent-input"
              className="h-32 font-mono text-[13px]"
              value={reply}
              readOnly={busy}
              spellCheck={false}
              autoCorrect="off"
              autoComplete="off"
              autoCapitalize="off"
              placeholder="Paste the response from your agent…"
              onChange={(event) => {
                setReply(event.target.value);
                clearResult();
              }}
            />
          </Field>
          {source === "collection" && (
            <Field
              label="Replacement used for export"
              htmlFor="restore-agent-format"
              hint="Choose the same option you used in Export. Black boxes and shared labels cannot be mapped back to individuals."
            >
              <Select<ReplyFormat>
                id="restore-agent-format"
                value={format}
                disabled={busy}
                onValueChange={(value) => {
                  setFormat(value);
                  clearResult();
                }}
                options={[
                  { value: "default", label: "Collection settings" },
                  { value: "indexed", label: "Indexed placeholders" },
                  { value: "pseudonym", label: "Pseudonyms" },
                ]}
              />
            </Field>
          )}
          <Button
            variant="primary"
            className="self-start"
            disabled={
              !reply.trim() || (source === "collection" ? !project : !keyFile || (needsPassphrase && !passphrase))
            }
            loading={busy}
            onClick={() => void restore()}
          >
            <Replace /> Restore original details
          </Button>
          {error && (
            <p role="alert" className="text-[13px] text-danger">
              {error}
            </p>
          )}
          {result && (
            <section className="flex flex-col gap-2.5 border-t border-border pt-4">
              <Field label="Restored reply" htmlFor="restore-agent-output">
                <Textarea
                  ref={output}
                  id="restore-agent-output"
                  className="h-32 font-mono text-[13px]"
                  readOnly
                  value={result.text}
                  spellCheck={false}
                />
              </Field>
              <p role="status" className="text-[13px] leading-relaxed text-text">
                {result.restored
                  ? `Restored ${plural(result.restored, "match", "matches")}.`
                  : "No unique matches to restore."}
                {result.ambiguous > 0 &&
                  ` Left ${plural(result.ambiguous, "ambiguous match", "ambiguous matches")} as written.`}
                {result.unmapped > 0 && ` No match for ${plural(result.unmapped, "placeholder occurrence")}.`}
              </p>
              <p className="text-xs leading-relaxed text-muted">
                Check names and spellings against the original before using the reply.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={() => void copy()}>
                  <Copy /> Copy restored reply
                </Button>
                <span role="status" className="text-xs text-muted">
                  {copyStatus}
                </span>
              </div>
            </section>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
