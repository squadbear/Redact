import { Folder, KeyRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useUi } from "@/app/state/ui";
import { Checkbox, Dialog, DialogContent, Field, Input, Segmented } from "@/app/ui";
import { actionFor } from "@/core/pseudo/policy";
import { KeyPassphraseRequiredError, services, useProject } from "@/services";

import { ReplyRestorer } from "./ReplyRestorer";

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
  const [indexedExport, setIndexedExport] = useState(false);
  // Any change to the restore data invalidates a result restored with the previous choice.
  const [choice, setChoice] = useState(0);
  const [busy, setBusy] = useState(false);
  const passphraseInput = useRef<HTMLInputElement>(null);
  const showPassphrase = needsPassphrase || keyFile?.name.toLowerCase().endsWith(".encrypted.json");
  const hasDifferentExportMode = project?.settings.detection.enabledLabels.some((label) => {
    const action = actionFor(label, project.settings.output);
    return action === "label" || action === "redact";
  });

  useEffect(() => {
    if (needsPassphrase) passphraseInput.current?.focus();
  }, [needsPassphrase]);

  function clearResult() {
    setChoice((n) => n + 1);
  }

  function chooseFile(file?: File) {
    setKeyFile(file);
    setPassphrase("");
    setNeedsPassphrase(false);
    clearResult();
  }

  async function restore(reply: string) {
    setBusy(true);
    try {
      if (source === "file" && keyFile) return await services.restoreReplyWithKey(keyFile, reply, passphrase);
      if (source === "collection" && projectId)
        return await services.restoreAgentReply(
          projectId,
          reply,
          hasDifferentExportMode && indexedExport ? "indexed" : undefined,
        );
      throw new Error("Choose the collection or key file to restore from.");
    } catch (e) {
      if (e instanceof KeyPassphraseRequiredError) setNeedsPassphrase(true);
      throw e;
    } finally {
      setBusy(false);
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
              <strong className="wrap-anywhere">{project?.name ?? "this collection"}</strong>. Placeholders are numbered
              per collection, so restore only replies about files exported from it.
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
          {source === "collection" && hasDifferentExportMode && (
            <label className="flex items-center gap-2 text-sm" htmlFor="restore-indexed-export">
              <Checkbox
                id="restore-indexed-export"
                checked={indexedExport}
                disabled={busy}
                onCheckedChange={(checked) => {
                  setIndexedExport(checked === true);
                  clearResult();
                }}
              />
              I selected Indexed when exporting these files
            </label>
          )}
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
          <ReplyRestorer
            label="Agent reply"
            inputId="restore-agent-input"
            hint="Paste plain text or Markdown. The reply stays in this tab and clears when you close the dialog."
            ready={source === "collection" ? !!project : !!keyFile && (!needsPassphrase || !!passphrase)}
            resetKey={choice}
            restore={restore}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
