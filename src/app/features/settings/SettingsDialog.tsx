import { Cpu, HardDrive, Info, ScanSearch, SlidersHorizontal } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { isIncognito } from "@/app/lib/incognito";
import { type SettingsTab, useUi } from "@/app/state/ui";
import { Dialog, DialogContent, EmptyState, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger } from "@/app/ui";
import { AboutSection } from "./AboutSection";
import { DetectionSection } from "./DetectionSection";
import { OutputSection } from "./OutputSection";
import { PerformanceSection } from "./PerformanceSection";
import { type ProjectSettingsHandle, useProjectSettings } from "./parts";
import { StorageSection } from "./StorageSection";

const TABS: Array<{ id: SettingsTab; label: string; icon: ReactNode; scope: "collection" | "app" }> = [
  { id: "detection", label: "Detection", icon: <ScanSearch />, scope: "collection" },
  { id: "output", label: "Output", icon: <SlidersHorizontal />, scope: "collection" },
  { id: "performance", label: "Performance", icon: <Cpu />, scope: "app" },
  { id: "storage", label: "Storage", icon: <HardDrive />, scope: "app" },
  { id: "about", label: "About", icon: <Info />, scope: "app" },
];

export function SettingsDialog() {
  const open = useUi((s) => s.dialogs.settings);
  const tab = useUi((s) => s.settingsTab);
  const openDialog = useUi((s) => s.openDialog);
  const handle = useProjectSettings();
  const incognito = isIncognito();
  /** The element focused when Settings opened (top-bar button, or whatever had focus before the shortcut). */
  const opener = useRef<HTMLElement | null>(null);
  const description = incognito ? (
    "These settings apply to this tab only. Nothing is saved."
  ) : handle.project ? (
    <>
      Changes to <span className="font-medium text-text">{handle.project.name}</span> save automatically.
    </>
  ) : (
    "Changes save automatically."
  );
  return (
    <Dialog open={open} onOpenChange={(o) => openDialog("settings", o)}>
      <DialogContent
        size="xl"
        flush
        title="Settings"
        description={description}
        className="h-[min(88vh,820px)]"
        onOpenAutoFocus={() => {
          // Focus has not moved into the dialog yet.
          const a = document.activeElement;
          opener.current = a instanceof HTMLElement && a !== document.body ? a : null;
        }}
        onCloseAutoFocus={(e) => {
          // Radix would focus a Dialog trigger, and Settings has none (button, shortcut, palette, storage indicator):
          // back to the element that opened it, else the top-bar Settings button. Never the page body, e.g. after
          // the open collection was deleted from here (Settings closes then).
          e.preventDefault();
          const o = opener.current;
          opener.current = null;
          const usable = (el: HTMLElement | null | undefined): el is HTMLElement =>
            !!el?.isConnected && !el.closest("[inert]") && !(el as HTMLButtonElement).disabled;
          const fallback = document.querySelector<HTMLElement>(
            'header button[aria-label="More actions"], header button[aria-label="Settings"]',
          );
          (usable(o) ? o : fallback)?.focus();
        }}
      >
        <Tabs
          value={tab}
          onValueChange={(v) => useUi.setState({ settingsTab: v as SettingsTab })}
          orientation="vertical"
          className="flex h-full min-h-0 border-t border-border"
        >
          <TabsList variant="vertical" className="w-48 shrink-0 border-r border-border bg-panel/60 p-2 max-sm:w-14">
            <p
              aria-hidden
              className="px-2.5 pb-1 pt-1 text-[11px] font-medium uppercase tracking-wide text-muted max-sm:hidden"
            >
              {incognito ? "This session" : "Collection"}
            </p>
            {TABS.filter((t) => t.scope === "collection").map((t) => (
              <TabsTrigger key={t.id} value={t.id} aria-label={t.label}>
                {t.icon}
                <span className="max-sm:hidden">{t.label}</span>
              </TabsTrigger>
            ))}
            <p
              aria-hidden
              className="px-2.5 pb-1 pt-4 text-[11px] font-medium uppercase tracking-wide text-muted max-sm:hidden"
            >
              This browser
            </p>
            {TABS.filter((t) => t.scope === "app").map((t) => (
              <TabsTrigger key={t.id} value={t.id} aria-label={t.label}>
                {t.icon}
                <span className="max-sm:hidden">{t.label}</span>
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="min-w-0 flex-1 overflow-y-auto">
            <div className="mx-auto max-w-3xl px-6 py-5">
              <TabsContent value="detection">
                <CollectionGate handle={handle}>
                  <DetectionSection {...handle} />
                </CollectionGate>
              </TabsContent>
              <TabsContent value="output">
                <CollectionGate handle={handle}>
                  <OutputSection {...handle} />
                </CollectionGate>
              </TabsContent>
              <TabsContent value="performance">
                <PerformanceSection />
              </TabsContent>
              <TabsContent value="storage">
                <StorageSection {...handle} />
              </TabsContent>
              <TabsContent value="about">
                <AboutSection />
              </TabsContent>
            </div>
          </div>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function CollectionGate({ handle, children }: { handle: ProjectSettingsHandle; children: ReactNode }) {
  const projectId = useUi((s) => s.projectId);
  if (handle.settings) return <>{children}</>;
  if (projectId && handle.project === undefined) {
    return (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-40" />
        <Skeleton className="h-40" />
      </div>
    );
  }
  return (
    <EmptyState
      icon={<SlidersHorizontal />}
      title="No collection selected"
      description="Create or pick a collection to change its detection and output settings."
    />
  );
}
