import type { ReactNode } from "react";
import { CommandPalette, ShortcutsDialog, useGlobalShortcuts } from "@/app/features/command";
import { ExportDialog, RestoreReplyDialog } from "@/app/features/export";
import { LeakAlert } from "@/app/features/incognito";
import { IncognitoOnboarding, Onboarding } from "@/app/features/onboarding";
import { useProjectBootstrap } from "@/app/features/projects";
import { SettingsDialog } from "@/app/features/settings";
import { DropOverlay, useIngestWarnings } from "@/app/features/upload";
import { isIncognito } from "@/app/lib/incognito";
import { useApplyTheme } from "@/app/lib/theme";
import { AppShell } from "@/app/shell/AppShell";
import { LocalNote } from "@/app/shell/LocalNote";
import { BrowserTopBar } from "@/app/shell/TopBar";
import { useUi } from "@/app/state/ui";
import { Toaster, TooltipProvider } from "@/app/ui";

import { useDocuments } from "@/services";

export function App({ children }: { children: ReactNode }) {
  useApplyTheme();
  return (
    <TooltipProvider>
      {children}
      <Toaster />
    </TooltipProvider>
  );
}

export function BrowserWorkspace() {
  useProjectBootstrap();
  useGlobalShortcuts();
  const projectId = useUi((s) => s.projectId);
  useIngestWarnings(projectId);
  const docs = useDocuments(projectId);
  const empty = docs?.length === 0;
  const incognito = isIncognito();
  const restoringReply = useUi((s) => s.dialogs.restoreReply);
  return (
    <>
      <AppShell
        docs={docs}
        toolbar={<BrowserTopBar showPanelToggles={!empty} canExport={!!docs?.length} />}
        emptyState={incognito ? <IncognitoOnboarding /> : <Onboarding />}
        footer={<LocalNote size={empty ? "lg" : "sm"} />}
      >
        {incognito && <LeakAlert />}
      </AppShell>
      <SettingsDialog />
      <ExportDialog />
      <RestoreReplyDialog />
      <CommandPalette />
      <ShortcutsDialog />
      <DropOverlay disabled={restoringReply} />
    </>
  );
}
