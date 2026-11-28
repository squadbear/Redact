import { FileUp } from "lucide-react";
import { type DragEvent, type ReactNode, useState } from "react";
import { openFilePicker } from "@/app/features/upload";
import { cn } from "@/app/lib/cn";
import { formatBytes, formatInt } from "@/app/lib/format";
import { openIncognito } from "@/app/lib/incognito";
import { useUi } from "@/app/state/ui";
import { Button, Kbd } from "@/app/ui";
import { BRAND, MODEL_CREDIT } from "@/config/brand";
import { LIMITS } from "@/config/limits";

/** Big file dropzone shared by the collection and incognito empty states. */
export function Dropzone({ title = "Drop PDF, DOCX, text or Markdown files" }: { title?: string }) {
  const [over, setOver] = useState(false);
  const onDrop = (e: DragEvent) => {
    // The window-level DropOverlay handles the drop; this only drives the hover style.
    e.preventDefault();
    setOver(false);
  };
  return (
    <button
      type="button"
      onClick={openFilePicker}
      onDragEnter={() => setOver(true)}
      onDragLeave={() => setOver(false)}
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
      className={cn(
        "focus-ring group flex flex-col items-center gap-4 rounded-2xl border-2 border-dashed px-6 py-11 text-center transition-colors duration-150",
        over
          ? "border-accent bg-accent/5"
          : "border-border-strong bg-panel hover:border-accent/50 hover:bg-accent/[0.03]",
      )}
    >
      <span
        className={cn(
          "grid size-12 place-items-center rounded-xl transition-colors",
          over ? "bg-accent text-accent-fg" : "bg-accent/10 text-accent",
        )}
      >
        <FileUp className="size-6" />
      </span>
      <span className="text-[15px] font-semibold">{title}</span>
      <span className="flex items-center gap-2 text-[13px] text-muted">
        <Button asChild variant="primary" size="md">
          <span>Choose files</span>
        </Button>
        <span className="hidden items-center gap-1 sm:inline-flex">
          or press <Kbd keys={["Mod", "O"]} />
        </span>
      </span>
      <span className="tnum text-xs text-muted/90">
        Up to {formatInt(LIMITS.maxPagesPerDocument)} pages · PDF ≤ {formatBytes(LIMITS.maxPdfBytes, 0)} · DOCX ≤{" "}
        {formatBytes(LIMITS.maxDocxBytes, 0)}
      </span>
    </button>
  );
}

/** First-run / empty-collection screen: what the app does in one sentence, and the dropzone. */
export function Onboarding() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col justify-center gap-6 px-6 py-8">
        <header className="flex flex-col gap-2">
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-balance">
            Redact personal data from PDF and Word documents
          </h1>
          <p className="text-[14px] leading-relaxed text-muted text-pretty">
            Names, IDs, addresses and contact details (PII) are replaced with consistent placeholders before you share
            files or give them to ChatGPT, Claude or another AI assistant.
          </p>
        </header>

        <div className="flex flex-col gap-2.5">
          <Dropzone />
          <DropzoneCaption>
            One file only?
            <button
              type="button"
              onClick={openIncognito}
              className="focus-ring rounded font-medium text-accent underline-offset-2 hover:underline"
            >
              Open an incognito tab
            </button>
          </DropzoneCaption>
        </div>

        <Credits />
      </div>
    </div>
  );
}

/** Line under the dropzone: the screen's own hint or setting. */
export function DropzoneCaption({ children }: { children: ReactNode }) {
  return <p className="flex flex-wrap items-center justify-center gap-x-1.5 text-[13px] text-muted">{children}</p>;
}

/** Who made what: shown under both start screens. The bards.ai credit stays visible on first load. */
export function Credits() {
  return (
    <footer className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-xs text-muted">
      <span>
        Built by <CreditLink href={BRAND.ownerUrl}>{BRAND.owner}</CreditLink>
      </span>
      <span>
        Detection model by <CreditLink href={MODEL_CREDIT.authorUrl}>{MODEL_CREDIT.author}</CreditLink>
      </span>
      <button
        type="button"
        onClick={() => useUi.getState().openSettings("about")}
        className="focus-ring rounded underline-offset-2 hover:text-text hover:underline"
      >
        Source and licences
      </button>
    </footer>
  );
}

function CreditLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="focus-ring rounded font-medium text-text underline-offset-2 hover:underline"
    >
      {children}
    </a>
  );
}
