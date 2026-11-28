// Document-level notices above the viewer: scanned pages (no text layer), area boxes (PDF) and metadata that contains
// personal data.

import { ChevronDown, ChevronUp, FileKey2, ScanLine, SquareDashed } from "lucide-react";
import { useState } from "react";
import { formatPageList, plural } from "@/app/lib/format";
import { useUi } from "@/app/state/ui";
import { Button, ConfirmDialog, IconButton, Popover, PopoverContent, PopoverTrigger, Switch } from "@/app/ui";
import { type AreaRedaction, type DocumentRecord, services } from "@/services";
import { run } from "./actions";
import { stepArea } from "./model/areas";

export function Notices({ doc, onGoToPage }: { doc: DocumentRecord; onGoToPage(index: number): void }) {
  const ocr = doc.needsOcrPages ?? [];
  const meta = doc.metadata ?? [];
  const areas = doc.format === "pdf" ? (doc.areaRedactions ?? []) : [];
  if (!ocr.length && !meta.length && !areas.length) return null;
  return (
    <div className="flex shrink-0 flex-col gap-px border-b border-border bg-border">
      {ocr.length > 0 && <OcrNotice doc={doc} pages={ocr} onGoToPage={onGoToPage} />}
      {areas.length > 0 && <AreaNotice docId={doc.id} areas={areas} />}
      {meta.length > 0 && <MetadataNotice fields={meta} format={doc.format} />}
    </div>
  );
}

/** Area boxes of a PDF (added for area redaction): how many, on which pages, step through them, remove all. */
function AreaNotice({ docId, areas }: { docId: string; areas: readonly AreaRedaction[] }) {
  const layout = useUi((s) => s.viewerLayout);
  const selectedAreaId = useUi((s) => s.selectedAreaId);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const pages = [...new Set(areas.map((a) => a.page))];
  const go = (dir: 1 | -1) => {
    const next = stepArea(areas, selectedAreaId, dir);
    if (!next) return;
    const ui = useUi.getState();
    if (ui.viewerLayout !== "original") ui.setViewerLayout("original");
    ui.focusArea(next.id);
  };
  const removeAll = async () => {
    setBusy(true);
    const r = await run(
      () =>
        services.removeAreaRedactions(
          docId,
          areas.map((a) => a.id),
        ),
      { error: "Couldn't remove the boxes" },
    );
    setBusy(false);
    if (r.ok) {
      setConfirm(false);
      useUi.getState().selectArea(undefined);
    }
  };
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 bg-panel px-3 py-1.5 text-xs"
      role="status"
      data-testid="area-notice"
    >
      <SquareDashed className="size-4 shrink-0 text-text" />
      <span className="min-w-0 flex-1">
        <span className="font-medium text-text">{plural(areas.length, "box", "boxes")} blacked out on export</span>
        <span className="text-muted">
          {" "}
          (page {formatPageList(pages)}){layout === "text" ? " — shown in the Original layout" : ""}
        </span>
      </span>
      {areas.length === 1 ? (
        <Button size="sm" variant="ghost" onClick={() => go(1)}>
          Show
        </Button>
      ) : (
        <div className="flex items-center">
          <IconButton size="icon-sm" label="Previous box" icon={<ChevronUp />} onClick={() => go(-1)} />
          <IconButton size="icon-sm" label="Next box" icon={<ChevronDown />} onClick={() => go(1)} />
        </div>
      )}
      <Button size="sm" variant="ghost" onClick={() => setConfirm(true)}>
        Remove all
      </Button>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={areas.length === 1 ? "Remove the box?" : `Remove all ${areas.length} boxes?`}
        description="What they cover is kept on export."
        confirmLabel="Remove"
        destructive
        loading={busy}
        onConfirm={() => void removeAll()}
      />
    </div>
  );
}

