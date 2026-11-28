// Quick download of an incognito session (pure; unit-tested): which documents the top-bar button exports, what it
// is called, the export options it uses, and what needs a decision before a one-click "redacted" download is honest
// (scanned pages left as images, sensitive phrases only suggested, nothing found at all).

import { formatPageList, plural } from "@/app/lib/format";
import type { OutputMode } from "@/core/types";
import type { DocStatus, DocumentRecord, ExportOptions, ExportSummary, PdfExportStyle } from "@/services/contracts";

const BUSY: ReadonlySet<DocStatus> = new Set<DocStatus>(["queued", "extracting", "detecting", "resolving"]);

/** "attention": ready, but something must be confirmed first (QuickIssue); the button then asks instead of downloading. */
export type QuickState = "empty" | "processing" | "ready" | "attention" | "failed";

/**
 * Something a one-click download would silently get wrong:
 *   scanned    PDF pages without a text layer that are not blacked out: their images (and any personal data in them)
 *              would be kept as they are
 *   suggested  health / criminal-record phrases detected as suggestions only: they would be kept
 *   nothing    no replacement at all: the "redacted" file would be the original minus metadata
 */
export type QuickIssue =
  | { kind: "scanned"; docId: string; docName: string; pages: number[] }
  | { kind: "suggested"; docId: string; docName: string; count: number }
  | { kind: "nothing"; docId: string; docName: string };

export interface QuickDownloadPlan {
  /** "single": the one document as a bare file; "all": every ready document in one .zip. */
  kind: "single" | "all";
  state: QuickState;
  label: string;
  /** Documents to export (ready ones only). */
  docIds: string[];
  /** Tooltip: what the button does now, or why it can't yet / what it will ask. */
  hint: string;
  /** What needs a decision before downloading (state "attention"). */
  issues: QuickIssue[];
}

type QuickDoc = Pick<
  DocumentRecord,
  "id" | "name" | "format" | "status" | "needsOcrPages" | "redactFullPages" | "stats" | "areaRedactions"
>;

/** Area boxes a PDF's export blacks out (added for area redaction). */
const areaCount = (d: Pick<DocumentRecord, "format" | "areaRedactions">): number =>
  d.format === "pdf" ? (d.areaRedactions?.length ?? 0) : 0;

/** Mode family used in labels and file names: Indexed and Pseudonym keep who-is-who (reversible with a key). */
function family(mode: OutputMode): "redacted" | "anonymized" | "pseudonymized" {
  return mode === "redact" ? "redacted" : mode === "label" ? "anonymized" : "pseudonymized";
}

/** Middle part of quick-download file names: "umowa.redacted.pdf", ".anon." (label), ".pseudonymized." (indexed / pseudonym). */
export function quickFileSuffix(mode: OutputMode): string {
  const f = family(mode);
  return f === "anonymized" ? "anon" : f;
}

/** True redaction with black boxes for "redact"; the other modes draw their replacement text into the box. */
export function quickPdfStyle(mode: OutputMode): PdfExportStyle {
  return mode === "redact" ? "box" : "replacement";
}

/**
 * Options of the one-click download: the session's output mode, PDF true redaction, DOCX revisions accepted and
 * comments removed, metadata scrubbed (always, by the export service), no key file, no report, no text copies.
 * One document comes back as the bare file (bundle "auto"); "all" is always a .zip.
 */
export function quickExportOptions(
  docIds: string[],
  mode: OutputMode,
  kind: QuickDownloadPlan["kind"] = "single",
): ExportOptions {
  return {
    docIds,
    pdfStyle: quickPdfStyle(mode),
    docxAcceptRevisions: true,
    docxRemoveComments: true,
    includeText: false,
    includeKey: false,
    includeReport: false,
    bundle: kind === "single" ? "auto" : "zip",
    fileSuffix: quickFileSuffix(mode),
  };
}

/** Scanned pages (0-based) of a document that would be exported as they are. */
export function unredactedScans(d: Pick<DocumentRecord, "format" | "needsOcrPages" | "redactFullPages">): number[] {
  if (d.format !== "pdf") return [];
  const off = new Set(d.redactFullPages ?? []);
  return (d.needsOcrPages ?? []).filter((p) => !off.has(p));
}

/** Everything a one-click download of these (ready) documents would silently get wrong. */
export function quickIssues(docs: readonly QuickDoc[]): QuickIssue[] {
  const out: QuickIssue[] = [];
  for (const d of docs) {
    const pages = unredactedScans(d);
    if (pages.length) out.push({ kind: "scanned", docId: d.id, docName: d.name, pages });
    const suggested = d.stats?.suggested ?? 0;
    if (suggested > 0) out.push({ kind: "suggested", docId: d.id, docName: d.name, count: suggested });
    if (
      !pages.length &&
      !suggested &&
      (d.stats?.mentions ?? 0) === 0 &&
      !(d.redactFullPages ?? []).length &&
      !areaCount(d)
    ) {
      out.push({ kind: "nothing", docId: d.id, docName: d.name });
    }
  }
  return out;
}

