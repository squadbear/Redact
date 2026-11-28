import { HardDrive } from "lucide-react";
import { useEffect } from "react";
import { cn } from "@/app/lib/cn";
import { formatBytes } from "@/app/lib/format";
import { usePolled } from "@/app/lib/hooks";
import { storageParts } from "@/app/lib/storage";
import { useUi } from "@/app/state/ui";
import { Tooltip } from "@/app/ui";
import {
  type ModelState,
  onStorageChanged,
  services,
  useDocuments,
  useModelState,
  useStorageBreakdown,
} from "@/services";

/** Compact storage usage (IndexedDB + caches). Hidden until the services layer can report it. */
export function StorageIndicator() {
  const projectId = useUi((s) => s.projectId);
  const openSettings = useUi((s) => s.openSettings);
  const docs = useDocuments(projectId);
  const model: ModelState = useModelState();
  const ready = docs?.filter((d) => d.status === "ready").length;
  const { value, refresh } = usePolled(() => services.storageEstimate(), 20_000, [docs?.length, ready, model.status]);
  // Deletes, cleared cache, removed model files (also of collections other than this one).
  useEffect(() => onStorageChanged(() => refresh()), [refresh]);
  if (!value) return null;
  const ratio = value.quota > 0 ? value.usage / value.quota : 0;
  return (
    <Tooltip content={<BreakdownTooltip usage={value.usage} />}>
      <button
        type="button"
        onClick={() => openSettings("storage")}
        aria-label={`Storage: ${formatBytes(value.usage)} used`}
        className={cn(
          "focus-ring tnum hidden h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 text-xs text-muted hover:bg-subtle hover:text-text lg:flex",
          ratio > 0.8 && "text-warn",
        )}
      >
        <HardDrive className="size-3.5" />
        {formatBytes(value.usage)}
      </button>
    </Tooltip>
  );
}

/** Mounted only while the tooltip is open, so the breakdown is measured on demand. */
function BreakdownTooltip({ usage }: { usage: number }) {
  const { value } = useStorageBreakdown();
  const rows: Array<[string, string]> = [
    ["Total", formatBytes(value?.usage ?? usage)],
    ...(value ? storageParts(value).map((p): [string, string] => [p.label, formatBytes(p.bytes)]) : []),
  ];
  return (
    <span className="tnum grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5" data-testid="storage-tooltip-breakdown">
      {rows.map(([label, size]) => (
        <span key={label} className="contents">
          <span className="text-muted">{label}</span>
          <span className="text-right">{size}</span>
        </span>
      ))}
      {!value && <span className="col-span-2 text-muted">Measuring…</span>}
    </span>
  );
}
