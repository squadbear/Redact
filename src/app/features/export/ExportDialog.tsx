import {
  CircleAlert,
  CircleCheck,
  Download,
  FileArchive,
  FileText,
  KeyRound,
  ShieldAlert,
  TriangleAlert,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { quickFileSuffix, quickPdfStyle, selfCheckPassed } from "@/app/features/incognito/quick-export";
import { useSessionDownloads } from "@/app/features/incognito/store";
import { MODE_NAME, MODE_ORDER, samplePreview } from "@/app/features/settings/output-preview";
import { cn } from "@/app/lib/cn";
import { downloadBlob } from "@/app/lib/download";
import { errorMessage, formatBytes, formatInt, formatMs, plural } from "@/app/lib/format";
import { isIncognito } from "@/app/lib/incognito";
import { FormatIcon, ScanBadge } from "@/app/shell/documents/DocumentRow";
import { STATUS_TEXT } from "@/app/shell/documents/doc-status";
import { useUi } from "@/app/state/ui";
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  Input,
  Progress,
  Segmented,
  Select,
  Switch,
  TextLink,
  Tooltip,
} from "@/app/ui";
import { BRAND } from "@/config/brand";
import type { OutputMode } from "@/core/types";
import {
  type DocumentRecord,
  type ExportOptions,
  type ExportSummary,
  MIN_PASSPHRASE_LENGTH,
  type PdfExportStyle,
  services,
  useDocuments,
  useProject,
} from "@/services";
import { passphraseStrength } from "./passphrase";

type KeyChoice = "none" | "csv" | "json";
type Phase =
  | { kind: "config" }
  | { kind: "running"; done: number; total: number }
  | { kind: "done"; summary: ExportSummary }
  | { kind: "error"; message: string };

const PDF_STYLE_ORDER: readonly PdfExportStyle[] = ["replacement", "box", "raster"];

/**
 * How each PDF style uses the replacement chosen above. `sample` is what a name becomes ("[PERSON_NAME_1]"), or null
 * when the replacement is Redact: then "replacement" and "raster" draw black boxes too.
 */
function pdfStyles(sample: string | null): Array<{ value: PdfExportStyle; title: string; description: string }> {
  const drawn = sample ? `the replacement (e.g. “${sample}”)` : "a black box";
  return [
    {
      value: "replacement",
      title: "Replacement text",
      description: `Text removed from the file; ${drawn} drawn in its place.`,
    },
    {
      value: "box",
      title: "Black boxes",
      description: "Text removed from the file; a black box in its place, whatever the replacement above.",
    },
    {
      value: "raster",
      title: "Rasterized pages",
      description: `Pages become images with ${sample ? `the replacement (e.g. “${sample}”)` : "black boxes"} burnt in. No text layer at all.`,
    },
  ];
}

