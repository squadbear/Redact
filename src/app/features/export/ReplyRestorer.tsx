import { Replace } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { errorMessage } from "@/app/lib/format";
import { Button, Field, Textarea } from "@/app/ui";
import type { RestoreReplyResult } from "@/core/pseudo/restore";
import { RestoredReply } from "./RestoredReply";

export type RestoredResult = RestoreReplyResult & { unknownTokens?: string[] };

interface Props {
  /** Turns the pasted reply into its restored form. Throwing shows the message under the button. */
  restore(reply: string): Promise<RestoredResult>;
  label: string;
  inputId: string;
  hint?: ReactNode;
  /** Extra conditions the caller needs (a chosen key file, a passphrase) before restoring. */
  ready?: boolean;
  /** Changing this clears the previous result, for example when the caller picks other restore data. */
  resetKey?: unknown;
  /** A reply handed over by the local launcher (redact open ID REPLY). It is restored once on arrival. */
  initialReply?: string;
}

/** The paste, restore and read steps shared by the hosted restore dialog and the local saved review. */
export function ReplyRestorer({ restore, label, inputId, hint, ready = true, resetKey, initialReply }: Props) {
  const [reply, setReply] = useState(initialReply ?? "");
  const [result, setResult] = useState<RestoredResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const working = useRef(false);
  const restoreRef = useRef(restore);
  restoreRef.current = restore;

  async function run(text: string) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setResult(undefined);
    setError("");
    try {
      setResult(await restoreRef.current(text));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: resetKey is the trigger, not a value read here.
  useEffect(() => {
    setResult(undefined);
    setError("");
  }, [resetKey]);

  // Restore a launcher-supplied reply once, so `redact open ID REPLY` lands directly on the restored answer.
  const handedOver = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once for the initial reply only.
  useEffect(() => {
    if (handedOver.current || !initialReply?.trim()) return;
    handedOver.current = true;
    void run(initialReply);
  }, []);

  return (
    <div className="grid min-w-0 gap-4">
      <Field label={label} htmlFor={inputId} hint={hint}>
        <Textarea
          id={inputId}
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
            setResult(undefined);
            setError("");
          }}
        />
      </Field>
      <Button
        variant="primary"
        className="self-start"
        disabled={!reply.trim() || !ready}
        loading={busy}
        onClick={() => void run(reply)}
      >
        <Replace /> Restore original details
      </Button>
      {error && (
        <p role="alert" className="text-[13px] text-danger">
          {error}
        </p>
      )}
      {result && <RestoredReply result={result} />}
    </div>
  );
}
