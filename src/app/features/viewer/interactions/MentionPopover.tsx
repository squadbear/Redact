// Click popover for a mention: change label, accept / reject (here or everywhere), link to another entity, split.

import { Command } from "cmdk";
import { ArrowLeft, Ban, Check, ChevronRight, Link2, ListFilter, RotateCcw, Scissors, ShieldOff } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { formatCount } from "@/app/lib/format";
import { labelName } from "@/app/lib/labels";
import { useUi } from "@/app/state/ui";
import { Badge, Button, cn, LabelChip, LabelPicker, Popover, PopoverAnchor, PopoverContent, Separator } from "@/app/ui";
import {
  type DocReplacement,
  type EntityRecord,
  type MentionRecord,
  services,
  useEntities,
  useEntity,
} from "@/services";
import { run } from "../actions";
import { linkReasonText, STATUS_TEXT, sourceText } from "../describe";
import type { Measurable } from "../types";

export interface PopoverTarget {
  id: string;
  anchor: Measurable;
}

export function MentionPopover({
  target,
  mention,
  replacement,
  projectId,
  onClose,
}: {
  target: PopoverTarget | null;
  mention?: MentionRecord;
  replacement?: DocReplacement;
  projectId: string;
  onClose(): void;
}) {
  const anchorRef = useRef<Measurable | null>(null);
  anchorRef.current = target?.anchor ?? null;
  const open = !!target && !!mention;
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <PopoverAnchor virtualRef={anchorRef} />
      <PopoverContent
        side="bottom"
        align="start"
        className="w-[320px] p-0"
        onOpenAutoFocus={(e) => e.preventDefault()}
        data-testid="mention-popover"
      >
        {mention && (
          <MentionCard
            key={mention.id}
            mention={mention}
            replacement={replacement}
            projectId={projectId}
            onClose={onClose}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

function MentionCard({
  mention: m,
  replacement,
  projectId,
  onClose,
}: {
  mention: MentionRecord;
  replacement?: DocReplacement;
  projectId: string;
  onClose(): void;
}) {
  const entity = useEntity(m.entityId);
  const [view, setView] = useState<"main" | "link">("main");
  const [busy, setBusy] = useState(false);
  const selectEntity = useUi((s) => s.selectEntity);
  const setPanel = useUi((s) => s.setPanel);
  const act = async <T,>(fn: () => Promise<T>, success?: string | ((v: T) => string | undefined), close = true) => {
    setBusy(true);
    const r = await run(fn, { success });
    setBusy(false);
    if (r.ok && close) onClose();
  };

  if (view === "link") {
    return <LinkView mention={m} projectId={projectId} onBack={() => setView("main")} onDone={onClose} />;
  }
  const rejected = m.status === "rejected";
  const link = linkReasonText(m.linkReason, m.linkConfidence);
  return (
    <div className="flex flex-col">
      <div className="flex items-start gap-2 px-3 pb-2 pt-3">
        <div className="min-w-0 flex-1">
          <p className="break-words text-[13px] font-medium leading-snug">“{m.text}”</p>
          <p className="mt-0.5 text-xs text-muted">
            {STATUS_TEXT[m.status]} · {sourceText(m.source, m.score)}
          </p>
        </div>
        <LabelPicker
          value={m.label}
          onSelect={(l) => {
            if (l !== m.label)
              void act(() => services.setMentionLabel(m.id, l), `Label changed to ${labelName(l)}`, false);
          }}
          align="end"
        />
      </div>
      {m.review && <p className="mx-3 mb-2 rounded-md bg-warn/10 px-2 py-1 text-xs text-warn">{m.review}</p>}

      {entity && (
        <button
          type="button"
          className="focus-ring mx-2 mb-2 flex items-center gap-2 rounded-md border border-border bg-subtle/60 px-2 py-1.5 text-left hover:bg-subtle"
          onClick={() => {
            selectEntity(entity.id);
            setPanel("entities");
            onClose();
          }}
          title="Show this entity in the Entities panel"
        >
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium">{entity.canonical}</div>
            <div className="truncate text-[11px] text-muted">
              {formatCount(entity.mentionCount)} mentions · {formatCount(entity.docCount)} docs
              {link ? ` · ${link}` : ""}
            </div>
          </div>
          {entity.ignored && <Badge>ignored</Badge>}
          <ChevronRight className="size-3.5 shrink-0 text-muted" />
        </button>
      )}

      <div className="mx-3 mb-2 flex items-center gap-2 text-xs">
        <span className="shrink-0 text-muted">Output</span>
        <span
          className="min-w-0 flex-1 truncate rounded bg-subtle px-1.5 py-0.5 text-right font-mono text-[11px]"
          data-testid="mention-replacement"
        >
          {rejected
            ? m.text
            : replacement
              ? replacement.mode === "keep"
                ? `${m.text} (kept)`
                : replacement.replacement
              : entity?.pseudonym || "—"}
        </span>
      </div>

      <Separator />
      <div className="grid grid-cols-2 gap-1 p-2">
        {rejected ? (
          <Button
            size="sm"
            variant="secondary"
            className="col-span-2"
            disabled={busy}
            onClick={() => act(() => services.setMentionStatus(m.id, "accepted"), "Restored")}
          >
            <RotateCcw /> Restore (mask it)
          </Button>
        ) : (
          <>
            <Button
              size="sm"
              variant={m.status === "suggested" ? "primary" : "secondary"}
              disabled={busy || m.status === "accepted"}
              onClick={() => act(() => services.setMentionStatus(m.id, "accepted"))}
            >
              <Check /> {m.status === "accepted" ? "Accepted" : "Accept"}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => act(() => services.setMentionStatus(m.id, "rejected"))}
            >
              <Ban /> Not PII
            </Button>
          </>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="col-span-2 justify-start"
          disabled={busy}
          onClick={() =>
            act(
              () => services.rejectEverywhere(m.id),
              (n) => `“${m.text}” is no longer masked (${formatCount(n)} occurrence${n === 1 ? "" : "s"})`,
            )
          }
        >
          <ShieldOff /> Not PII everywhere…
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="justify-start"
          disabled={busy || rejected}
          onClick={() => setView("link")}
        >
          <Link2 /> Link to…
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="justify-start"
          disabled={busy || rejected || !m.entityId}
          onClick={() => act(() => services.splitMention(m.id), "Split into a new entity")}
        >
          <Scissors /> Split off
        </Button>
      </div>
    </div>
  );
}

function LinkView({
  mention,
  projectId,
  onBack,
  onDone,
}: {
  mention: MentionRecord;
  projectId: string;
  onBack(): void;
  onDone(): void;
}) {
  const entities = useEntities(projectId);
  const [sameLabel, setSameLabel] = useState(true);
  const list = useMemo(() => {
    const all = (entities ?? []).filter((e) => e.id !== mention.entityId && (!sameLabel || e.label === mention.label));
    return all.sort((a, b) => b.mentionCount - a.mentionCount).slice(0, 500);
  }, [entities, mention, sameLabel]);
  const assign = async (e: EntityRecord) => {
    const r = await run(() => services.assignMention(mention.id, e.id), { success: `Linked to ${e.canonical}` });
    if (r.ok) onDone();
  };
  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-1 border-b border-border px-1.5 py-1.5">
        <Button size="icon-sm" variant="ghost" onClick={onBack} aria-label="Back">
          <ArrowLeft />
        </Button>
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">Link “{mention.text}” to…</span>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-pressed={sameLabel}
          className={cn(sameLabel && "text-accent")}
          title={sameLabel ? `Only ${labelName(mention.label)} entities` : "All labels"}
          onClick={() => setSameLabel((v) => !v)}
        >
          <ListFilter />
        </Button>
      </div>
      <Command label="Entities" className="flex flex-col">
        <Command.Input
          autoFocus
          placeholder="Search entities…"
          className="h-9 border-b border-border bg-transparent px-3 text-[13px] outline-none placeholder:text-muted"
        />
        <Command.List className="max-h-72 overflow-y-auto p-1">
          <Command.Empty className="px-2 py-6 text-center text-xs text-muted">
            {entities ? "No matching entity." : "Loading…"}
          </Command.Empty>
          {list.map((e) => (
            <Command.Item
              key={e.id}
              value={`${e.canonical} ${e.variants.join(" ")} ${e.id}`}
              onSelect={() => void assign(e)}
              className="flex h-8 cursor-default items-center gap-2 rounded-md px-2 text-[13px] outline-none data-[selected=true]:bg-subtle"
            >
              <span className="min-w-0 flex-1 truncate">{e.canonical}</span>
              {!sameLabel && <LabelChip label={e.label} size="xs" plain />}
              <span className="shrink-0 text-[11px] text-muted tnum">{formatCount(e.mentionCount)}×</span>
            </Command.Item>
          ))}
        </Command.List>
      </Command>
    </div>
  );
}
