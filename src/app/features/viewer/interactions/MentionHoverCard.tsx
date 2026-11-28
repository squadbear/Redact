// One shared hover card for all marks/boxes (event delegation in DocumentViewer): no per-mention tooltip instances,
// so 20k highlights cost nothing until hovered.

import { ArrowRight } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatCount } from "@/app/lib/format";
import { LabelChip } from "@/app/ui";
import { type DocReplacement, type MentionRecord, useEntity } from "@/services";
import { linkReasonText, STATUS_TEXT, sourceText } from "../describe";

export interface HoverTarget {
  id: string;
  el: Element;
}

export function MentionHoverCard({
  target,
  mention,
  replacement,
  preview,
}: {
  target: HoverTarget | null;
  mention?: MentionRecord;
  replacement?: DocReplacement;
  preview: boolean;
}) {
  const entity = useEntity(mention?.entityId);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!target || !ref.current) {
      setPos(null);
      return;
    }
    const r = target.el.getBoundingClientRect();
    const card = ref.current.getBoundingClientRect();
    const vw = window.innerWidth,
      vh = window.innerHeight;
    let top = r.top - card.height - 8;
    if (top < 8) top = Math.min(vh - card.height - 8, r.bottom + 8);
    const left = Math.max(8, Math.min(vw - card.width - 8, r.left));
    setPos({ left, top });
  }, [target, mention, entity]);

  if (!target || !mention) return null;
  const link = linkReasonText(mention.linkReason, mention.linkConfidence);
  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      className="pointer-events-none fixed z-[65] w-max max-w-[320px] animate-fade-in rounded-lg border border-border bg-elevated px-3 py-2 text-xs leading-snug text-text shadow-popover"
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
    >
      <div className="flex items-center gap-2">
        <LabelChip label={mention.label} size="xs" />
        <span className="text-muted">{STATUS_TEXT[mention.status]}</span>
      </div>
      {entity && (
        <div className="mt-1.5 flex items-baseline gap-1.5">
          <span className="truncate font-medium">{entity.canonical}</span>
          <span className="shrink-0 text-muted tnum">
            {formatCount(entity.mentionCount)}× · {formatCount(entity.docCount)} doc{entity.docCount === 1 ? "" : "s"}
          </span>
        </div>
      )}
      <div className="mt-1 text-muted">{sourceText(mention.source, mention.score)}</div>
      {link && <div className="text-muted">{link}</div>}
      {mention.review && <div className="mt-1 text-warn">{mention.review}</div>}
      {preview && replacement && (
        <div className="mt-1.5 flex items-center gap-1.5 border-t border-border pt-1.5">
          <span className="truncate text-muted line-through decoration-muted/60">{mention.text}</span>
          <ArrowRight className="size-3 shrink-0 text-muted" />
          <span className="truncate font-mono text-[11px]">
            {replacement.mode === "keep" ? "kept" : replacement.replacement}
          </span>
        </div>
      )}
      <div className="mt-1.5 text-[10.5px] text-muted/80">Click for actions</div>
    </div>,
    document.body,
  );
}
