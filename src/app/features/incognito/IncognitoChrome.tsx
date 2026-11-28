// Incognito top-bar parts: the "Incognito" pill, "End session", the leak alert strip, and the entry button
// shown in the normal app.
import { LogOut, TriangleAlert, VenetianMask, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { plural } from "@/app/lib/format";
import { INCOGNITO_TOOLTIP, openIncognito } from "@/app/lib/incognito";
import { useUi } from "@/app/state/ui";
import { Button, ConfirmDialog, cn, IconButton, Tooltip } from "@/app/ui";
import { useDocuments } from "@/services";
import { endIncognitoSession, useLeaveGuard } from "./session";
import { useLeakAlert, useSessionDownloads } from "./store";

export function IncognitoPill() {
  return (
    <Tooltip
      content={
        <span className="flex max-w-72 flex-col gap-0.5">
          <span className="font-medium">Incognito session</span>
          <span className="text-muted">
            Nothing from this session is stored in the browser. Closing or reloading the tab discards it.
          </span>
        </span>
      }
    >
      <span
        tabIndex={0}
        data-testid="incognito-pill"
        className="focus-ring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-white/20 bg-white/10 pl-2 pr-2.5 text-xs font-medium text-text"
      >
        <VenetianMask className="size-4 max-[360px]:hidden" />
        <span>Incognito</span>
      </span>
    </Tooltip>
  );
}

export function EndSessionButton() {
  return (
    <EndSessionControl>
      {(end) => (
        <Tooltip content="Discard everything and leave this tab">
          <Button variant="outline" size="sm" className="h-7" aria-label="End session" onClick={end}>
            <LogOut /> <span className="max-md:hidden">End session</span>
          </Button>
        </Tooltip>
      )}
    </EndSessionControl>
  );
}

/** Keeps the confirmation and leave guard mounted independently of the desktop button or mobile menu. */
export function EndSessionControl({ children }: { children: (end: () => void) => ReactNode }) {
  const projectId = useUi((s) => s.projectId);
  const docs = useDocuments(projectId);
  const [confirm, setConfirm] = useState(false);
  const downloads = useSessionDownloads((s) => s.count);
  const n = docs?.length ?? 0;
  useLeaveGuard(n > 0);
  return (
    <>
      {children(() => (n > 0 ? setConfirm(true) : endIncognitoSession()))}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="End the incognito session?"
        description={`Discard ${plural(n, "document")} and all results? Nothing was saved.`}
        confirmLabel="Discard and end"
        destructive
        // The session can't be recovered: Enter on the dialog cancels, ending takes a deliberate click / Tab.
        initialFocus="cancel"
        onConfirm={() => {
          setConfirm(false);
          endIncognitoSession();
        }}
      >
        {downloads === 0 && (
          <p
            className="flex items-start gap-2 rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-[13px] leading-snug"
            data-testid="end-not-downloaded"
          >
            <TriangleAlert className="mt-px size-4 shrink-0 text-warn" />
            You haven't downloaded anything from this session yet.
          </p>
        )}
      </ConfirmDialog>
    </>
  );
}

/**
 * Strip under the top bar after a quick download that needs attention: red when the leak self-check found originals,
 * amber when something was knowingly kept (scanned pages, suggested sensitive phrases).
 */
export function LeakAlert() {
  const alert = useLeakAlert((s) => s.alert);
  const dismiss = useLeakAlert((s) => s.dismiss);
  if (!alert) return null;
  const danger = alert.tone === "danger";
  return (
    <div
      role="alert"
      data-tone={alert.tone}
      className={cn(
        "flex shrink-0 items-center gap-3 border-b px-4 py-2",
        danger ? "border-danger/40 bg-danger/10 text-danger" : "border-warn/40 bg-warn/10 text-text",
      )}
    >
      <TriangleAlert className={cn("size-4 shrink-0", !danger && "text-warn")} />
      <p className="min-w-0 flex-1 text-[13px] leading-snug">
        <span className="font-semibold">{alert.title}</span> {alert.body}
      </p>
      {danger ? (
        <Button size="sm" variant="secondary" onClick={() => useUi.getState().openDialog("export")}>
          Export options…
        </Button>
      ) : (
        <Button size="sm" variant="secondary" onClick={() => useUi.getState().setPanel("review")}>
          Review
        </Button>
      )}
      <IconButton size="icon-sm" label="Dismiss" icon={<X />} onClick={dismiss} />
    </div>
  );
}

/** Normal app: opens a one-off incognito session in a new tab. */
export function IncognitoButton() {
  return (
    <Tooltip content={INCOGNITO_TOOLTIP}>
      <Button variant="ghost" size="sm" className="h-7 px-2" onClick={openIncognito} aria-label="Incognito">
        <VenetianMask /> <span className="max-xl:hidden">Incognito</span>
      </Button>
    </Tooltip>
  );
}
