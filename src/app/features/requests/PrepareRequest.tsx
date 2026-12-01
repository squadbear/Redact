import { useEffect, useRef, useState } from "react";
import { ACCEPT, chooseFiles, DropOverlay } from "@/app/features/upload";
import { errorMessage, plural } from "@/app/lib/format";
import { useUi } from "@/app/state/ui";
import { Button } from "@/app/ui";
import { services } from "@/services";
import type { Draft, LocalBridge } from "./bridge";
import { PasteSource } from "./DocumentStart";
import { type InputSource, importForReview, type ReviewSource } from "./inputs";
import { ReviewRequest } from "./ReviewRequest";

interface Props {
  bridge: LocalBridge;
  draft: Draft;
  initialFiles: File[];
  onApprove(id: string, text: string, archive?: Blob): void;
  onCancel(): void;
}

function inputFiles(files: File[]): InputSource[] {
  return files.map((file) => ({ id: crypto.randomUUID(), name: file.name, file }));
}

export function PrepareRequest({ bridge, draft, initialFiles, onApprove, onCancel }: Props) {
  const [projectId, setProjectId] = useState<string>();
  const [rows, setRows] = useState<ReviewSource[]>([]);
  const [queue, setQueue] = useState<InputSource[]>(() => {
    const inputs: InputSource[] = [...draft.files, ...inputFiles(initialFiles)];
    // Existing library callers can explicitly include a prompt. It is reviewed alongside their documents.
    if (draft.question)
      inputs.unshift({
        id: "question",
        name: "Supplied prompt",
        file: new File([draft.question], "Supplied prompt.txt", { type: "text/plain" }),
      });
    return inputs;
  });
  const [missing, setMissing] = useState(draft.missingSources ?? []);
  const [error, setError] = useState("");
  const [paste, setPaste] = useState(false);
  const [preview, setPreview] = useState(false);
  const currentImport = useRef<Promise<ReviewSource> | undefined>(undefined);
  const next = queue[0];

  useEffect(() => {
    let active = true;
    const setup = (async () => {
      const project = await services.createProject("Document review");
      try {
        const output = project.settings.output;
        await services.updateProjectSettings(project.id, {
          output: {
            ...output,
            mode: "indexed",
            perLabel: {
              ...output.perLabel,
              DATE_TIME: "indexed",
              FINANCIAL_AMOUNT: "indexed",
              PERSON_ROLE_OR_TITLE: "indexed",
            },
          },
        });
        if (active) {
          useUi.getState().setProject(project.id);
          setProjectId(project.id);
        }
        return project.id;
      } catch (err) {
        await services.deleteProject(project.id);
        throw err;
      }
    })();
    setup.catch((err) => {
      if (active) setError(errorMessage(err));
    });
    return () => {
      active = false;
      void setup
        .then(async (id) => {
          try {
            await currentImport.current;
          } finally {
            await services.deleteProject(id);
          }
        })
        .catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (!projectId || !next) return;
    let active = true;
    const importing = importForReview(
      bridge,
      projectId,
      next,
      next.id === "question",
      draft.previousSources?.find((s) => s.id === next.id),
    );
    currentImport.current = importing;
    importing
      .then((row) => {
        if (!active) return;
        setRows((old) => [...old, row]);
        if (row.docId && !useUi.getState().docId) useUi.getState().setDoc(row.docId);
      })
      .catch((err) => {
        if (active)
          setRows((old) => [
            ...old,
            {
              id: next.id,
              name: next.name,
              isQuestion: next.id === "question",
              warnings: [],
              error: errorMessage(err),
            },
          ]);
      })
      .finally(() => {
        if (active) setQueue((old) => old.slice(1));
      });
    return () => {
      active = false;
    };
  }, [bridge, projectId, next, draft.previousSources]);

  function addFiles(files: File[]) {
    if (files.length) setQueue((old) => [...old, ...inputFiles(files)]);
  }

  // Re-selected originals retain their original position in the outgoing text.
  const order = new Map(draft.previousSources?.map((s, index) => [s.id, index]));
  const sorted = order.size
    ? [...rows].sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity))
    : rows;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <DropOverlay disabled={preview || paste} onFiles={addFiles} />
      {paste && <PasteSource onAdd={(file) => addFiles([file])} onClose={() => setPaste(false)} />}
      {next && projectId && (
        <p role="status" className="border-b border-border px-4 py-1 text-xs text-muted">
          Opening {next.name}…
        </p>
      )}
      {error && (
        <div role="alert" className="p-3 text-sm text-danger">
          {error}{" "}
          <Button size="sm" onClick={onCancel}>
            Close review
          </Button>
        </div>
      )}
      {!!missing.length && (
        <section aria-label="Locate missing files" className="grid gap-2 border-b border-border bg-panel p-3 text-sm">
          <p>{plural(missing.length, "original file")} to locate for this revision.</p>
          {missing.map((id) => (
            <label key={id} className="flex flex-wrap items-center gap-2">
              Locate source {(order.get(id) ?? 0) + 1}
              <input
                type="file"
                accept={ACCEPT}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  if (!file) return;
                  setQueue((old) => [...old, { id, name: file.name, file }]);
                  setMissing((old) => old.filter((item) => item !== id));
                }}
              />
            </label>
          ))}
          <Button size="sm" className="justify-self-start" onClick={() => setMissing([])}>
            Skip missing files
          </Button>
        </section>
      )}
      {projectId ? (
        <div className="min-h-0 flex-1">
          <ReviewRequest
            bridge={bridge}
            draft={draft}
            projectId={projectId}
            rows={sorted}
            importing={queue.length > 0 || missing.length > 0}
            onAddFiles={() => chooseFiles(addFiles)}
            onPasteText={() => setPaste(true)}
            onRemoveSource={(id) => setRows((old) => old.filter((row) => row.id !== id))}
            onPreviewChange={setPreview}
            onApprove={onApprove}
            onCancel={onCancel}
          />
        </div>
      ) : (
        !error && (
          <p role="status" className="p-4 text-sm text-muted">
            Opening workspace…
          </p>
        )
      )}
    </div>
  );
}
