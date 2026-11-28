// Expanded entity: surface variants, occurrences grouped by document (with context), "Find more".

import { FileText, TextSearch } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatCount } from "@/app/lib/format";
import { useUi } from "@/app/state/ui";
import { Button, cn, Spinner } from "@/app/ui";
import { type EntityRecord, type MentionRecord, type SearchHit, services, useProjectMentions } from "@/services";
import { run } from "../viewer/actions";
import { FindMoreDialog } from "./FindMoreDialog";
import { snippet, useDocText } from "./useDocText";

const PER_DOC = 30;

export function EntityDetails({
  entity,
  projectId,
  docNames,
  jumpOnLoad,
}: {
  entity: EntityRecord;
  projectId: string;
  docNames: ReadonlyMap<string, string>;
  jumpOnLoad: boolean;
}) {
  const mentions = useProjectMentions(projectId, entity.id);
  const focusRange = useUi((s) => s.focusRange);
  const currentDoc = useUi((s) => s.docId);
  const [findHits, setFindHits] = useState<SearchHit[] | null>(null);
  const [finding, setFinding] = useState(false);

  const byDoc = useMemo(() => {
    const m = new Map<string, MentionRecord[]>();
    for (const x of mentions ?? []) {
      if (x.status === "rejected") continue;
      let arr = m.get(x.docId);
      if (!arr) m.set(x.docId, (arr = []));
      arr.push(x);
    }
    for (const arr of m.values()) arr.sort((a, b) => a.start - b.start);
    // current document first, then by name
    return [...m.entries()].sort(([a], [b]) =>
      a === currentDoc ? -1 : b === currentDoc ? 1 : (docNames.get(a) ?? a).localeCompare(docNames.get(b) ?? b),
    );
  }, [mentions, currentDoc, docNames]);

  // Row click: jump to the first occurrence once the mentions are known (prefer the open document).
  const jumped = useRef(false);
  useEffect(() => {
    if (!jumpOnLoad || jumped.current || !byDoc.length) return;
    jumped.current = true;
    const first = byDoc[0][1][0];
    focusRange(first.docId, first.start, first.end, first.id);
  }, [jumpOnLoad, byDoc, focusRange]);

  const findMore = async () => {
    setFinding(true);
    const r = await run(() => services.findMore(entity.id), { error: "Find more failed" });
    setFinding(false);
    if (r.ok) setFindHits(r.value);
  };

  // PDF line breaks inside a name give variants that differ only in whitespace; show each form once.
  const variants = [...new Set(entity.variants.map((v) => v.replace(/\s+/g, " ").trim()))];
  return (
    <div
      className="mb-1 ml-[26px] mr-1 flex flex-col gap-2 border-l border-border pb-2 pl-3 pt-1"
      data-testid="entity-details"
    >
      {variants.length > 1 && (
        <div className="flex flex-wrap gap-1">
          {variants.slice(0, 24).map((v) => (
            <span key={v} className="max-w-full truncate rounded bg-subtle px-1.5 py-0.5 text-[11px] text-muted">
              {v}
            </span>
          ))}
          {variants.length > 24 && <span className="text-[11px] text-muted">+{variants.length - 24}</span>}
        </div>
      )}
      <div className="flex items-center gap-2">
        <Button size="sm" variant="secondary" onClick={() => void findMore()} loading={finding}>
          {!finding && <TextSearch />} Find more
        </Button>
        <span className="text-[11px] text-muted">Unmarked occurrences in all documents</span>
      </div>
      {!mentions ? (
        <div className="flex items-center gap-2 py-2 text-xs text-muted">
          <Spinner size={12} /> Loading occurrences…
        </div>
      ) : byDoc.length === 0 ? (
        <p className="py-1 text-xs text-muted">No active occurrences.</p>
      ) : (
        byDoc.map(([docId, ms]) => (
          <DocOccurrences
            key={docId}
            docId={docId}
            name={docNames.get(docId) ?? docId}
            mentions={ms}
            onFocus={(m) => focusRange(m.docId, m.start, m.end, m.id)}
          />
        ))
      )}
      {findHits && (
        <FindMoreDialog entity={entity} hits={findHits} docNames={docNames} onClose={() => setFindHits(null)} />
      )}
    </div>
  );
}

function DocOccurrences({
  docId,
  name,
  mentions,
  onFocus,
}: {
  docId: string;
  name: string;
  mentions: MentionRecord[];
  onFocus(m: MentionRecord): void;
}) {
  const [all, setAll] = useState(false);
  const text = useDocText(docId);
  const shown = all ? mentions : mentions.slice(0, PER_DOC);
  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-1.5 py-0.5 text-[11px] font-medium text-muted">
        <FileText className="size-3" />
        <span className="truncate">{name}</span>
        <span className="tnum">· {formatCount(mentions.length)}</span>
      </div>
      {shown.map((m) => {
        const s = text ? snippet(text, m.start, m.end, 36) : undefined;
        return (
          <button
            key={m.id}
            type="button"
            onClick={() => onFocus(m)}
            className="focus-ring w-full truncate rounded px-1.5 py-0.5 text-left text-xs hover:bg-subtle"
            title="Show in document"
          >
            {s ? (
              <>
                <span className="text-muted">{s.before}</span>
                <mark
                  className={cn(
                    "rounded-sm bg-accent/15 px-0.5 text-text",
                    m.status === "suggested" && "bg-transparent outline-1 outline-dashed outline-accent",
                  )}
                >
                  {s.hit}
                </mark>
                <span className="text-muted">{s.after}</span>
              </>
            ) : (
              <mark className="rounded-sm bg-accent/15 px-0.5 text-text">{m.text}</mark>
            )}
          </button>
        );
      })}
      {!all && mentions.length > PER_DOC && (
        <button
          type="button"
          className="focus-ring self-start px-1.5 text-[11px] text-accent hover:underline"
          onClick={() => setAll(true)}
        >
          Show all {formatCount(mentions.length)}
        </button>
      )}
    </div>
  );
}
