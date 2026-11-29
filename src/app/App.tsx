import { CommandPalette, ShortcutsDialog, useGlobalShortcuts } from "@/app/features/command";
import { ExportDialog, RestoreReplyDialog } from "@/app/features/export";
import { useProjectBootstrap } from "@/app/features/projects";
import { SettingsDialog } from "@/app/features/settings";
import { DropOverlay, useIngestWarnings } from "@/app/features/upload";
import { useApplyTheme } from "@/app/lib/theme";
import { AppShell } from "@/app/shell/AppShell";
import { useUi } from "@/app/state/ui";
import { Toaster, TooltipProvider } from "@/app/ui";

export function App() {
  useApplyTheme();
  useProjectBootstrap();
  useGlobalShortcuts();
  useIngestWarnings(useUi((s) => s.projectId));
  const restoringReply = useUi((s) => s.dialogs.restoreReply);
  return (
    <TooltipProvider>
      <AppShell />
      <SettingsDialog />
      <ExportDialog />
      <RestoreReplyDialog />
      <CommandPalette />
      <ShortcutsDialog />
      <DropOverlay disabled={restoringReply} />
      <Toaster />
    </TooltipProvider>
  );
}