/** Issues that one action can resolve (black out the scans, apply the suggestions). */
export function fixableIssues(issues: readonly QuickIssue[]): Array<Exclude<QuickIssue, { kind: "nothing" }>> {
  return issues.filter((i): i is Exclude<QuickIssue, { kind: "nothing" }> => i.kind !== "nothing");
}

/** Short summary of what needs a decision, e.g. "page 2 is a scan · 8 sensitive phrases only suggested". */
export function issueSummary(issues: readonly QuickIssue[]): string {
  const pages = issues.reduce((n, i) => n + (i.kind === "scanned" ? i.pages.length : 0), 0);
  const suggested = issues.reduce((n, i) => n + (i.kind === "suggested" ? i.count : 0), 0);
  const nothing = issues.filter((i) => i.kind === "nothing").length;
  const parts: string[] = [];
  if (pages) {
    const one = issues.find((i): i is Extract<QuickIssue, { kind: "scanned" }> => i.kind === "scanned");
    parts.push(
      pages === 1 && one
        ? `scanned page ${one.pages[0] + 1} not blacked out`
        : `${plural(pages, "scanned page")} not blacked out`,
    );
  }
  if (suggested) parts.push(`${plural(suggested, "sensitive phrase")} only suggested`);
  if (nothing)
    parts.push(
      nothing === 1 && issues.length === 1
        ? "nothing found to redact"
        : `nothing found in ${plural(nothing, "document")}`,
    );
  return parts.join(" · ");
}

/** What the ready button produces, per format and mode (no promises the export doesn't keep). */
export function readyHint(mode: OutputMode, docs: readonly QuickDoc[]): string {
  const pdf = docs.some((d) => d.format === "pdf");
  const docx = docs.some((d) => d.format === "docx");
  const parts: string[] = [];
  if (pdf)
    parts.push(
      mode === "redact" ? "PDF: black boxes, text removed for good" : "PDF: text removed, replacements drawn in",
    );
  if (docx)
    parts.push(
      mode === "redact" ? "Word: █ characters, comments and revisions removed" : "Word: comments and revisions removed",
    );
  const scans = docs.reduce(
    (n, d) =>
      n +
      (d.format === "pdf" ? (d.needsOcrPages ?? []).filter((p) => (d.redactFullPages ?? []).includes(p)).length : 0),
    0,
  );
  if (scans) parts.push(`${plural(scans, "scanned page")} blacked out`);
  const boxes = docs.reduce((n, d) => n + areaCount(d), 0);
  if (boxes) parts.push(`${plural(boxes, "box", "boxes")} blacked out`);
  parts.push("metadata scrubbed");
  return parts.join(" · ");
}

function singleLabel(mode: OutputMode): string {
  return `Download ${family(mode)}`;
}

/** What the quick-download button offers for the session's documents. */
export function quickDownloadPlan(docs: readonly QuickDoc[] | undefined, mode: OutputMode): QuickDownloadPlan {
  const list = docs ?? [];
  const finish = (plan: Omit<QuickDownloadPlan, "issues">, ready: readonly QuickDoc[]): QuickDownloadPlan => {
    if (plan.state !== "ready") return { ...plan, issues: [] };
    const issues = quickIssues(ready);
    if (!issues.length) return { ...plan, issues };
    const summary = issueSummary(issues);
    return {
      ...plan,
      state: "attention",
      issues,
      hint: `${summary.charAt(0).toUpperCase()}${summary.slice(1)} — you'll be asked before downloading`,
    };
  };
  if (list.length <= 1) {
    const d = list[0];
    const label = singleLabel(mode);
    if (!d) return finish({ kind: "single", state: "empty", label, docIds: [], hint: "Add a document first" }, []);
    if (d.status === "ready")
      return finish({ kind: "single", state: "ready", label, docIds: [d.id], hint: readyHint(mode, [d]) }, [d]);
    if (BUSY.has(d.status))
      return finish(
        { kind: "single", state: "processing", label, docIds: [], hint: "Available when processing finishes" },
        [],
      );
    return finish(
      {
        kind: "single",
        state: "failed",
        label,
        docIds: [],
        hint: d.status === "error" ? "Processing failed for this document" : "Processing was cancelled",
      },
      [],
    );
  }
  const ready = list.filter((d) => d.status === "ready");
  const label = "Download all (.zip)";
  if (list.some((d) => BUSY.has(d.status)))
    return finish(
      { kind: "all", state: "processing", label, docIds: [], hint: "Available when every document is processed" },
      [],
    );
  if (!ready.length)
    return finish({ kind: "all", state: "failed", label, docIds: [], hint: "No document could be processed" }, []);
  const skipped = list.length - ready.length;
  const what = skipped
    ? `${ready.length} of ${list.length} documents in one .zip (${skipped} failed)`
    : `All ${ready.length} documents in one .zip`;
  return finish(
    { kind: "all", state: "ready", label, docIds: ready.map((d) => d.id), hint: `${what} · ${readyHint(mode, ready)}` },
    ready,
  );
}

// ------------------------------------------------------------------------------------------------ result

