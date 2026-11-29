import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Command } from "cmdk";
import {
  Check,
  Cpu,
  Download,
  FilePlus2,
  FileText,
  FolderPlus,
  HardDrive,
  Keyboard,
  MoonStar,
  PanelLeft,
  PanelRight,
  Power,
  Replace,
  Search,
  Settings,
  SlidersHorizontal,
  Tags,
  VenetianMask,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { ProjectNameDialog } from "@/app/features/projects";
import { openFilePicker } from "@/app/features/upload";
import { cn } from "@/app/lib/cn";
import { plural } from "@/app/lib/format";
import { isIncognito, openIncognito } from "@/app/lib/incognito";
import { FormatIcon } from "@/app/shell/documents/DocumentRow";
import { STATUS_TEXT } from "@/app/shell/documents/doc-status";
import { loadModelFromPrefs, unloadModel } from "@/app/shell/ModelStatus";
import { toggleLeftPanel, toggleRightPanel } from "@/app/shell/panels";
import { toggleTheme } from "@/app/shell/ThemeToggle";
import { type SettingsTab, useUi } from "@/app/state/ui";
import { DialogOverlay, Kbd } from "@/app/ui";
import { useDocuments, useModelState, useProjects } from "@/services";
import { openSearchPanel } from "./shortcuts";

const groupHeading =
  "[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:text-[11px] " +
  "[&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wide [&_[cmdk-group-heading]]:text-muted";

function Item({
  icon,
  children,
  shortcut,
  onSelect,
  value,
  keywords,
  hint,
}: {
  icon?: ReactNode;
  children: ReactNode;
  shortcut?: string[];
  onSelect(): void;
  value: string;
  keywords?: string[];
  hint?: ReactNode;
}) {
  return (
    <Command.Item
      value={value}
      keywords={keywords}
      onSelect={onSelect}
      className="flex h-9 cursor-default select-none items-center gap-2.5 rounded-md px-2 text-[13px] outline-none data-[selected=true]:bg-subtle [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted"
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint && <span className="shrink-0 text-xs text-muted">{hint}</span>}
      {shortcut && <Kbd keys={shortcut} />}
    </Command.Item>
  );
}

