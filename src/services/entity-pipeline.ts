// Entity service, pipeline side: stores a document's detections as mentions, propagates entity forms across the
// collection, and forgets a document. Called by src/services/pipeline.ts through src/services/entities.ts.

import { PROPAGATE_LABELS, type PropagatedSpan, type PropagationForm, propagate } from "../core/detect/propagate";
import { findNonPersonalRanges } from "../core/detect/rules";
import type { LinkReason, MentionLink, ResolvedEntity } from "../core/resolve/cluster";
import type { PiiLabel } from "../core/types";
import type { DetectedSpan, MentionRecord, ProjectRecord } from "./contracts";
import { type EntityStore, newBatch, normalizeForm, type ProjectState, stripUndefined, uuid } from "./entity-store";

/** Rule id of health / criminal-record keyword spans (src/core/detect/sensitive.ts): stored as "suggested". */
export const SENSITIVE_RULE = "sensitive-keyword";

const LOW_SCORE = 0.6;

const REVIEW_REASON_TEXT: Record<string, string> = {
  homonym: "another person has the same name",
  "nearest-antecedent": "linked to the nearest earlier name",
  "ambiguous-surname": "the surname fits several people",
  "ambiguous-first-name": "the first name fits several people",
  "ambiguous-person": "the name fits several people",
  "ambiguous-address": "the address fits several entries",
  "ambiguous-inflected-org": "the organization name fits several entries",
};

function reviewHint(
  m: MentionRecord,
  link: MentionLink | undefined,
  ent: ResolvedEntity | undefined,
): string | undefined {
  const out: string[] = [];
  if (m.status === "suggested") out.push("Sensitive category (health / criminal record) — confirm before masking");
  if (m.source === "model" && m.score !== undefined && m.score < LOW_SCORE)
    out.push(`Low model confidence (${Math.round(m.score * 100)}%)`);
  if (link?.reason === "ambiguous") out.push("Ambiguous link — several entities match");
  if (ent?.needsReview && ent.reviewReasons?.length) {
    out.push("Entity needs review: " + ent.reviewReasons.map((r) => REVIEW_REASON_TEXT[r] ?? r).join(", "));
  }
  return out.length ? out.join("; ") : undefined;
}

/**
 * Stores detected spans of a document as mentions and links them to entities. `text` is the full document text the
 * span offsets refer to. Idempotent for spans already stored at the same range (re-processing: call
 * removeDocumentFromProject first). Spans of disabled labels and allow-listed forms are skipped.
 */
export function ingestDetections(
  store: EntityStore,
  projectId: string,
  docId: string,
  text: string,
  spans: DetectedSpan[],
): Promise<{ mentions: number }> {
  return store.exclusive(projectId, async () => {
    const project = await store.project(projectId);
    const st = await store.state(project);
    // A re-processed document is back: its old entities stop waiting for it (added for cleanup).
    if (st.resolver.settleDocument(docId)) store.scheduleSave(st);
    const det = project.settings.detection;
    const enabled = new Set(det.enabledLabels);
    const allow = new Set(project.allowList);
    const existing = await store.db.mentions.where("docId").equals(docId).toArray();
    const taken = new Set(existing.map((m) => `${m.start}:${m.end}:${m.label}`));
    const rejected = new Set(existing.filter((m) => m.status === "rejected").map((m) => `${m.start}:${m.end}`));
    const now = Date.now();
    const recs: MentionRecord[] = [];
    for (const s of [...spans].sort((a, b) => a.start - b.start || b.end - a.end)) {
      if (!enabled.has(s.label)) continue;
      const suggested = s.suggested === true || s.rule === SENSITIVE_RULE;
      if (suggested && !det.flagSensitiveKeywords) continue;
      if (!(s.start >= 0 && s.end <= text.length && s.end > s.start)) continue;
      if (taken.has(`${s.start}:${s.end}:${s.label}`) || rejected.has(`${s.start}:${s.end}`)) continue;
      const surface = text.slice(s.start, s.end);
      if (!surface.trim() || allow.has(normalizeForm(surface))) continue;
      taken.add(`${s.start}:${s.end}:${s.label}`);
      recs.push(
        stripUndefined<MentionRecord>({
          id: uuid(),
          projectId,
          docId,
          start: s.start,
          end: s.end,
          label: s.label,
          text: surface,
          score: s.score,
          source: s.source,
          status: suggested ? "suggested" : "auto",
          createdAt: now,
        }),
      );
    }
    if (!recs.length) {
      // Nothing to write but the settled document: saved here, where a StaleError still runs this again.
      if (st.dirty) await store.commit(st, project, newBatch());
      return { mentions: 0 };
    }
    const links = store.link(
      st,
      projectId,
      text,
      recs.map((m) => ({ m })),
    );
    for (const m of recs) store.noteStrength(st, m);
    const b = newBatch();
    b.mentions = recs;
    b.docs.add(docId);
    const ents = st.resolver.entities();
    const byRid = new Map(ents.map((e) => [e.id, e]));
    for (const m of recs) {
      const l = links.get(m.id);
      const hint = reviewHint(m, l, l ? byRid.get(l.entityId) : undefined);
      if (hint) m.review = hint;
    }
    await store.commit(st, project, b);
    return { mentions: recs.length };
  });
}