/**
 * Export warnings that only describe what was done (src/core/ingest/export.ts): full pages blacked out (counted
 * separately), overlapping replacements merged, replacements over layout characters only. Anything else (a
 * replacement that could not be located, a DOCX structure problem, …) makes the result a warning.
 */
const INFORMATIONAL_WARNING =
  /were blacked out entirely|overlapping replacement\(s\) were merged|covered only layout characters/i;

export function isInformationalWarning(w: string): boolean {
  return INFORMATIONAL_WARNING.test(w);
}

export interface QuickResult {
  tone: "success" | "warning" | "danger";
  title: string;
  description: string;
  /** Lines for the alert strip under the top bar (warning / danger only). */
  alert?: { title: string; body: string };
}

/** What a passed leak self-check found nothing of: replaced values, text under boxes, or both. */
export function selfCheckPassed(replaced: boolean, boxed: boolean): string {
  if (!boxed) return "none of the replaced values can be found";
  return replaced
    ? "none of the replaced values and no text under the boxes can be found"
    : "no text can be found under the boxes";
}

/**
 * The message after a quick download. Never "passed" alone when something was kept on purpose (scans, suggestions
 * the user chose to keep), when nothing was replaced, or when the export reported warnings.
 * `kept`: the issues the user chose to download anyway.
 */
export function quickResult(
  summary: Pick<ExportSummary, "fileName" | "documents">,
  kept: readonly QuickIssue[],
  blackedOutPages = 0,
): QuickResult {
  const ok = summary.documents.filter((d) => d.ok);
  const failed = summary.documents.length - ok.length;
  const leaked = ok.reduce((n, d) => n + d.leaked, 0);
  const file = ok.length > 1 ? "files" : "file";
  // A leak is a replaced value found again or text still readable under a box: with boxes the count can be either.
  const boxed = ok.some((d) => d.areas);
  if (leaked > 0) {
    const docs = ok.filter((d) => d.leaked > 0).length;
    const what = plural(leaked, boxed ? "leak" : "original value");
    return {
      tone: "danger",
      title: `Self-check: ${what} still in ${summary.fileName}`,
      description: "Don't share it yet. Review the document, or export with “Rasterized pages”.",
      alert: {
        title: `Self-check found ${what} in ${summary.fileName}.`,
        body: `Don't share it yet: review ${docs > 1 ? `the ${docs} affected documents` : "the document"} or export with “Rasterized pages”.`,
      },
    };
  }
  const notes: string[] = [];
  const keptPages = kept.reduce((n, i) => n + (i.kind === "scanned" ? i.pages.length : 0), 0);
  const keptSuggested = kept.reduce((n, i) => n + (i.kind === "suggested" ? i.count : 0), 0);
  const replaced = ok.reduce((n, d) => n + (d.replaced ?? 0), 0);
  const boxes = ok.reduce((n, d) => n + (d.areas ?? 0), 0);
  const nothing = ok.filter((d) => (d.replaced ?? 0) === 0 && !d.areas).length;
  if (keptPages) {
    const one = kept.find((i): i is Extract<QuickIssue, { kind: "scanned" }> => i.kind === "scanned");
    const of = one && summary.documents.length > 1 ? ` of ${one.docName}` : "";
    notes.push(
      keptPages === 1 && one
        ? `Scanned page ${formatPageList(one.pages)}${of} was kept as is (not checked, not redacted).`
        : `${plural(keptPages, "scanned page")} kept as is (not checked, not redacted).`,
    );
  }
  if (keptSuggested)
    notes.push(`${plural(keptSuggested, "suggested sensitive phrase")} (health, criminal record) kept.`);
  if (nothing && !blackedOutPages)
    notes.push(
      ok.length === 1
        ? "Nothing was found to redact: only the metadata was removed."
        : `Nothing was found to redact in ${plural(nothing, "document")}.`,
    );
  const warnings = [...new Set(ok.flatMap((d) => d.warnings))].filter((w) => !isInformationalWarning(w));
  const tail = [
    blackedOutPages ? `${plural(blackedOutPages, "scanned page")} blacked out.` : "",
    boxes ? `${plural(boxes, "box", "boxes")} blacked out.` : "",
    failed ? `${plural(failed, "document")} failed.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  if (notes.length || warnings.length) {
    const body = [...notes, ...warnings.slice(0, 3)].join(" ");
    return {
      tone: "warning",
      title:
        replaced || blackedOutPages || boxes
          ? `Downloaded ${summary.fileName} — check before sharing`
          : `Downloaded ${summary.fileName} — nothing redacted`,
      description: [body, tail].filter(Boolean).join(" "),
      alert: notes.length
        ? { title: `Not everything in ${summary.fileName} is redacted.`, body: notes.join(" ") }
        : undefined,
    };
  }
  return {
    tone: "success",
    title: `Downloaded ${summary.fileName}`,
    description: [`Leak self-check passed: ${selfCheckPassed(replaced > 0, boxed)} in the ${file}.`, tail]
      .filter(Boolean)
      .join(" "),
  };
}