/** Cmd/Ctrl+K: jump to documents and collections, run app actions. */
export function CommandPalette() {
  const open = useUi((s) => s.dialogs.command);
  const openDialog = useUi((s) => s.openDialog);
  const projectId = useUi((s) => s.projectId);
  const docs = useDocuments(projectId);
  const projects = useProjects();
  const model = useModelState();
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);

  const close = () => openDialog("command", false);
  const run = (fn: () => void) => () => {
    close();
    setSearch("");
    fn();
  };
  const settings = (tab: SettingsTab) => run(() => useUi.getState().openSettings(tab));
  const incognito = isIncognito();

  return (
    <>
      <DialogPrimitive.Root
        open={open}
        onOpenChange={(o) => {
          openDialog("command", o);
          if (!o) setSearch("");
        }}
      >
        <DialogPrimitive.Portal>
          <DialogOverlay className="bg-black/20 dark:bg-black/50" />
          <DialogPrimitive.Content
            aria-describedby={undefined}
            className={cn(
              "fixed left-1/2 top-[14vh] z-50 w-[calc(100vw-24px)] max-w-[600px] -translate-x-1/2 overflow-hidden",
              "rounded-xl border border-border bg-elevated text-text shadow-popover outline-none",
              "data-[state=open]:animate-pop-in data-[state=closed]:animate-fade-out",
            )}
          >
            <DialogPrimitive.Title className="sr-only">Command palette</DialogPrimitive.Title>
            <Command label="Command palette" loop>
              <div className="flex items-center gap-2 border-b border-border px-3.5">
                <Search className="size-4 shrink-0 text-muted" />
                <Command.Input
                  value={search}
                  onValueChange={setSearch}
                  placeholder="Type a command or search documents…"
                  className="h-12 flex-1 bg-transparent text-[14px] text-text outline-none placeholder:text-muted"
                />
                <Kbd>Esc</Kbd>
              </div>
              <Command.List
                className={cn("max-h-[min(420px,60vh)] overflow-y-auto overscroll-contain p-1.5", groupHeading)}
              >
                <Command.Empty className="px-3 py-8 text-center text-[13px] text-muted">No results.</Command.Empty>

                <Command.Group heading="Actions">
                  <Item
                    value="add documents upload"
                    icon={<FilePlus2 />}
                    shortcut={["Mod", "O"]}
                    onSelect={run(openFilePicker)}
                  >
                    Add documents…
                  </Item>
                  <Item
                    value="search in documents find"
                    icon={<Search />}
                    shortcut={["Mod", "F"]}
                    onSelect={run(openSearchPanel)}
                  >
                    Search in documents
                  </Item>
                  <Item
                    value="export download zip"
                    icon={<Download />}
                    shortcut={["Mod", "E"]}
                    onSelect={run(() => openDialog("export"))}
                  >
                    Export…
                  </Item>
                  <Item
                    value="restore agent reply"
                    keywords={["pseudonym", "placeholder", "markdown", "original names", "CSV", "JSON", "key file"]}
                    icon={<Replace />}
                    onSelect={run(() => openDialog("restoreReply"))}
                  >
                    Restore agent reply
                  </Item>
                  {!incognito && (
                    <Item
                      value="quick redact incognito one-off private tab"
                      keywords={["anonymous", "temporary"]}
                      icon={<VenetianMask />}
                      onSelect={run(openIncognito)}
                      hint="New tab"
                    >
                      Quick redact (incognito)
                    </Item>
                  )}
                  <Item
                    value="settings preferences"
                    icon={<Settings />}
                    shortcut={["Mod", ","]}
                    onSelect={settings("detection")}
                  >
                    Settings
                  </Item>
                  <Item value="toggle theme dark light mode" icon={<MoonStar />} onSelect={run(toggleTheme)}>
                    Toggle dark mode
                  </Item>
                  {model.status === "ready" ? (
                    <Item value="unload model free memory" icon={<Power />} onSelect={run(() => void unloadModel())}>
                      Unload model
                    </Item>
                  ) : (
                    <Item
                      value="load model"
                      icon={<Cpu />}
                      onSelect={run(() => void loadModelFromPrefs())}
                      hint={model.status === "loading" ? "Loading…" : undefined}
                    >
                      Load model
                    </Item>
                  )}
                  <Item
                    value="toggle documents panel sidebar"
                    icon={<PanelLeft />}
                    shortcut={["["]}
                    onSelect={run(toggleLeftPanel)}
                  >
                    Toggle documents panel
                  </Item>
                  <Item
                    value="toggle review panel entities"
                    icon={<PanelRight />}
                    shortcut={["]"]}
                    onSelect={run(toggleRightPanel)}
                  >
                    Toggle review panel
                  </Item>
                  <Item
                    value="keyboard shortcuts help"
                    icon={<Keyboard />}
                    shortcut={["?"]}
                    onSelect={run(() => openDialog("shortcuts"))}
                  >
                    Keyboard shortcuts
                  </Item>
                </Command.Group>

                {docs && docs.length > 0 && (
                  <Command.Group heading="Documents">
                    {docs.map((d) => (
                      <Command.Item
                        key={d.id}
                        value={`doc ${d.id}`}
                        keywords={[d.name]}
                        onSelect={run(() => useUi.getState().setDoc(d.id))}
                        className="flex h-10 cursor-default select-none items-center gap-2.5 rounded-md px-2 text-[13px] outline-none data-[selected=true]:bg-subtle"
                      >
                        <span className="scale-[0.8]">
                          <FormatIcon format={d.format} name={d.name} />
                        </span>
                        <span className="min-w-0 flex-1 truncate">{d.name}</span>
                        <span className="tnum shrink-0 text-xs text-muted">
                          {d.status === "ready"
                            ? d.pageCount !== undefined
                              ? plural(d.pageCount, "page")
                              : ""
                            : STATUS_TEXT[d.status]}
                        </span>
                      </Command.Item>
                    ))}
                  </Command.Group>
                )}

                {!incognito && projects && projects.length > 0 && (
                  <Command.Group heading="Collections">
                    {projects.map((p) => (
                      <Item
                        key={p.id}
                        value={`collection ${p.id}`}
                        keywords={[p.name, "switch collection project"]}
                        icon={p.id === projectId ? <Check className="!text-accent" /> : <FileText />}
                        onSelect={run(() => useUi.getState().setProject(p.id))}
                        hint={p.id === projectId ? "Current" : undefined}
                      >
                        {p.name}
                      </Item>
                    ))}
                    <Item
                      value="new collection project create"
                      icon={<FolderPlus />}
                      onSelect={run(() => setCreating(true))}
                    >
                      New collection…
                    </Item>
                  </Command.Group>
                )}

                <Command.Group heading="Settings">
                  <Item value="detection settings labels" icon={<Tags />} onSelect={settings("detection")}>
                    Detection settings
                  </Item>
                  <Item
                    value="output settings pseudonym redact mode"
                    icon={<SlidersHorizontal />}
                    onSelect={settings("output")}
                  >
                    Output settings
                  </Item>
                  <Item value="performance model backend webgpu wasm" icon={<Cpu />} onSelect={settings("performance")}>
                    Performance & model
                  </Item>
                  <Item value="storage cache quota delete" icon={<HardDrive />} onSelect={settings("storage")}>
                    Storage
                  </Item>
                </Command.Group>
              </Command.List>
              <div className="flex items-center gap-3 border-t border-border px-3.5 py-2 text-[11px] text-muted">
                <span className="flex items-center gap-1">
                  <Kbd>↑</Kbd>
                  <Kbd>↓</Kbd> navigate
                </span>
                <span className="flex items-center gap-1">
                  <Kbd>↵</Kbd> select
                </span>
              </div>
            </Command>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
      <ProjectNameDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}