/**
 * Propagates entity surface forms (research: +4 pts recall, +2.7 with Polish stems): all project forms into this
 * document, and forms first seen in this document into every other ready document (texts loaded one at a time).
 */
export function propagateAfterDocument(
  store: EntityStore,
  projectId: string,
  docId: string,
): Promise<{ added: number }> {
  return store.exclusive(projectId, async () => {
    const project = await store.project(projectId);
    const det = project.settings.detection;
    if (!det.propagate) return { added: 0 };
    const st = await store.state(project);
    const ignored = new Set(
      (await store.db.entities.where("projectId").equals(projectId).toArray())
        .filter((e) => e.ignored)
        .map((e) => e.id),
    );
    const enabled = new Set(det.enabledLabels);
    const allow = new Set(project.allowList);
    const all: PropagationForm[] = [];
    const fresh: PropagationForm[] = [];
    for (const e of st.resolver.entities()) {
      if (!PROPAGATE_LABELS.has(e.label) || !enabled.has(e.label) || ignored.has(store.eid(projectId, e.id))) continue;
      const mode = det.inflectionAware && e.label === "PERSON_NAME" ? "inflected" : "exact";
      const seen = new Set<string>();
      for (const { text, docIds } of st.resolver.surfaces(e.id)) {
        if (store.isWeak(st, text) || allow.has(normalizeForm(text))) continue;
        seen.add(text);
        const f: PropagationForm = { text, label: e.label, entityId: e.id, mode };
        all.push(f);
        if (docIds.length === 1 && docIds[0] === docId) fresh.push(f);
      }
      if (mode === "inflected" && e.docIds.includes(docId)) {
        for (const v of st.resolver.searchVariants(e.id)) {
          if (seen.has(v) || allow.has(normalizeForm(v))) continue;
          all.push({ text: v, label: e.label, entityId: e.id, mode });
        }
      }
    }
    let added = 0;
    if (all.length) added += await propagateInto(store, st, project, docId, docId, all, enabled, allow);
    if (fresh.length) {
      const others = await store.db.documents
        .where("projectId")
        .equals(projectId)
        .filter((d) => d.id !== docId && d.status === "ready")
        .toArray();
      others.sort((a, b) => a.addedAt - b.addedAt);
      for (const d of others) added += await propagateInto(store, st, project, d.id, docId, fresh, enabled, allow);
    }
    return { added };
  });
}

