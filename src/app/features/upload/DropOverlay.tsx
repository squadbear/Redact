import { FileUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/app/lib/cn";
import { formatBytes } from "@/app/lib/format";
import { PRIVACY_CLAIM } from "@/config/brand";
import { LIMITS } from "@/config/limits";
import { addFilesWithFeedback } from "./add-files";

function hasFiles(e: DragEvent): boolean {
  const data = e.dataTransfer;
  return (
    !!data &&
    (Array.from(data.types).includes("Files") ||
      Array.from(data.items ?? []).some((item) => item.kind === "file") ||
      data.files.length > 0)
  );
}

/** Window-level drag & drop target: shows an overlay while files are dragged over the app. */
export function DropOverlay({ disabled, onFiles }: { disabled?: boolean; onFiles?(files: File[]): void }) {
  const [active, setActive] = useState(false);
  const depth = useRef(0);
  const add = useRef(onFiles);
  add.current = onFiles;

  useEffect(() => {
    if (disabled) {
      // Keep file drops with the restore dialog. Its file input handles a drop natively.
      const guard = (e: DragEvent) => {
        if (!hasFiles(e) || (e.target instanceof HTMLInputElement && e.target.type === "file")) return;
        e.preventDefault();
      };
      window.addEventListener("dragover", guard);
      window.addEventListener("drop", guard);
      return () => {
        window.removeEventListener("dragover", guard);
        window.removeEventListener("drop", guard);
      };
    }
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current++;
      setActive(true);
    };
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setActive(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth.current = 0;
      setActive(false);
      if (e.target instanceof HTMLInputElement && e.target.type === "file") return;
      e.preventDefault();
      const data = e.dataTransfer!;
      // Copy the File handles while the OS drag data store is still accessible.
      const files = data.files.length
        ? Array.from(data.files)
        : Array.from(data.items ?? []).flatMap((item) => {
            const file = item.kind === "file" ? item.getAsFile() : null;
            return file ? [file] : [];
          });
      if (add.current) add.current(files);
      else void addFilesWithFeedback(files);
    };
    const reset = () => {
      depth.current = 0;
      setActive(false);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    window.addEventListener("blur", reset);
    return () => {
      reset();
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
      window.removeEventListener("blur", reset);
    };
  }, [disabled]);

  return (
    <div
      aria-hidden={!active}
      className={cn(
        "pointer-events-none fixed inset-0 z-[90] grid place-items-center bg-bg/70 p-6 backdrop-blur-sm transition-opacity duration-150",
        active ? "opacity-100" : "opacity-0",
      )}
    >
      <div className="flex w-full max-w-lg flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-accent/60 bg-panel/90 px-8 py-12 text-center shadow-popover">
        <div className="grid size-12 place-items-center rounded-xl bg-accent/10 text-accent">
          <FileUp className="size-6" />
        </div>
        <p className="text-base font-semibold">Drop to add documents</p>
        <p className="text-[13px] text-muted">
          PDF up to {formatBytes(LIMITS.maxPdfBytes, 0)} · DOCX up to {formatBytes(LIMITS.maxDocxBytes, 0)} ·{" "}
          {LIMITS.maxPagesPerDocument} pages per document
        </p>
        <p className="text-xs text-muted">
          {onFiles ? "Your files stay on this computer." : `${PRIVACY_CLAIM.title}. ${PRIVACY_CLAIM.detail}`}
        </p>
      </div>
    </div>
  );
}