export function ExportDialog() {
  const open = useUi((s) => s.dialogs.export);
  const openDialog = useUi((s) => s.openDialog);
  const projectId = useUi((s) => s.projectId);
  const project = useProject(projectId);
  const docs = useDocuments(projectId);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<OutputMode | "default">("default");
  const [pdfStyle, setPdfStyle] = useState<PdfExportStyle>("replacement");
  const [acceptRevisions, setAcceptRevisions] = useState(true);
  const [removeComments, setRemoveComments] = useState(true);
  const [includeText, setIncludeText] = useState(false);
  const [includeReport, setIncludeReport] = useState(true);
  const [keyChoice, setKeyChoice] = useState<KeyChoice>("none");
  const [passphrase, setPassphrase] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "config" });

  const ready = useMemo(() => (docs ?? []).filter((d) => d.status === "ready"), [docs]);
  const sorted = useMemo(() => [...(docs ?? [])].sort((a, b) => a.addedAt - b.addedAt), [docs]);
  // Incognito session: one document without extras downloads as the bare file; the key file only exists for the
  // reversible modes; quick-download defaults (black boxes for redact, no report). // added for incognito
  const incognito = isIncognito();
  const projectMode: OutputMode = project?.settings.output.mode ?? "indexed";
  const effectiveMode: OutputMode = mode === "default" ? projectMode : mode;
  // What a name becomes with the replacement in effect, for the PDF options; Redact draws black boxes instead.
  const sample = project && effectiveMode !== "redact" ? samplePreview(effectiveMode, project.settings.output) : null;
  const keyOffered = !incognito || effectiveMode === "indexed" || effectiveMode === "pseudonym";

  // Each time the dialog opens: select every ready document and start at the config step.
  useEffect(() => {
    if (!open) return;
    setSelected(new Set(ready.map((d) => d.id)));
    setPhase({ kind: "config" });
    if (incognito) {
      setMode("default");
      setPdfStyle(quickPdfStyle(projectMode));
      setIncludeReport(false);
    }
  }, [open]);

  const busy = phase.kind === "running";
  const strength = passphraseStrength(passphrase, MIN_PASSPHRASE_LENGTH);
  const passphraseInvalid =
    keyChoice !== "none" && keyOffered && passphrase.length > 0 && passphrase.length < MIN_PASSPHRASE_LENGTH;
  const selectedDocs = sorted.filter((d) => selected.has(d.id));
  const hasPdf = selectedDocs.some((d) => d.format === "pdf");
  const hasDocx = selectedDocs.some((d) => d.format === "docx");
  const pages = selectedDocs.reduce((n, d) => n + (d.pageCount ?? 0), 0);
  const allReadySelected = ready.length > 0 && ready.every((d) => selected.has(d.id));

  const run = async () => {
    if (!projectId || !selectedDocs.length) return;
    const opts: ExportOptions = {
      docIds: selectedDocs.map((d) => d.id),
      mode: mode === "default" ? undefined : mode,
      pdfStyle,
      docxAcceptRevisions: acceptRevisions,
      docxRemoveComments: removeComments,
      includeText,
      includeReport,
      includeKey:
        keyChoice === "none" || !keyOffered ? false : { format: keyChoice, passphrase: passphrase || undefined },
      ...(incognito ? { bundle: "auto" as const, fileSuffix: quickFileSuffix(effectiveMode) } : {}),
    };
    setPhase({ kind: "running", done: 0, total: opts.docIds.length });
    try {
      const summary = await services.exportDocuments(projectId, opts, (done, total) =>
        setPhase({ kind: "running", done, total }),
      );
      downloadBlob(summary.blob, summary.fileName);
      if (incognito) useSessionDownloads.getState().record();
      setPhase({ kind: "done", summary });
    } catch (e) {
      setPhase({ kind: "error", message: errorMessage(e) });
    }
  };

  const close = (o: boolean) => {
    if (busy) return;
    openDialog("export", o);
    // Drop the zip blob reference once the dialog is closed.
    if (!o) setPhase({ kind: "config" });
  };

  const footer =
    phase.kind === "done" ? (
      <>
        <Button variant="secondary" onClick={() => downloadBlob(phase.summary.blob, phase.summary.fileName)}>
          <Download /> Download again
        </Button>
        <Button variant="primary" onClick={() => close(false)}>
          Done
        </Button>
      </>
    ) : (
      <>
        <span className="tnum mr-auto text-xs text-muted">
          {selectedDocs.length
            ? `${plural(selectedDocs.length, "document")} · ${plural(pages, "page")}`
            : "Select documents to export"}
        </span>
        <Button variant="secondary" disabled={busy} onClick={() => close(false)}>
          Cancel
        </Button>
        <Button
          variant="primary"
          loading={busy}
          disabled={!selectedDocs.length || passphraseInvalid}
          onClick={() => void run()}
        >
          <Download /> Export {selectedDocs.length > 0 ? formatInt(selectedDocs.length) : ""}
        </Button>
      </>
    );

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        size="lg"
        title="Export"
        description={
          incognito
            ? "Built in this browser. One document without extras downloads as the file itself; anything more as one .zip."
            : "Anonymized copies are built in this browser and downloaded as one .zip."
        }
        footer={footer}
        onEscapeKeyDown={(e) => {
          if (busy) e.preventDefault();
        }}
        onPointerDownOutside={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        {phase.kind === "done" ? (
          <ExportResults summary={phase.summary} />
        ) : (
          <div className={cn("flex flex-col gap-5", busy && "pointer-events-none opacity-60")} aria-busy={busy}>
            {phase.kind === "error" && (
              <div
                role="alert"
                className="flex gap-2 rounded-lg border border-danger/30 bg-danger/10 p-3 text-[13px] text-danger"
              >
                <CircleAlert className="mt-0.5 size-4 shrink-0" />
                <span className="leading-snug">{phase.message}</span>
              </div>
            )}

            <Block
              title="Documents"
              aside={
                ready.length > 0 && (
                  <label className="flex items-center gap-2 text-xs text-muted">
                    <Checkbox
                      checked={allReadySelected ? true : selected.size ? "indeterminate" : false}
                      onCheckedChange={(v) => setSelected(new Set(v === true ? ready.map((d) => d.id) : []))}
                      aria-label="Select all ready documents"
                    />
                    {formatInt(selected.size)} of {formatInt(ready.length)} ready
                  </label>
                )
              }
            >
              {sorted.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-[13px] text-muted">
                  No documents {incognito ? "in this session" : "in this collection"} yet.
                </p>
              ) : (
                <div className="max-h-52 overflow-y-auto rounded-lg border border-border bg-panel py-1">
                  {sorted.map((d) => (
                    <DocCheckRow
                      key={d.id}
                      doc={d}
                      checked={selected.has(d.id)}
                      onChange={(on) =>
                        setSelected((s) => {
                          const n = new Set(s);
                          if (on) n.add(d.id);
                          else n.delete(d.id);
                          return n;
                        })
                      }
                    />
                  ))}
                </div>
              )}
            </Block>

            <Block title="Replacement">
              <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-panel px-3 py-2.5">
                <span className="text-xs leading-relaxed text-muted">
                  How personal data is written into exported documents.
                </span>
                <Select<OutputMode | "default">
                  size="sm"
                  className="w-56"
                  value={mode}
                  onValueChange={setMode}
                  aria-label="Output mode"
                  options={[
                    {
                      value: "default",
                      label: `${incognito ? "Session" : "Collection"} default (${project ? MODE_NAME[project.settings.output.mode] : "—"})`,
                    },
                    ...MODE_ORDER.map((m) => ({ value: m, label: MODE_NAME[m] })),
                  ]}
                />
              </div>
            </Block>

            {(hasPdf || !hasDocx) && (
              <Block title="PDF files">
                <div
                  role="radiogroup"
                  aria-label="PDF style"
                  className="grid gap-2 sm:grid-cols-3"
                  onKeyDown={(e) => {
                    const step =
                      e.key === "ArrowRight" || e.key === "ArrowDown"
                        ? 1
                        : e.key === "ArrowLeft" || e.key === "ArrowUp"
                          ? -1
                          : 0;
                    if (!step) return;
                    e.preventDefault();
                    const i = PDF_STYLE_ORDER.indexOf(pdfStyle);
                    const next = PDF_STYLE_ORDER[(i + step + PDF_STYLE_ORDER.length) % PDF_STYLE_ORDER.length];
                    setPdfStyle(next);
                    (e.currentTarget.querySelector(`[data-value="${next}"]`) as HTMLElement | null)?.focus();
                  }}
                >
                  {pdfStyles(sample).map((s) => (
                    <button
                      key={s.value}
                      type="button"
                      role="radio"
                      data-value={s.value}
                      tabIndex={pdfStyle === s.value ? 0 : -1}
                      aria-checked={pdfStyle === s.value}
                      onClick={() => setPdfStyle(s.value)}
                      className={cn(
                        "focus-ring flex flex-col gap-1 rounded-lg border p-3 text-left transition-colors",
                        pdfStyle === s.value
                          ? "border-accent bg-accent/5 ring-1 ring-accent"
                          : "border-border bg-panel hover:border-border-strong",
                      )}
                    >
                      <span className="flex items-center gap-2 text-[13px] font-medium">
                        <span
                          className={cn(
                            "grid size-3.5 place-items-center rounded-full border",
                            pdfStyle === s.value ? "border-accent" : "border-border-strong",
                          )}
                        >
                          {pdfStyle === s.value && <span className="size-1.5 rounded-full bg-accent" />}
                        </span>
                        {s.title}
                      </span>
                      <span className="text-xs leading-snug text-muted">{s.description}</span>
                    </button>
                  ))}
                </div>
              </Block>
            )}

            {hasDocx && (
              <Block title="Word documents">
                <div className="divide-y divide-border rounded-lg border border-border bg-panel">
                  <ToggleRow
                    id="x-rev"
                    title="Accept tracked changes"
                    description="Deleted text in revisions can still hold personal data."
                    checked={acceptRevisions}
                    onChange={setAcceptRevisions}
                  />
                  <ToggleRow
                    id="x-com"
                    title="Remove comments"
                    description="Comments and their authors are dropped from the copy."
                    checked={removeComments}
                    onChange={setRemoveComments}
                  />
                </div>
              </Block>
            )}

            <Block title="Also include">
              <div className="divide-y divide-border rounded-lg border border-border bg-panel">
                <ToggleRow
                  id="x-txt"
                  title="Plain-text copies (.txt)"
                  description="Handy for search indexes and LLM pipelines."
                  checked={includeText}
                  onChange={setIncludeText}
                />
                <ToggleRow
                  id="x-rep"
                  title="Report (JSON + CSV)"
                  description="Counts per label and the leak self-check for every document. Contains no personal data."
                  checked={includeReport}
                  onChange={setIncludeReport}
                />
                {keyOffered && (
                  <div className="flex flex-col gap-3 px-3 py-2.5">
                    <div className="flex items-center justify-between gap-4">
                      <div className="flex flex-col gap-0.5">
                        <span className="flex items-center gap-1.5 text-[13px] font-medium">
                          <KeyRound className="size-3.5 text-muted" /> Key file
                        </span>
                        <span className="text-xs text-muted">Original ↔ pseudonym mapping, to re-identify later.</span>
                      </div>
                      <Segmented<KeyChoice>
                        size="sm"
                        value={keyChoice}
                        onChange={setKeyChoice}
                        aria-label="Key file"
                        options={[
                          { value: "none", label: "None" },
                          { value: "csv", label: "CSV" },
                          { value: "json", label: "JSON" },
                        ]}
                      />
                    </div>
                    {keyChoice !== "none" && (
                      <>
                        <div className="flex gap-2 rounded-md border border-warn/30 bg-warn/10 p-2.5 text-xs text-warn">
                          <ShieldAlert className="mt-px size-4 shrink-0" />
                          <span className="leading-snug">
                            The key file contains the <b>original personal data</b>. Anyone holding it can undo the
                            pseudonymization — protect it with a passphrase and store it separately from the documents.
                          </span>
                        </div>
                        <div className="flex flex-col gap-1.5">
                          <Input
                            type="password"
                            size="sm"
                            autoComplete="new-password"
                            placeholder={`Passphrase (optional, min. ${MIN_PASSPHRASE_LENGTH} characters) — encrypts with AES-GCM`}
                            value={passphrase}
                            aria-invalid={passphraseInvalid || undefined}
                            onChange={(e) => setPassphrase(e.target.value)}
                          />
                          {passphrase && (
                            <StrengthMeter
                              score={strength.score}
                              label={
                                passphraseInvalid ? `At least ${MIN_PASSPHRASE_LENGTH} characters` : strength.label
                              }
                            />
                          )}
                          {!passphrase && (
                            <span className="text-xs text-muted">
                              Without a passphrase the key is stored in plain text inside the zip.
                            </span>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            </Block>

            {busy && phase.kind === "running" && (
              <div className="pointer-events-auto flex flex-col gap-2 opacity-100">
                <Progress
                  value={phase.total ? phase.done / phase.total : 0}
                  indeterminate={phase.done === 0}
                  size="md"
                  aria-label="Export progress"
                />
                <span className="tnum text-xs text-muted">
                  Exporting {formatInt(Math.min(phase.done + 1, phase.total))} of {formatInt(phase.total)}…
                </span>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Block({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function ToggleRow({
  id,
  title,
  description,
  checked,
  onChange,
}: {
  id: string;
  title: string;
  description: string;
  checked: boolean;
  onChange(v: boolean): void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 px-3 py-2.5">
      <label htmlFor={id} className="flex flex-col gap-0.5">
        <span className="text-[13px] font-medium">{title}</span>
        <span className="text-xs text-muted">{description}</span>
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

function DocCheckRow({
  doc,
  checked,
  onChange,
}: {
  doc: DocumentRecord;
  checked: boolean;
  onChange(v: boolean): void;
}) {
  const ready = doc.status === "ready";
  return (
    <label className={cn("flex h-9 items-center gap-2.5 px-3", ready ? "hover:bg-subtle/60" : "opacity-55")}>
      <Checkbox
        checked={ready && checked}
        disabled={!ready}
        onCheckedChange={(v) => onChange(v === true)}
        aria-label={doc.name}
      />
      <span className="origin-left scale-[0.7]">
        <FormatIcon format={doc.format} name={doc.name} />
      </span>
      <span className="-ml-1.5 flex min-w-0 flex-1 items-center gap-1.5">
        <span className="truncate text-[13px]">{doc.name}</span>
        <ScanBadge doc={doc} />
      </span>
      <span className="tnum shrink-0 text-xs text-muted">
        {ready ? `${doc.stats ? plural(doc.stats.mentions, "mention") : ""}` : STATUS_TEXT[doc.status]}
      </span>
    </label>
  );
}

function StrengthMeter({ score, label }: { score: number; label: string }) {
  const tone = score <= 1 ? "bg-danger" : score === 2 ? "bg-warn" : "bg-ok";
  return (
    <div className="flex items-center gap-2" aria-live="polite">
      <div className="flex flex-1 gap-1">
        {[1, 2, 3, 4].map((i) => (
          <span key={i} className={cn("h-1 flex-1 rounded-full", i <= score ? tone : "bg-border")} />
        ))}
      </div>
      <span className="w-40 text-right text-xs text-muted">{label}</span>
    </div>
  );
}

function ExportResults({ summary }: { summary: ExportSummary }) {
  const ok = summary.documents.filter((d) => d.ok);
  const failed = summary.documents.filter((d) => !d.ok);
  const leaked = summary.documents.filter((d) => d.leaked > 0);
  const leakTotal = leaked.reduce((n, d) => n + d.leaked, 0);
  const boxed = ok.some((d) => d.areas);
  const replacedTotal = ok.reduce((n, d) => n + (d.replaced ?? 0), 0);
  const cleanExport =
    summary.documents.length > 0 &&
    summary.documents.every(
      (d) => d.ok && !d.leaked && !d.warnings.length && (Boolean(d.replaced) || Boolean(d.areas)),
    );
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3 rounded-lg border border-border bg-panel p-3">
        <span className="grid size-9 place-items-center rounded-lg bg-accent/10 text-accent">
          {summary.fileName.endsWith(".zip") ? <FileArchive className="size-5" /> : <FileText className="size-5" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium">{summary.fileName}</p>
          <p className="tnum text-xs text-muted">
            {formatBytes(summary.blob.size)} · {plural(ok.length, "document")} exported
            {failed.length ? `, ${failed.length} failed` : ""} · {formatMs(summary.ms)}
          </p>
        </div>
        <Badge variant="ok">
          <CircleCheck /> Downloaded
        </Badge>
      </div>

      {leakTotal > 0 ? (
        <div role="alert" className="flex gap-3 rounded-lg border border-danger/40 bg-danger/10 p-3 text-danger">
          <TriangleAlert className="mt-0.5 size-5 shrink-0" />
          <div className="flex flex-col gap-0.5">
            <p className="text-[13px] font-semibold">
              Self-check found {plural(leakTotal, boxed ? "leak" : "original value")} still in the output
            </p>
            <p className="text-xs leading-relaxed">
              In {plural(leaked.length, "document")}. Don't share these files yet: review the listed documents (e.g.
              text inside images or unusual fonts) or export them with “Rasterized pages”.
            </p>
          </div>
        </div>
      ) : (
        ok.length > 0 && (
          <div className="flex items-center gap-2 rounded-lg border border-ok/30 bg-ok/10 px-3 py-2 text-xs text-ok">
            <CircleCheck className="size-4 shrink-0" />
            Leak self-check passed: {selfCheckPassed(replacedTotal > 0, boxed)} in the exported text.
          </div>
        )
      )}

      <div className="max-h-64 overflow-y-auto rounded-lg border border-border bg-panel">
        {summary.documents.map((d) => (
          <div key={d.docId} className="flex flex-col gap-1 border-b border-border px-3 py-2 last:border-b-0">
            <div className="flex items-center gap-2">
              {d.ok ? (
                <CircleCheck className="size-4 shrink-0 text-ok" />
              ) : (
                <CircleAlert className="size-4 shrink-0 text-danger" />
              )}
              <span className="min-w-0 flex-1 truncate text-[13px]">{d.name}</span>
              {d.ok && (
                <Tooltip content="Replaced originals found again in the exported text">
                  <Badge variant={d.leaked > 0 ? "danger" : "neutral"}>{plural(d.leaked, "leak")}</Badge>
                </Tooltip>
              )}
            </div>
            {d.error && <p className="pl-6 text-xs text-danger">{d.error}</p>}
            {d.warnings.map((w, i) => (
              <p key={i} className="pl-6 text-xs text-warn">
                {w}
              </p>
            ))}
          </div>
        ))}
      </div>
      {cleanExport && (
        <p className="text-xs leading-relaxed text-muted">
          <TextLink href={BRAND.ownerUrl}>{BRAND.owner}</TextLink> also makes tools for leave approvals, time and
          attendance.
        </p>
      )}
    </div>
  );
}
