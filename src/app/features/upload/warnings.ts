// Pure: which warnings a freshly ingested document deserves (unit-tested; no services import).

import { formatDuration, formatPageList, plural } from "@/app/lib/format";
import { LIMITS } from "@/config/limits";
import type { Backend, DocumentRecord } from "@/services/contracts";

export interface IngestWarning {
  kind: "long" | "ocr";
  title: string;
  description: string;
}

/** Collection-level warning once the total page count passes LIMITS.warnProjectPages. */
export function collectionWarning(totalPages: number): IngestWarning | undefined {
  if (totalPages <= LIMITS.warnProjectPages) return undefined;
  return {
    kind: "long",
    title: `This collection has ${plural(totalPages, "page")}`,
    description: `Above ~${LIMITS.warnProjectPages.toLocaleString("en-US")} pages the browser's storage and memory get tight. Consider splitting the work into several collections.`,
  };
}

export function ingestWarningsFor(
  doc: Pick<DocumentRecord, "name" | "pageCount" | "needsOcrPages" | "redactFullPages">,
  backend: Backend,
): IngestWarning[] {
  const out: IngestWarning[] = [];
  const pages = doc.pageCount ?? 0;
  const threshold = backend === "webgpu" ? LIMITS.warnPagesWebGpu : LIMITS.warnPagesWasm;
  if (pages > threshold) {
    const pps = backend === "webgpu" ? LIMITS.pagesPerSecondWebGpu : LIMITS.pagesPerSecondWasm;
    out.push({
      kind: "long",
      title: `“${doc.name}” is long (${plural(pages, "page")})`,
      description: `Detection may take about ${formatDuration(pages / pps)} on ${backend === "webgpu" ? "WebGPU" : "CPU (WASM)"}. You can keep working meanwhile.`,
    });
  }
  const ocr = doc.needsOcrPages ?? [];
  if (ocr.length) {
    const one = ocr.length === 1;
    // Incognito redact sessions black scans out by default (pipeline): say so instead of asking for it.
    const blackedOut = ocr.every((p) => (doc.redactFullPages ?? []).includes(p));
    out.push({
      kind: "ocr",
      title: `“${doc.name}”: ${plural(ocr.length, "page")} without a text layer`,
      description: blackedOut
        ? `Scanned page${one ? "" : "s"} ${formatPageList(ocr)} can't be analysed, so ${one ? "it is" : "they are"} blacked out on export. Switch that off above the viewer if ${one ? "it holds" : "they hold"} nothing personal.`
        : `Scanned page${one ? "" : "s"} ${formatPageList(ocr)} can't be analysed. Black ${one ? "it" : "them"} out on export or OCR the file first.`,
    });
  }
  return out;
}