async function propagateInto(
  store: EntityStore,
  st: ProjectState,
  project: ProjectRecord,
  docId: string,
  /** The document the forms come from: nothing is written once it is deleted (added for cleanup). */
  source: string,
  forms: PropagationForm[],
  enabled: Set<PiiLabel>,
  allow: Set<string>,
): Promise<number> {
  const content = await store.db.contents.get(docId);
  if (!content) return 0;
  const text = content.text;
  const existing = await store.db.mentions.where("docId").equals(docId).toArray();
  const spans = propagate(text, existing, forms, { block: findNonPersonalRanges(text) });
  const now = Date.now();
  const items: Array<{ m: MentionRecord; entity?: string; reason?: LinkReason; confidence?: number }> = [];
  for (const s of spans) {
    if (!enabled.has(s.label) || allow.has(normalizeForm(s.text))) continue;
    const m: MentionRecord = {
      id: uuid(),
      projectId: project.id,
      docId,
      start: s.start,
      end: s.end,
      label: s.label,
      text: s.text,
      source: "propagated",
      status: "auto",
      createdAt: now,
    };
    items.push({ m, ...directLink(s) });
  }
  if (!items.length) return 0;
  store.link(st, project.id, text, items);
  for (const it of items) st.strong.add(it.m.text);
  const b = newBatch();
  b.mentions = items.map((it) => it.m);
  b.docs.add(docId);
  b.requireDocs = [source];
  await store.commit(st, project, b);
  return items.length;
}

/** Propagated spans link straight to the entity unless ambiguous (several entities, or one person-name token). */
function directLink(s: PropagatedSpan): { entity?: string; reason?: LinkReason; confidence?: number } {
  if (s.entityIds.length !== 1) return {};
  if (s.label === "PERSON_NAME" && s.tokens <= 1) return {};
  return {
    entity: s.entityIds[0],
    reason: s.kind === "stem-full" ? "person-inflected" : "exact",
    confidence: s.kind === "stem-full" ? 0.9 : 0.95,
  };
}

/**
 * Forgets a document's mentions (document removed or about to be re-processed). `forget` (the document is being
 * deleted; added for cleanup) also drops what only it contributed to the saved resolver state (entities found
 * nowhere else, their pseudonyms, weak surface forms), then the in-memory state, which reloads from the cleaned row.
 * Without it the document's entities keep their ids and numbers for the re-processed document.
 */
export function removeDocumentFromProject(
  store: EntityStore,
  projectId: string,
  docId: string,
  opts: { forget?: boolean } = {},
): Promise<void> {
  return store.exclusive(projectId, async () => {
    const project = await store.project(projectId).catch(() => undefined);
    const ids = await store.db.mentions.where("docId").equals(docId).primaryKeys();
    if (!project) {
      await store.db.mentions.bulkDelete(ids);
      return;
    }
    const st = await store.state(project);
    if (opts.forget) {
      // Entities that rejected mentions of other documents still point at stay ("accept" links them back).
      const keep = new Set<string>();
      await store.db.mentions
        .where("[projectId+status]")
        .equals([projectId, "rejected"])
        .each((m) => {
          if (m.docId !== docId && m.entityId?.startsWith(`${projectId}:`)) keep.add(store.rid(projectId, m.entityId));
        });
      forgetEntities(st, st.resolver.forgetDocument(docId, keep));
    } else st.resolver.removeDocument(docId);
    const b = newBatch();
    b.deleteMentions = ids;
    if (await store.db.documents.get(docId)) b.docs.add(docId);
    await store.commit(st, project, b);
    if (opts.forget) store.evict(st);
  });
}

/** Drops registry / review state of entities the resolver dropped, and surface forms no live entity has. */
function forgetEntities(st: ProjectState, dropped: string[]): void {
  for (const id of dropped) {
    st.registry.drop(id);
    st.applied.delete(id);
  }
  const live = new Set<string>();
  for (const e of st.resolver.entities()) for (const v of e.variants) live.add(v);
  for (const w of [...st.weak]) if (!live.has(w)) st.weak.delete(w);
  for (const w of [...st.strong]) if (!live.has(w)) st.strong.delete(w);
}
