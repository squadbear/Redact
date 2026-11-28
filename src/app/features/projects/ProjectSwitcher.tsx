import { Check, ChevronsUpDown, FolderPlus, Pencil, Trash2, VenetianMask } from "lucide-react";
import { useState } from "react";
import { cn } from "@/app/lib/cn";
import { openIncognito } from "@/app/lib/incognito";
import { useUi } from "@/app/state/ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Skeleton,
} from "@/app/ui";
import { type ProjectRecord, useDocuments, useProjects } from "@/services";
import { DeleteProjectDialog, ProjectNameDialog } from "./ProjectDialogs";

type DialogState =
  | { kind: "create" }
  | { kind: "rename"; project: ProjectRecord }
  | { kind: "delete"; project: ProjectRecord }
  | undefined;

/** Top-bar collection switcher: list, create, rename, delete. */
export function ProjectSwitcher({ compact }: { compact: boolean }) {
  const projects = useProjects();
  const projectId = useUi((s) => s.projectId);
  const setProject = useUi((s) => s.setProject);
  const documents = useDocuments(projectId);
  const [dialog, setDialog] = useState<DialogState>();
  const current = projects?.find((p) => p.id === projectId);
  const sorted = projects ? [...projects].sort((a, b) => a.name.localeCompare(b.name)) : [];

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          className={cn(
            "focus-ring group flex min-w-0 max-w-[260px] items-center gap-1.5 rounded-md px-2 font-medium text-text hover:bg-subtle data-[state=open]:bg-subtle",
            compact ? "h-11 text-sm" : "h-8 text-[13px]",
          )}
          aria-label="Switch collection"
        >
          {current ? (
            <span className="truncate">{current.name}</span>
          ) : projects === undefined ? (
            <Skeleton className="h-3.5 w-28" />
          ) : (
            <span className="truncate text-muted">No collection</span>
          )}
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted group-hover:text-text" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          className={cn(
            "max-w-[calc(100vw-1rem)] overscroll-contain",
            compact ? "w-80 text-sm [&_[role=menuitem]]:min-h-11" : "w-64",
          )}
        >
          <DropdownMenuLabel>Collections</DropdownMenuLabel>
          {sorted.length === 0 && <div className="px-2 py-1.5 text-[13px] text-muted">None yet</div>}
          <div className={compact ? undefined : "max-h-72 overflow-y-auto"}>
            {sorted.map((p) => (
              <DropdownMenuItem
                key={p.id}
                onSelect={() => setProject(p.id)}
                className={compact ? "h-auto py-2 [&>span]:whitespace-normal [&>span]:wrap-anywhere" : undefined}
                icon={<Check className={cn("!text-accent", p.id === projectId ? "opacity-100" : "opacity-0")} />}
              >
                {p.name}
              </DropdownMenuItem>
            ))}
          </div>
          <DropdownMenuSeparator />
          <DropdownMenuItem icon={<FolderPlus />} onSelect={() => setDialog({ kind: "create" })}>
            New collection…
          </DropdownMenuItem>
          <DropdownMenuItem icon={<VenetianMask />} onSelect={openIncognito}>
            New incognito session
          </DropdownMenuItem>
          {current && (
            <>
              <DropdownMenuItem icon={<Pencil />} onSelect={() => setDialog({ kind: "rename", project: current })}>
                Rename…
              </DropdownMenuItem>
              <DropdownMenuItem
                icon={<Trash2 />}
                destructive
                onSelect={() => setDialog({ kind: "delete", project: current })}
              >
                Delete collection…
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <ProjectNameDialog
        open={dialog?.kind === "create" || dialog?.kind === "rename"}
        onOpenChange={(o) => {
          if (!o) setDialog(undefined);
        }}
        project={dialog?.kind === "rename" ? dialog.project : undefined}
      />
      <DeleteProjectDialog
        open={dialog?.kind === "delete"}
        onOpenChange={(o) => {
          if (!o) setDialog(undefined);
        }}
        project={dialog?.kind === "delete" ? dialog.project : undefined}
        documentCount={dialog?.kind === "delete" && dialog.project.id === projectId ? documents?.length : undefined}
      />
    </>
  );
}
