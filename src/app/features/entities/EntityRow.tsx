// One entity row: canonical form, label, counts, replacement, ignore toggle, review badge.

import { AlertTriangle, ChevronRight, Eye, EyeOff } from "lucide-react";
import { type MouseEvent, memo } from "react";
import { formatCount } from "@/app/lib/format";
import { Badge, Checkbox, cn, IconButton, LabelChip, Tooltip } from "@/app/ui";
import { type EntityRecord, services } from "@/services";
import { run } from "../viewer/actions";

export interface EntityRowProps {
  entity: EntityRecord;
  preview: string | null;
  expanded: boolean;
  checked: boolean;
  onToggleCheck(id: string, shift: boolean): void;
  onOpen(id: string): void;
}

export const EntityRow = memo(function EntityRow({
  entity: e,
  preview,
  expanded,
  checked,
  onToggleCheck,
  onOpen,
}: EntityRowProps) {
  const click = (ev: MouseEvent) => {
    if (ev.shiftKey || ev.metaKey || ev.ctrlKey) {
      ev.preventDefault();
      onToggleCheck(e.id, ev.shiftKey);
      return;
    }
    onOpen(e.id);
  };
  return (
    <div
      role="button"
      tabIndex={0}
      aria-expanded={expanded}
      data-entity={e.id}
      onClick={click}
      onKeyDown={(ev) => {
        if (ev.key === "Enter" && ev.target === ev.currentTarget) onOpen(e.id);
      }}
      className={cn(
        "group flex items-start gap-2 rounded-md px-2 py-1.5 outline-none hover:bg-subtle focus-visible:ring-2 focus-visible:ring-accent/40",
        expanded && "bg-subtle",
        checked && "bg-accent/8",
        e.ignored && "opacity-60",
      )}
    >
      <span className="pt-0.5" onClick={(ev) => ev.stopPropagation()}>
        <Checkbox
          checked={checked}
          onCheckedChange={() => onToggleCheck(e.id, false)}
          onClick={(ev) => {
            if (ev.shiftKey) {
              ev.preventDefault();
              onToggleCheck(e.id, true);
            }
          }}
          aria-label={`Select ${e.canonical}`}
          className={cn(
            "opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100",
            checked && "opacity-100",
          )}
        />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <ChevronRight className={cn("size-3 shrink-0 text-muted transition-transform", expanded && "rotate-90")} />
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-[13px] font-medium",
              e.ignored && "line-through decoration-muted",
            )}
            title={e.canonical}
          >
            {e.canonical}
          </span>
          {e.needsReview && (
            <Tooltip content={e.reviewReasons?.length ? e.reviewReasons.join("; ") : "Needs review"}>
              <span className="inline-flex">
                <Badge variant="warn" className="px-1">
                  <AlertTriangle />
                </Badge>
              </span>
            </Tooltip>
          )}
          <span
            className="shrink-0 text-[11px] tnum text-muted"
            title={`${e.mentionCount} mentions in ${e.docCount} documents`}
          >
            {formatCount(e.mentionCount)}×{e.docCount > 1 ? ` · ${formatCount(e.docCount)} docs` : ""}
          </span>
        </div>
        <div className="mt-1 flex items-center gap-1.5 pl-[18px]">
          <LabelChip label={e.label} size="xs" />
          {preview === null ? (
            <span className="truncate text-[11px] italic text-muted">kept</span>
          ) : (
            <>
              <span className="text-[11px] text-muted">→</span>
              <span className="min-w-0 truncate font-mono text-[11px] text-muted" data-testid="replacement">
                {preview}
              </span>
            </>
          )}
          <span onClick={(ev) => ev.stopPropagation()} className="ml-auto flex shrink-0 items-center">
            <IconButton
              size="icon-sm"
              label={e.ignored ? "Not PII — kept everywhere. Click to mask again" : "Mark as not PII (keep everywhere)"}
              icon={e.ignored ? <EyeOff /> : <Eye />}
              className={cn("size-6", !e.ignored && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}
              onClick={() => void run(() => services.setEntityIgnored(e.id, !e.ignored))}
            />
          </span>
        </div>
      </div>
    </div>
  );
});
