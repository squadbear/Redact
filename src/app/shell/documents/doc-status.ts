// Pure helpers for document status display (unit-tested).
import type { DocStatus, DocumentRecord, JobProgress } from "@/services";

export const PROCESSING: ReadonlySet<DocStatus> = new Set<DocStatus>([
  "queued",
  "extracting",
  "detecting",
  "resolving",
]);

export function isProcessing(status: DocStatus): boolean {
  return PROCESSING.has(status);
}

export const STATUS_TEXT: Record<DocStatus, string> = {
  queued: "Queued",
  extracting: "Extracting text",
  detecting: "Detecting",
  resolving: "Linking entities",
  ready: "Ready",
  error: "Failed",
  cancelled: "Cancelled",
};

/** 0..1 progress of one document, preferring live job progress over the persisted record. */
export function docProgress(doc: Pick<DocumentRecord, "status" | "progress">, job?: JobProgress): number | undefined {
  const p = job && job.total > 0 ? { done: job.done, total: job.total } : doc.progress;
  if (!p || !(p.total > 0)) return undefined;
  return Math.max(0, Math.min(1, p.done / p.total));
}

export interface CollectionSummary {
  documents: number;
  pages: number;
  mentions: number;
  processing: number;
  failed: number;
  /** Remaining seconds summed over documents with a live ETA (undefined when none). */
  etaSeconds?: number;
  /** Overall progress over processing documents (0..1), undefined when nothing is processing. */
  progress?: number;
}

export function summarize(
  docs: readonly DocumentRecord[],
  jobs: Readonly<Record<string, JobProgress>>,
): CollectionSummary {
  let pages = 0,
    mentions = 0,
    processing = 0,
    failed = 0,
    eta = 0,
    hasEta = false,
    done = 0,
    total = 0;
  for (const d of docs) {
    pages += d.pageCount ?? 0;
    mentions += d.stats?.mentions ?? 0;
    if (d.status === "error") failed++;
    if (!isProcessing(d.status)) continue;
    processing++;
    const job = jobs[d.id];
    if (job?.etaSeconds !== undefined && Number.isFinite(job.etaSeconds)) {
      eta += job.etaSeconds;
      hasEta = true;
    }
    const p = docProgress(d, job);
    done += p ?? 0;
    total += 1;
  }
  return {
    documents: docs.length,
    pages,
    mentions,
    processing,
    failed,
    etaSeconds: hasEta ? eta : undefined,
    progress: total ? done / total : undefined,
  };
}
