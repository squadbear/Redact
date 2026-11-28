import { type FormEvent, useEffect, useState } from "react";
import { errorMessage } from "@/app/lib/format";
import { useUi } from "@/app/state/ui";
import { Button, ConfirmDialog, Dialog, DialogClose, DialogContent, Field, Input, toast } from "@/app/ui";
import { type ProjectRecord, services } from "@/services";

/** Create (no `project`) or rename (`project` given) a collection. */
export function ProjectNameDialog({
  open,
  onOpenChange,
  project,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  project?: ProjectRecord;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const setProject = useUi((s) => s.setProject);

  // Filled when the dialog opens (or targets another collection), not on every write to the collection's record:
  // processing updates it (entityGen, updatedAt) and would reset what the user is typing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the name is read when the dialog opens, on purpose
  useEffect(() => {
    if (open) {
      setName(project?.name ?? "");
      setError(undefined);
    }
  }, [open, project?.id]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) {
      setError("Give the collection a name.");
      return;
    }
    setBusy(true);
    try {
      if (project) {
        await services.renameProject(project.id, n);
      } else {
        const p = await services.createProject(n);
        setProject(p.id);
        toast.success(`Created “${p.name}”`);
      }
      onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="sm"
        title={project ? "Rename collection" : "New collection"}
        description={
          project
            ? undefined
            : "Documents in a collection share entities and pseudonyms: the same person gets the same stand-in in every file."
        }
      >
        <form id="project-name-form" onSubmit={submit} className="flex flex-col gap-3">
          <Field
            label="Name"
            htmlFor="project-name"
            hint={error ? <span className="text-danger">{error}</span> : undefined}
          >
            <Input
              id="project-name"
              autoFocus
              value={name}
              maxLength={200}
              placeholder="e.g. Sprawa Kowalski"
              aria-invalid={!!error || undefined}
              onChange={(e) => {
                setName(e.target.value);
                setError(undefined);
              }}
            />
          </Field>
          <div className="flex justify-end gap-2 pt-1">
            <DialogClose asChild>
              <Button variant="secondary">Cancel</Button>
            </DialogClose>
            <Button type="submit" variant="primary" loading={busy}>
              {project ? "Rename" : "Create collection"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** What deleting a collection removes, for its confirmation (added for cleanup). */
export function deleteProjectText(documentCount: number | undefined): string {
  const n = documentCount ?? 0;
  if (n === 0) return "The collection and its pseudonym key are deleted from this browser. This can't be undone.";
  const docs = n === 1 ? "Its document" : n === 2 ? "Both documents" : `Its ${n} documents`;
  return `${docs} and everything derived from ${n === 1 ? "it" : "them"}, including the pseudonym key, are deleted from this browser. This can't be undone.`;
}

export function DeleteProjectDialog({
  open,
  onOpenChange,
  project,
  documentCount,
  onDeleted,
  returnFocus,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  project?: ProjectRecord;
  documentCount?: number;
  /** Called after the collection was deleted (before the dialog closes). */
  onDeleted?(project: ProjectRecord): void;
  /** Focus target on close when the element that opened the dialog is gone. */
  returnFocus?: () => HTMLElement | null | undefined;
}) {
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    if (!project) return;
    setBusy(true);
    try {
      await services.deleteProject(project.id);
      if (useUi.getState().projectId === project.id) useUi.getState().setProject(undefined);
      onDeleted?.(project);
      toast.success(`Deleted “${project.name}”`);
      onOpenChange(false);
    } catch (err) {
      toast.error("Couldn't delete the collection", { description: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      destructive
      loading={busy}
      title={`Delete “${project?.name ?? ""}”?`}
      description={deleteProjectText(documentCount)}
      confirmLabel="Delete collection"
      returnFocus={returnFocus}
      onConfirm={() => void confirm()}
    />
  );
}
