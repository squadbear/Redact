import { Command } from "cmdk";
import { Check, ChevronDown } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "@/app/lib/cn";
import { GROUP_INFO, LABEL_INFO, LABELS_BY_GROUP, labelColorClass, labelMatches } from "@/app/lib/labels";
import type { PiiLabel } from "@/core/types";
import { LabelChip } from "./label-chip";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

export interface LabelCommandListProps {
  value?: PiiLabel;
  onSelect(label: PiiLabel): void;
  /** Restrict to these labels (e.g. the enabled ones). Default: all 37. */
  labels?: readonly PiiLabel[];
  autoFocus?: boolean;
  placeholder?: string;
  className?: string;
}

/** Searchable list of labels grouped by LabelGroup. Usable inline (toolbars, menus) or inside <LabelPicker/>. */
export function LabelCommandList({
  value,
  onSelect,
  labels,
  autoFocus = true,
  placeholder = "Search labels…",
  className,
}: LabelCommandListProps) {
  const allowed = labels ? new Set(labels) : undefined;
  return (
    <Command
      label="PII labels"
      className={cn("flex flex-col", className)}
      filter={(itemValue, search) => (labelMatches(itemValue as PiiLabel, search) ? 1 : 0)}
      defaultValue={value}
    >
      <div className="border-b border-border px-1 pb-1">
        <Command.Input
          autoFocus={autoFocus}
          placeholder={placeholder}
          className="h-8 w-full bg-transparent px-2 text-[13px] text-text outline-none placeholder:text-muted"
        />
      </div>
      <Command.List className="max-h-[min(360px,var(--radix-popover-content-available-height,360px))] overflow-y-auto overscroll-contain p-1">
        <Command.Empty className="px-2 py-6 text-center text-[13px] text-muted">No matching label.</Command.Empty>
        {LABELS_BY_GROUP.map(({ group, labels: groupLabels }) => {
          const items = allowed ? groupLabels.filter((l) => allowed.has(l)) : groupLabels;
          if (!items.length) return null;
          return (
            <Command.Group
              key={group}
              heading={GROUP_INFO[group].name}
              className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wide [&_[cmdk-group-heading]]:text-muted"
            >
              {items.map((l) => (
                <Command.Item
                  key={l}
                  value={l}
                  onSelect={() => onSelect(l)}
                  className="group flex h-8 cursor-default select-none items-center gap-2 rounded-md px-2 text-[13px] outline-none data-[selected=true]:bg-subtle"
                >
                  <span aria-hidden className={cn("size-2 shrink-0 rounded-full", labelColorClass(l).dot)} />
                  <span className="min-w-0 flex-1 truncate">{LABEL_INFO[l].name}</span>
                  <span className="hidden font-mono text-[10.5px] text-muted group-data-[selected=true]:inline">
                    {l}
                  </span>
                  {value === l && <Check className="size-3.5 shrink-0 text-accent" />}
                </Command.Item>
              ))}
            </Command.Group>
          );
        })}
      </Command.List>
    </Command>
  );
}

export interface LabelPickerProps {
  value?: PiiLabel;
  onSelect(label: PiiLabel): void;
  labels?: readonly PiiLabel[];
  /** Custom trigger (rendered asChild). Default: the current label chip with a chevron. */
  children?: ReactNode;
  open?: boolean;
  onOpenChange?(open: boolean): void;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  disabled?: boolean;
  placeholder?: string;
}

/** Popover label chooser. Closes after a selection. */
export function LabelPicker({
  value,
  onSelect,
  labels,
  children,
  open: openProp,
  onOpenChange,
  side = "bottom",
  align = "start",
  disabled,
  placeholder = "Choose label",
}: LabelPickerProps) {
  const [openState, setOpenState] = useState(false);
  const open = openProp ?? openState;
  const setOpen = (o: boolean) => {
    setOpenState(o);
    onOpenChange?.(o);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        {children ?? (
          <button
            type="button"
            className="focus-ring inline-flex h-7 min-w-0 items-center gap-1.5 rounded-md border border-border bg-panel px-1.5 text-xs shadow-raised hover:border-border-strong disabled:opacity-45"
          >
            {value ? <LabelChip label={value} plain /> : <span className="px-1 text-muted">{placeholder}</span>}
            <ChevronDown className="size-3.5 shrink-0 text-muted" />
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent side={side} align={align} className="w-64 p-1" onClick={(e) => e.stopPropagation()}>
        <LabelCommandList
          value={value}
          labels={labels}
          onSelect={(l) => {
            onSelect(l);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