function OcrNotice({ doc, pages, onGoToPage }: { doc: DocumentRecord; pages: number[]; onGoToPage(i: number): void }) {
  const redacted = new Set(doc.redactFullPages ?? []);
  const [busy, setBusy] = useState(false);
  const allOn = pages.every((p) => redacted.has(p));
  // Boxes are the alternative to blacking out a whole scanned page (added for area redaction).
  const firstKept = pages.find((p) => !redacted.has(p));
  const drawBoxes = () => {
    const ui = useUi.getState();
    if (ui.viewerLayout !== "original") ui.setViewerLayout("original");
    ui.setViewerTool("area");
    if (firstKept !== undefined) requestAnimationFrame(() => onGoToPage(firstKept));
  };
  const set = async (next: Set<number>) => {
    setBusy(true);
    await run(() =>
      services.setRedactFullPages(
        doc.id,
        [...next].sort((a, b) => a - b),
      ),
    );
    setBusy(false);
  };
  const toggle = (p: number, on: boolean) => {
    const next = new Set(redacted);
    if (on) next.add(p);
    else next.delete(p);
    void set(next);
  };
  const toggleAll = (on: boolean) => {
    const next = new Set(redacted);
    for (const p of pages) {
      if (on) next.add(p);
      else next.delete(p);
    }
    void set(next);
  };
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 bg-warn/10 px-3 py-2 text-xs"
      role="status"
      data-testid="ocr-notice"
    >
      <ScanLine className="size-4 shrink-0 text-warn" />
      <span className="min-w-0 flex-1">
        <span className="font-medium text-text">{plural(pages.length, "scanned page")} without a text layer</span>
        <span className="text-muted"> (page {formatPageList(pages)}) — personal data in images is not detected.</span>
      </span>
      {pages.length <= 3 ? (
        pages.map((p) => (
          <label key={p} className="inline-flex items-center gap-1.5 text-muted">
            <button
              type="button"
              className="focus-ring rounded px-1 font-medium text-text hover:underline"
              onClick={() => onGoToPage(p)}
            >
              p. {p + 1}
            </button>
            <Switch
              size="sm"
              checked={redacted.has(p)}
              disabled={busy}
              onCheckedChange={(v) => toggle(p, v)}
              aria-label={`Black out page ${p + 1} on export`}
            />
            Black out on export
          </label>
        ))
      ) : (
        <>
          <label className="inline-flex items-center gap-1.5 text-muted">
            <Switch
              size="sm"
              checked={allOn}
              disabled={busy}
              onCheckedChange={toggleAll}
              aria-label="Black out all scanned pages on export"
            />
            Black out all on export
          </label>
          <Popover>
            <PopoverTrigger asChild>
              <Button size="sm" variant="ghost">
                Per page…
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="max-h-80 w-60 overflow-y-auto p-1">
              {pages.map((p) => (
                <div key={p} className="flex h-8 items-center gap-2 rounded-md px-2 hover:bg-subtle">
                  <button
                    type="button"
                    className="focus-ring flex-1 text-left text-[13px]"
                    onClick={() => onGoToPage(p)}
                  >
                    Page {p + 1}
                  </button>
                  <Switch
                    size="sm"
                    checked={redacted.has(p)}
                    disabled={busy}
                    onCheckedChange={(v) => toggle(p, v)}
                    aria-label={`Black out page ${p + 1} on export`}
                  />
                </div>
              ))}
            </PopoverContent>
          </Popover>
        </>
      )}
      {firstKept !== undefined && (
        <Button size="sm" variant="ghost" onClick={drawBoxes}>
          <SquareDashed /> Draw boxes
        </Button>
      )}
    </div>
  );
}

function MetadataNotice({ fields, format }: { fields: Array<{ field: string; value: string }>; format: string }) {
  return (
    <div className="flex items-center gap-3 bg-panel px-3 py-1.5 text-xs" data-testid="metadata-notice">
      <FileKey2 className="size-4 shrink-0 text-accent" />
      <span className="min-w-0 flex-1 text-muted">
        <span className="font-medium text-text">{plural(fields.length, "metadata field")}</span>{" "}
        {fields.length === 1 ? "contains" : "contain"} names or other personal data —{" "}
        {fields.length === 1 ? "it is" : "they are"} removed on export
        {format === "docx" ? " (authors, comments, properties)" : ""}.
      </span>
      <Popover>
        <PopoverTrigger asChild>
          <Button size="sm" variant="ghost">
            Show
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 p-0">
          <div className="border-b border-border px-3 py-2 text-xs font-medium">Metadata removed on export</div>
          <dl className="max-h-72 overflow-y-auto px-3 py-2 text-xs">
            {fields.map((f, i) => (
              <div key={i} className="flex gap-2 py-0.5">
                <dt className="w-32 shrink-0 truncate font-mono text-[11px] text-muted" title={f.field}>
                  {f.field}
                </dt>
                <dd className="min-w-0 flex-1 break-words">{f.value}</dd>
              </div>
            ))}
          </dl>
        </PopoverContent>
      </Popover>
    </div>
  );
}
