// Post-ingest warnings for documents added in this session: long processing time and scanned pages.
import { useEffect } from "react";
import { hasWebGpu } from "@/app/lib/model";
import { toast } from "@/app/ui";
import { type Backend, type DocumentRecord, type ModelState, useDocuments, useModelState } from "@/services";
import { pendingIngestChecks } from "./add-files";
import { collectionWarning, ingestWarningsFor } from "./warnings";

/** Collections already warned about their size in this page session. */
const warnedCollections = new Set<string>();

const PAST_EXTRACT = new Set<DocumentRecord["status"]>(["detecting", "resolving", "ready"]);

/** Watches documents added in this session and toasts warnings once their page count is known. */
export function useIngestWarnings(projectId: string | undefined): void {
  const docs = useDocuments(projectId);
  const model: ModelState = useModelState();
  useEffect(() => {
    if (!docs || pendingIngestChecks.size === 0) return;
    const backend: Backend = model.info?.backend ?? (hasWebGpu() ? "webgpu" : "wasm");
    for (const d of docs) {
      if (!pendingIngestChecks.has(d.id)) continue;
      if (d.status === "error" || d.status === "cancelled") {
        pendingIngestChecks.delete(d.id);
        continue;
      }
      if (!PAST_EXTRACT.has(d.status) || d.pageCount === undefined) continue;
      pendingIngestChecks.delete(d.id);
      for (const w of ingestWarningsFor(d, backend))
        toast.warning(w.title, { description: w.description, duration: 12_000 });
      const big =
        projectId && !warnedCollections.has(projectId)
          ? collectionWarning(docs.reduce((n, x) => n + (x.pageCount ?? 0), 0))
          : undefined;
      if (big && projectId) {
        warnedCollections.add(projectId);
        toast.warning(big.title, { description: big.description, duration: 15_000 });
      }
    }
  }, [docs, model.info?.backend, projectId]);
}
