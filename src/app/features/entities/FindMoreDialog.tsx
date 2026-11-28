// "Find more" results for an entity: unmarked occurrences across the collection, pick which to mark.
import { useMemo, useState } from "react";
import { formatCount, plural } from "@/app/lib/format";
import { Button, Checkbox, Dialog, DialogContent, EmptyState, LabelChip } from "@/app/ui";
import { type EntityRecord, type SearchHit, services } from "@/services";
import { defaultSelection, groupHits, hitKey } from "../search/model";
import { run } from "../viewer/actions";

export function FindMoreDialog({
  entity,
  hits,
  docNames,
  onClose,
}: {
  entity: EntityRecord;
  hits: SearchHit[];
  docNames: ReadonlyMap<string, string>;
  onClose(): void;
}) {
  const groups = useMemo(() => groupHits(hits), [hits]);
  const [sel, setSel] = useState<Set<string>>(() => defaultSelection(hits));
  const [busy, setBusy] = useState(false);
  const toggle = (k: string) =>
    setSel((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const mark = async () => {
    const reqs = hits
      .filter((h) => sel.has(hitKey(h)))
      .map((h) => ({
        docId: h.docId,
        start: h.start,
        end: h.end,
        label: entity.label,
        entityId: entity.id,
        source: "search" as const,
      }));
    setBusy(true);
    const r = await run(() => services.markMany(reqs), {
      success: (ids) => `Marked ${plural(ids.length, "occurrence")} of “${entity.canonical}”`,
    });
    setBusy(false);
    if (r.ok) onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent
        size="lg"
        flush
        title={
          <span className="flex items-center gap-2">
            Find more: {entity.canonical} <LabelChip label={entity.label} size="xs" />
          </span>
        }
        description={
          hits.length
            ? `${plural(hits.length, "unmarked occurrence")} found (including inflected forms). Pick the ones to mark.`
            : undefined
        }
        footer={
          hits.length ? (
            <>
              <span className="mr-auto text-xs text-muted">{formatCount(sel.size)} selected</span>
              <Button variant="ghost" size="sm" onClick={() => setSel(new Set(hits.map(hitKey)))}>
                All
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setSel(new Set())}>
                None
              </Button>
              <Button variant="primary" onClick={() => void mark()} disabled={!sel.size} loading={busy}>
                Mark {formatCount(sel.size)}
              </Button>
            </>
          ) : (
            <Button onClick={onClose}>Close</Button>
          )
        }
      >
        {!hits.length ? (
          <EmptyState
            size="sm"
            title="Nothing more to find"
            description="Every occurrence of this entity is already marked."
          />
        ) : (
          <div className="max-h-[60vh] overflow-y-auto px-5 py-2">
            {groups.map((g) => (
              <div key={g.docId} className="py-1.5">
                <div className="sticky top-0 bg-elevated py-1 text-xs font-medium text-muted">
                  {docNames.get(g.docId) ?? g.docId} · {g.hits.length}
                </div>
                {g.hits.map((h) => {
                  const k = hitKey(h);
                  return (
                    <label
                      key={k}
                      className="flex cursor-default items-start gap-2 rounded px-1 py-1 text-[13px] hover:bg-subtle"
                    >
                      <Checkbox checked={sel.has(k)} onCheckedChange={() => toggle(k)} className="mt-0.5" />
                      <span className="min-w-0 flex-1 truncate">
                        <span className="text-muted">{h.before.replace(/\s+/g, " ")}</span>
                        <mark className="rounded-sm bg-accent/15 px-0.5 font-medium text-text">{h.text}</mark>
                        <span className="text-muted">{h.after.replace(/\s+/g, " ")}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
