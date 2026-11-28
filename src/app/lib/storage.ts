// Storage breakdown presentation shared by Settings → Storage and the top-bar indicator (added for storage breakdown).
// Only the two parts the browser lets us know: model files (Cache Storage) and documents and results (IndexedDB).
import type { ModelFileGroup, StorageBreakdown } from "@/services";
import { formatBytes } from "./format";

export type StoragePartId = "model" | "documents";

export interface StoragePart {
  id: StoragePartId;
  label: string;
  bytes: number;
  /** Tailwind background class of the part's bar segment and legend swatch (tokens: light + dark). */
  swatch: string;
}

export const MODEL_KIND_LABEL: Record<ModelFileGroup["kind"], string> = {
  fp16: "GPU model (fp16)",
  q8: "CPU model (q8)",
  q4f16: "Low-memory GPU model (q4f16)",
  fp32: "Full-precision model (fp32)",
  tokenizer: "Tokenizer and config",
  other: "Other files",
};

/** The parts of the bar, in display order. */
export function storageParts(b: StorageBreakdown): StoragePart[] {
  return [
    { id: "model", label: "Model files", bytes: b.model.bytes, swatch: "bg-accent" },
    { id: "documents", label: "Documents and results", bytes: b.documents.bytes, swatch: "bg-pii-contact" },
  ];
}

/** Where the "Documents and results" figure comes from, in one sentence. */
export function documentsSource(b: StorageBreakdown): string {
  return b.documents.reported
    ? "Your collections and the detection cache, as the browser reports them."
    : "The total minus the model files. This browser does not report it separately.";
}

/**
 * Removed model files the browser still counts (an open tab still holds them), in two sentences; undefined when there
 * are none.
 */
export function releasedText(b: StorageBreakdown): string | undefined {
  const r = b.model.released;
  if (!r) return undefined;
  return `The browser still counts ${formatBytes(r)} of removed model files. It frees the space once no open tab uses them.`;
}

/** One sentence about persistence. */
export const PERSISTENCE_TEXT = {
  yes: "Storage is persistent.",
  no: "The browser may delete this data when the disk is nearly full.",
} as const;
