import { ArrowRight, ClipboardPaste, Download, FileText, MoreHorizontal, Search, Settings, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { openSearchPanel, useGlobalShortcuts } from "@/app/features/command/shortcuts";
import { errorMessage, plural } from "@/app/lib/format";
import { useMediaQuery } from "@/app/lib/hooks";
import { AppShell } from "@/app/shell/AppShell";
import { ModelStatus } from "@/app/shell/ModelStatus";
import { MQ_RIGHT_INLINE, toggleLeftPanel, toggleRightPanel } from "@/app/shell/panels";
import { TopBar } from "@/app/shell/TopBar";
import { useUi } from "@/app/state/ui";
import {
  Button,
  Dialog,
  DialogContent,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Kbd,
  Textarea,
} from "@/app/ui";
import { type Approval, type CollectionView, type RequestDraft, renderRequest } from "@/core/requests";
import { services, useDocuments } from "@/services";
import { captureSourceReview, prepareReviewedFiles, readRequestPart } from "@/services/request-review";
import { BridgeError, type Draft, type LocalBridge } from "./bridge";
import { DocumentStart } from "./DocumentStart";
import type { ReviewSource } from "./inputs";
import { ReviewOptions } from "./ReviewOptions";

interface Props {
  bridge: LocalBridge;
  draft: Draft;
  projectId: string;
  rows: ReviewSource[];
  importing: boolean;
  onAddFiles(): void;
  onPasteText(): void;
  onRemoveSource(id: string): void;
  onPreviewChange(open: boolean): void;
  onApprove(id: string, text: string, archive?: Blob): void;
  onCancel(): void;
}

type Output = "files" | "text";
interface Preview {
  reviewedScanPages?: ReadonlyMap<string, readonly number[]>;
  archive?: Awaited<ReturnType<typeof prepareReviewedFiles>>;
  draft: RequestDraft;
  warnings: { id: string; name: string; warnings: string[] }[];
}

export function ReviewRequest({
  bridge,
  draft,
  projectId,
  rows,
  importing,
  onAddFiles,
  onPasteText,
  onRemoveSource,
  onPreviewChange,
  onApprove,
  onCancel,
}: Props) {
  const [collection, setCollection] = useState(draft.collection);
  const [rememberLocations, setRememberLocations] = useState(false);
  const [choices, setChoices] = useState<NonNullable<RequestDraft["choices"]>>({});
  const [preview, setPreview] = useState<Preview>();
  const [output, setOutput] = useState<Output>();
  const saveFilesLocally = Boolean(draft.outputDirectory) || /\.zip$/i.test(draft.outputName ?? "");
  const allowFiles = !draft.outputName || saveFilesLocally;
  const [error, setError] = useState("");
  const [failedSource, setFailedSource] = useState<ReviewSource>();
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const removedDuringImport = useRef(new Set<string>());
  const docs = useDocuments(projectId);
  const compact = !useMediaQuery(MQ_RIGHT_INLINE);
  const selectedId = useUi((s) => s.docId);
  const statuses = useMemo(() => new Map(docs?.map((doc) => [doc.id, doc.status])), [docs]);
  const firstId = rows.find((r) => r.docId && statuses.has(r.docId))?.docId;
  const scans = (docs ?? []).flatMap((doc) => {
    const pages = doc.needsOcrPages?.filter((i) => !doc.redactFullPages?.includes(i)) ?? [];
    return pages.length ? [{ doc, pages }] : [];
  });
  const activeRow = rows.find((row) => row.docId && row.docId === selectedId);
  const ready =
    !importing &&
    rows.length > 0 &&
    rows.every((row) => !row.error && row.docId && statuses.get(row.docId) === "ready");
  const rendered = useMemo(
    () => preview && (preview.archive?.rendered ?? renderRequest({ ...preview.draft, collection, choices })),
    [preview, collection, choices],
  );
  const hasDocuments = !!docs?.length;

  useEffect(() => {
    if (!selectedId && firstId) useUi.getState().setDoc(firstId);
  }, [selectedId, firstId]);

  // A native document can already be removed from the sidebar while its previous decisions are being replayed.
  useEffect(() => {
    for (const row of rows) {
      if (row.docId && removedDuringImport.current.delete(row.docId)) onRemoveSource(row.id);
    }
  }, [rows, onRemoveSource]);

  async function withStatus(action: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    setFailedSource(undefined);
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function readPreview(): Promise<Preview> {
    const data: RequestDraft = {
      question: { text: "", mentions: [] },
      sources: [],
    };
    const warnings: Preview["warnings"] = [];
    for (const source of rows) {
      if (!source.docId || source.error) throw new Error(`Finish reviewing ${source.name} before preparing the text.`);
      try {
        const part = await readRequestPart(source.docId);
        if (part.warnings.length) warnings.push({ id: source.id, name: source.name, warnings: part.warnings });
        if (source.isQuestion) data.question = part;
        else data.sources.push(part);
      } catch (err) {
        setFailedSource(source);
        useUi.getState().setDoc(source.docId);
        throw err;
      }
    }
    return { draft: data, warnings };
  }

  async function readFiles(reviewedScanPages?: Preview["reviewedScanPages"]): Promise<Preview> {
    const context = { choices, collection };
    const archive = await prepareReviewedFiles(
      context,
      rows.map((row) => ({ docId: row.docId! })),
      reviewedScanPages,
    );
    return {
      draft: { ...archive.snapshot, choices, collection },
      reviewedScanPages,
      archive,
      warnings: archive.files.flatMap((file, i) =>
        file.warnings.length ? [{ id: rows[i].id, name: rows[i].name, warnings: file.warnings }] : [],
      ),
    };
  }

  function openPreview(kind: Output) {
    if (!ready || busy) return;
    void withStatus(async () => {
      onPreviewChange(true);
      setOutput(kind);
      if (kind === "files") {
        if (!scans.length) setPreview(await readFiles());
      } else {
        const next = await readPreview();
        renderRequest({ ...next.draft, collection, choices });
        setPreview(next);
      }
    });
  }

  function closePreview() {
    if (working.current) return;
    setOutput(undefined);
    setPreview(undefined);
    onPreviewChange(false);
    setError("");
  }

  function exclude(source: ReviewSource) {
    return withStatus(async () => {
      if (source.docId) await services.removeDocument(source.docId);
      onRemoveSource(source.id);
    });
  }

  useGlobalShortcuts({
    search: openSearchPanel,
    upload: onAddFiles,
    export: () => openPreview(allowFiles ? "files" : "text"),
    settings: () => useUi.getState().openSettings("performance"),
    "toggle-left": toggleLeftPanel,
    "toggle-right": toggleRightPanel,
  });

  const updateFiles =
    !!preview?.archive && (preview.draft.choices !== choices || preview.draft.collection !== collection);

  async function approve() {
    if (!rendered?.text || !preview || !ready) return;
    const archive = preview.archive;
    if (updateFiles) {
      setPreview(await readFiles(preview.reviewedScanPages));
      return;
    }
    if (!archive) {
      const latest = await readPreview();
      const checked = renderRequest({ ...latest.draft, choices, collection });
      if (
        JSON.stringify(checked) !== JSON.stringify(rendered) ||
        JSON.stringify(latest.warnings) !== JSON.stringify(preview.warnings)
      ) {
        setPreview(latest);
        setError("The review changed. Check the updated text before approving.");
        return;
      }
    }
    const sources: Approval["sources"] = [];
    for (const [index, row] of rows.entries()) {
      if (!row.manifest || (row.isQuestion && !archive)) continue;
      const file = archive?.files[index];
      sources.push({
        ...row.manifest,
        ...(file ? { exported: { name: file.name, sha256: file.sha256 } } : {}),
        ...(rememberLocations ? { review: await captureSourceReview(row.docId!) } : {}),
      });
    }
    const payload: Approval = {
      ...rendered,
      ...(archive?.companion ? { companion: archive.companion } : {}),
      requestId: draft.requestId,
      sources,
      ...(collection ? { collectionId: collection.id } : {}),
      ...(draft.predecessorId ? { predecessorId: draft.predecessorId } : {}),
    };
    try {
      const staged =
        archive && saveFilesLocally
          ? await bridge.json<{ sha256: string }>(`archive/${draft.requestId}`, "POST", archive.blob)
          : undefined;
      const result = await bridge.json<{ requestId: string }>("approve", "POST", {
        ...payload,
        rememberLocations,
        archiveDigest: staged?.sha256,
      });
      onApprove(result.requestId, rendered.text, archive?.blob);
    } catch (err) {
      if (err instanceof BridgeError && err.code === "STALE_COLLECTION" && collection) {
        setChoices({});
        setCollection(await bridge.json<CollectionView>(`collections/${encodeURIComponent(collection.id)}`));
        throw new Error("This placeholder group changed. Check its assignments before approving the updated text.");
      }
      throw err;
    }
  }

  const destination = updateFiles
    ? "Update files"
    : draft.outputDirectory
      ? "Approve and save files"
      : output === "files" && !saveFilesLocally
        ? "Approve and download ZIP"
        : draft.outputName
          ? `Approve and save ${draft.outputName}`
          : draft.mode === "dashboard"
            ? "Approve and copy"
            : "Approve and return to terminal";

  return (
    <>
      <AppShell
        docs={docs}
        emptyState={<DocumentStart onAddFiles={onAddFiles} onPasteText={onPasteText} />}
        sidebar={{
          onAddFiles,
          listLabel: "Documents in this review",
          onRemoved: (docId) => {
            const removed = rows.find((r) => r.docId === docId);
            if (removed) onRemoveSource(removed.id);
            else removedDuringImport.current.add(docId);
          },
        }}
        toolbar={
          <TopBar
            compact={compact}
            showPanelToggles={hasDocuments}
            workspace={<span className="hidden truncate text-sm font-medium sm:block">Local review</span>}
            search={hasDocuments ? { label: "Search documents", key: "F", onClick: openSearchPanel } : undefined}
            menu={
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label="Review actions">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={onAddFiles} shortcut={<Kbd keys={["Mod", "O"]} />}>
                    Add documents
                  </DropdownMenuItem>
                  <DropdownMenuItem icon={<ClipboardPaste />} onSelect={onPasteText}>
                    Paste text
                  </DropdownMenuItem>
                  {compact && allowFiles && !saveFilesLocally && (
                    <DropdownMenuItem disabled={!ready} onSelect={() => openPreview("text")}>
                      Preview text
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem icon={<Settings />} onSelect={() => useUi.getState().openSettings("performance")}>
                    Model settings
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={onCancel}>Cancel review</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            }
          >
            {hasDocuments && (
              <>
                {compact && <IconButton label="Search documents" icon={<Search />} onClick={openSearchPanel} />}
                <ModelStatus />
                {!saveFilesLocally && (!allowFiles || !compact) && (
                  <Button
                    variant={allowFiles ? "secondary" : "primary"}
                    size="sm"
                    disabled={!ready}
                    onClick={() => openPreview("text")}
                  >
                    Preview text <ArrowRight />
                  </Button>
                )}
                {allowFiles && (
                  <Button variant="primary" size="sm" disabled={!ready} onClick={() => openPreview("files")}>
                    <Download /> Export files
                  </Button>
                )}
              </>
            )}
          </TopBar>
        }
      >
        {(rows.some((row) => row.error) || (error && !output)) && (
          <div
            role="alert"
            className="max-h-[25vh] shrink-0 overflow-y-auto border-b border-danger/30 bg-danger/5 px-4 py-2 text-sm"
          >
            {rows
              .filter((r) => r.error)
              .map((row) => (
                <div key={row.id} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 wrap-anywhere">
                    <strong>{row.name}</strong> · {row.error}
                  </span>
                  <Button
                    size="sm"
                    disabled={busy}
                    aria-label={`Exclude ${row.name}`}
                    onClick={() => void exclude(row)}
                  >
                    <X /> Exclude
                  </Button>
                </div>
              ))}
            {error && !output && (
              <div className="flex flex-wrap items-center gap-2">
                <p className="min-w-48 flex-1">{error}</p>
              </div>
            )}
          </div>
        )}
        {activeRow?.warnings.map((warning) => (
          <p key={warning} role="status" className="shrink-0 border-b border-border px-4 py-1 text-xs text-muted">
            {warning}
          </p>
        ))}
      </AppShell>
      <Dialog
        open={!!output}
        onOpenChange={(open) => {
          if (!open) closePreview();
        }}
      >
        <DialogContent
          title={output === "files" ? "Export reviewed files" : "Preview text"}
          size="xl"
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <Button disabled={busy} onClick={closePreview}>
                Back to documents
              </Button>
              {rendered?.text ? (
                <Button variant="primary" disabled={!ready} loading={busy} onClick={() => void withStatus(approve)}>
                  {destination}
                </Button>
              ) : (
                preview &&
                output === "text" && (
                  <Button
                    variant="primary"
                    onClick={() => {
                      closePreview();
                      onPasteText();
                    }}
                  >
                    Paste text
                  </Button>
                )
              )}
            </div>
          }
        >
          {output === "files" && !preview && !busy && scans.length > 0 && (
            <div className="grid gap-3">
              <p className="text-sm">
                These pages are images. Check them in the viewer before sharing. Any area masks you drew will be
                applied.
              </p>
              <ul className="text-sm">
                {scans.map(({ doc, pages }) => (
                  <li key={doc.id}>
                    {doc.name} · {pages.length === 1 ? "Page" : "Pages"} {pages.map((i) => i + 1).join(", ")}
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2">
                <Button
                  onClick={() =>
                    void withStatus(async () => {
                      for (const { doc, pages } of scans)
                        await services.setRedactFullPages(doc.id, [
                          ...new Set([...(doc.redactFullPages ?? []), ...pages]),
                        ]);
                      setPreview(await readFiles());
                    })
                  }
                >
                  Black out scanned pages
                </Button>
                <Button
                  onClick={() =>
                    void withStatus(async () => {
                      setPreview(await readFiles(new Map(scans.map(({ doc, pages }) => [doc.id, pages]))));
                    })
                  }
                >
                  Include scans I reviewed
                </Button>
              </div>
            </div>
          )}
          {busy && !preview && (
            <p role="status" className="text-sm text-muted">
              {output === "files" ? "Creating reviewed copies…" : "Preparing text…"}
            </p>
          )}
          {preview && rendered && (
            <div className="grid gap-4">
              {preview.archive ? (
                <>
                  {draft.outputDirectory ? (
                    <p className="grid gap-1 text-sm">
                      Save reviewed copies in
                      <code className="break-all text-muted">{draft.outputDirectory}</code>
                    </p>
                  ) : (
                    <p className="text-sm text-muted">
                      Share these copies with your agent. Your restore key stays on this computer.
                    </p>
                  )}
                  <ul className="divide-y divide-border rounded-md border border-border">
                    {preview.archive.files.map((file, index) => (
                      <li key={file.name} className="flex items-center gap-3 px-3 py-2">
                        <FileText className="size-4 shrink-0 text-muted" />
                        <div className="min-w-0">
                          <strong className="text-sm">{file.name}</strong>
                          <p className="truncate text-xs text-muted">{rows[index].name}</p>
                        </div>
                      </li>
                    ))}
                    {preview.archive.companion && (
                      <li className="flex items-center gap-3 px-3 py-2">
                        <FileText className="size-4 shrink-0 text-muted" />
                        <div>
                          <strong className="text-sm">{preview.archive.companion.name}</strong>
                          <p className="text-xs text-muted">PDF text with placeholders in their sentences</p>
                        </div>
                      </li>
                    )}
                  </ul>
                </>
              ) : rendered.text ? (
                <>
                  <label className="grid gap-2 text-sm font-medium" htmlFor="outgoing-text">
                    Text to share
                    <Textarea
                      id="outgoing-text"
                      className="h-[min(44vh,460px)] min-h-32 font-mono text-sm font-normal"
                      spellCheck={false}
                      value={rendered.text}
                      readOnly
                    />
                  </label>
                  <p className="text-xs text-muted">
                    {plural(Object.keys(rendered.aliases).length, "reversible placeholder")} · Approval saves the
                    mapping on this computer so you can restore a reply later.
                  </p>
                </>
              ) : (
                <p className="text-sm font-medium">There’s no text to share yet.</p>
              )}
              {preview.warnings.map(({ id, name, warnings }) => (
                <div key={id} className="border-l-2 border-warn pl-3 text-xs text-muted">
                  <strong className="text-text">{name}</strong>
                  {warnings.map((warning) => (
                    <p key={warning}>{warning}</p>
                  ))}
                </div>
              ))}
              {rendered.text && (
                <ReviewOptions
                  bridge={bridge}
                  snapshot={preview.draft}
                  collection={collection}
                  choices={choices}
                  rememberLocations={rememberLocations}
                  busy={busy}
                  onRememberChange={setRememberLocations}
                  onCollectionChange={(next) => {
                    setChoices({});
                    setCollection(next);
                  }}
                  onChoiceChange={(id, choice) => setChoices((current) => ({ ...current, [id]: choice }))}
                  withStatus={withStatus}
                />
              )}
            </div>
          )}
          {error && (
            <div role="alert" className="grid gap-2 text-sm text-danger">
              {error}
              {failedSource && !preview && (
                <Button
                  className="justify-self-start"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    closePreview();
                    void exclude(failedSource);
                  }}
                >
                  Exclude {failedSource.name}
                </Button>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
