// Entity service, search: text search over the collection and "find more" for one entity.

import { type PropagationForm, propagate } from "../core/detect/propagate";
import { compileQuery } from "../core/search";
import type { DocumentRecord, MentionRecord, SearchHit, SearchQuery } from "./contracts";
import type { EntityStore } from "./entity-store";

const CONTEXT_CHARS = 40;

/** Searches document texts (one document in memory at a time). Throws a readable error for an invalid query. */
export async function search(store: EntityStore, projectId: string, q: SearchQuery, limit = 500): Promise<SearchHit[]> {
  const compiled = compileQuery(q);
  const docs = q.docId
    ? [await store.db.documents.get(q.docId)].filter((d): d is DocumentRecord => !!d && d.projectId === projectId)
    : (await store.db.documents.where("projectId").equals(projectId).toArray()).sort((a, b) => a.addedAt - b.addedAt);
  const excludeMarked = q.excludeMarked ?? true;
  const hits: SearchHit[] = [];
  for (const d of docs) {
    if (hits.length >= limit) break;
    const content = await store.db.contents.get(d.id);
    if (!content) continue;
    const text = content.text;
    const { matches } = compiled.run(text, limit - hits.length + (excludeMarked ? 2_000 : 0));
    if (!matches.length) continue;
    const ms = (await store.db.mentions.where("docId").equals(d.id).toArray())
      .filter((m) => m.status !== "rejected")
      .sort((a, b) => a.start - b.start);
    for (const [s, e] of matches) {
      const overlaps: string[] = [];
      let covered = false;
      for (const m of overlapping(ms, s, e)) {
        overlaps.push(m.id);
        if (m.start <= s && m.end >= e) covered = true;
      }
      if (excludeMarked && covered) continue;
      hits.push(hitOf(d.id, text, s, e, overlaps));
      if (hits.length >= limit) break;
    }
  }
  return hits;
}

/** Unmarked occurrences of an entity's forms (every case form for persons) across the project. */
export async function findMore(store: EntityStore, entityId: string, limit = 1_000): Promise<SearchHit[]> {
  const e0 = await store.entity(entityId);
  const pid = e0.projectId;
  const forms = await store.exclusive(pid, async () => {
    const project = await store.project(pid);
    const st = await store.state(project);
    const rid = store.rid(pid, entityId);
    const ent = st.resolver.getEntity(rid);
    if (!ent) return [] as PropagationForm[];
    const mode = ent.label === "PERSON_NAME" ? "inflected" : "exact";
    const texts = new Set([...ent.variants, ...st.resolver.searchVariants(rid)]);
    return [...texts].map((text): PropagationForm => ({ text, label: ent.label, entityId: rid, mode }));
  });
  if (!forms.length) return [];
  const docs = (await store.db.documents.where("projectId").equals(pid).toArray()).sort(
    (a, b) => a.addedAt - b.addedAt,
  );
  const hits: SearchHit[] = [];
  for (const d of docs) {
    if (hits.length >= limit) break;
    const content = await store.db.contents.get(d.id);
    if (!content) continue;
    const existing = await store.db.mentions.where("docId").equals(d.id).toArray();
    const spans = propagate(content.text, existing, forms, { guardCommonWords: false, minScore: 0 });
    for (const s of spans) {
      hits.push(hitOf(d.id, content.text, s.start, s.end, []));
      if (hits.length >= limit) break;
    }
  }
  return hits;
}

/** Mentions (sorted by start) overlapping [s, e). */
function* overlapping(ms: MentionRecord[], s: number, e: number): Generator<MentionRecord> {
  let lo = 0,
    hi = ms.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ms[mid].start < e) lo = mid + 1;
    else hi = mid;
  }
  // ms[0..lo) start before e; long mentions are rare, so scan back a bounded window
  for (let i = lo - 1; i >= 0 && i >= lo - 64; i--) if (ms[i].end > s) yield ms[i];
}

function hitOf(docId: string, text: string, start: number, end: number, overlaps: string[]): SearchHit {
  return {
    docId,
    start,
    end,
    text: text.slice(start, end),
    before: text.slice(Math.max(0, start - CONTEXT_CHARS), start),
    after: text.slice(end, end + CONTEXT_CHARS),
    overlaps,
  };
}
