// Floating toolbar for a text selection (PDF geometry selection or DOM selection): mark it with a label, or search
// the whole collection for more occurrences.

import { ChevronDown, Highlighter, SearchCheck, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { labelName } from "@/app/lib/labels";
import { APP_EVENTS, emitAppEvent, isTypingTarget } from "@/app/lib/platform";
import { useUi } from "@/app/state/ui";
import {
  Button,
  IconButton,
  Kbd,
  LabelChip,
  LabelPicker,
  Popover,
  PopoverAnchor,
  PopoverContent,
  Tooltip,
} from "@/app/ui";
import type { PiiLabel } from "@/core/types";
import { services } from "@/services";
import { suggestMode } from "../../search/model";
import { run } from "../actions";
import type { Measurable, ViewerSelection } from "../types";

export function SelectionToolbar({
  docId,
  selection,
  quickLabels,
  onDone,
}: {
  docId: string;
  selection: ViewerSelection | null;
  quickLabels: readonly PiiLabel[];
  onDone(): void;
}) {
  const anchorRef = useRef<Measurable | null>(null);
  anchorRef.current = selection?.anchor ?? null;
  // Keeps the label readable while the popover animates out after the selection was cleared.
  const lastText = useRef("");
  if (selection) lastText.current = selection.text;
  const [busy, setBusy] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const prefillSearch = useUi((s) => s.prefillSearch);

  const mark = async (label: PiiLabel) => {
    if (!selection) return;
    setBusy(true);
    const r = await run(
      () => services.markText({ docId, start: selection.start, end: selection.end, label, source: "manual" }),
      { success: `Marked as ${labelName(label)}` },
    );
    setBusy(false);
    if (r.ok) onDone();
  };
  const findAll = (label?: PiiLabel) => {
    if (!selection) return;
    prefillSearch({ query: selection.text.trim(), mode: suggestMode(selection.text, label), label, scope: "project" });
    emitAppEvent(APP_EVENTS.focusSearch);
    onDone();
  };

  // 1-4: quick labels while a selection is open.
  const markRef = useRef(mark);
  markRef.current = mark;
  useEffect(() => {
    if (!selection) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      // Copy: PDF selections live on the geometry layer (no DOM text), so the browser can't copy them itself.
      if ((e.metaKey || e.ctrlKey) && e.key === "c" && window.getSelection()?.isCollapsed !== false) {
        void navigator.clipboard?.writeText(selection.text).catch(() => undefined);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const n = Number(e.key);
      if (n >= 1 && n <= quickLabels.length) {
        e.preventDefault();
        void markRef.current(quickLabels[n - 1]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection, quickLabels]);

  return (
    <Popover
      open={!!selection}
      onOpenChange={(o) => {
        if (!o && !pickerOpen) onDone();
      }}
    >
      <PopoverAnchor virtualRef={anchorRef} />
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={8}
        className="w-auto max-w-[min(520px,calc(100vw-24px))] p-1.5"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => {
          if (pickerOpen) e.preventDefault();
        }}
        data-testid="selection-toolbar"
      >
        <div className="flex items-center gap-1 pb-1">
          <span className="min-w-0 flex-1 truncate px-1 text-xs text-muted" title={lastText.current}>
            Mark <span className="font-medium text-text">“{lastText.current}”</span> as
          </span>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-[11px]"
            onClick={() => findAll()}
            title="Search all documents for this text and mark the hits"
          >
            <SearchCheck /> All occurrences…
          </Button>
          <IconButton
            size="icon-sm"
            className="size-6"
            label="Close"
            shortcut={<Kbd>Esc</Kbd>}
            icon={<X />}
            onClick={onDone}
          />
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {quickLabels.map((l, i) => (
            <Tooltip
              key={l}
              content={
                <span className="flex items-center gap-2">
                  {labelName(l)} <Kbd>{i + 1}</Kbd>
                </span>
              }
            >
              <button
                type="button"
                disabled={busy}
                onClick={() => void mark(l)}
                className="focus-ring rounded-md hover:brightness-95 disabled:opacity-45 dark:hover:brightness-125"
                data-quick-label={l}
              >
                <LabelChip label={l} size="md" />
              </button>
            </Tooltip>
          ))}
          <LabelPicker
            onSelect={(l) => void mark(l)}
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            side="bottom"
            align="start"
          >
            <Button size="sm" variant="secondary" disabled={busy}>
              <Highlighter /> Other… <ChevronDown />
            </Button>
          </LabelPicker>
        </div>
      </PopoverContent>
    </Popover>
  );
}
