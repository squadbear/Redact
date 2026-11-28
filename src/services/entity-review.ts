// Entity service, review operations: mark, accept / reject, relabel, assign, split, merge, ignore, set a pseudonym.
// Each one saves the resolver state in the transaction of its commit (entity-store.ts).

import { matchKey } from "../core/resolve/normalize";
import type { MentionSource, PiiLabel } from "../core/types";
import type { MarkRequest, MentionRecord } from "./contracts";
import { type EntityStore, newBatch, normalizeForm, uuid } from "./entity-store";

function trimRange(text: string, start: number, end: number): [number, number] {
  let s = start,
    e = end;
  while (s < e && /\s/u.test(text[s])) s++;
  while (e > s && /\s/u.test(text[e - 1])) e--;
  return [s, e];
}

export async function markText(store: EntityStore, req: MarkRequest): Promise<MentionRecord> {
  const ids = await markMany(store, [req], true);
  return store.mention(ids[0]);
}

/** Marks ranges (search hits, "find more", selections). Returns the mention ids, in request order. */
export async function markMany(store: EntityStore, reqs: MarkRequest[], strict = false): Promise<string[]> {
  if (!reqs.length) return [];
  const first = await store.docAndProject(reqs[0].docId);
  const projectId = first.project.id;
  return store.exclusive(projectId, async () => {
    const project = await store.project(projectId);
    const st = await store.state(project);
    const out: string[] = new Array(reqs.length).fill("");
    const byDoc = new Map<string, number[]>();
    reqs.forEach((r, i) => {
      const a = byDoc.get(r.docId);
      if (a) a.push(i);
      else byDoc.set(r.docId, [i]);
    });
    const allow = new Set(project.allowList);
    let allowChanged = false;
    const b = newBatch();
    for (const [docId, idxs] of byDoc) {
      const doc = await store.db.documents.get(docId);
      if (!doc || doc.projectId !== projectId) {
        if (strict) throw new Error("All marked ranges must belong to documents of the same project.");
        continue;
      }
      const text = await store.text(docId);
      const existing = await store.db.mentions.where("docId").equals(docId).toArray();
      const byRange = new Map(existing.map((m) => [`${m.start}:${m.end}`, m]));
      const created: Array<{ m: MentionRecord; entity?: string }> = [];
      for (const i of idxs) {
        const r = reqs[i];
        const [s, e] = Number.isInteger(r.start) && Number.isInteger(r.end) ? trimRange(text, r.start, r.end) : [0, -1];
        if (!(s >= 0 && e <= text.length && e > s)) {
          if (strict) throw new Error("The selected range is empty or outside the document text.");
          continue;
        }
        const rid = r.entityId ? store.rid(projectId, r.entityId) : undefined;
        if (rid && !st.resolver.hasEntity(rid)) throw new Error("The chosen entity no longer exists.");
        const surface = text.slice(s, e);
        if (allow.delete(normalizeForm(surface))) allowChanged = true;
        st.strong.add(surface);
        const prev = byRange.get(`${s}:${e}`);
        if (prev) {
          // same range already stored: confirm it (label / entity / un-reject)
          const m: MentionRecord = { ...prev, label: r.label, status: "accepted" };
          delete m.review;
          const inResolver = st.resolver.hasMention(m.id);
          if (inResolver && (prev.label !== r.label || (rid && st.resolver.entityOf(m.id) !== rid))) {
            if (prev.label !== r.label) {
              st.resolver.removeMention(m.id);
              created.push({ m, entity: rid });
            } else {
              st.resolver.assign(m.id, rid!);
              store.applyLink(projectId, m, st.resolver.link(m.id)!);
              b.mentions.push(m);
            }
          } else if (!inResolver) {
            const back = rid ?? (m.entityId && prev.label === r.label ? store.rid(projectId, m.entityId) : undefined);
            created.push({ m, entity: back });
          } else b.mentions.push(m);
          out[i] = m.id;
          continue;
        }
        const m: MentionRecord = {
          id: uuid(),
          projectId,
          docId,
          start: s,
          end: e,
          label: r.label,
          text: surface,
          source: (r.source ?? "manual") as MentionSource,
          status: "accepted",
          createdAt: Date.now(),
        };
        byRange.set(`${s}:${e}`, m);
        created.push({ m, entity: rid });
        out[i] = m.id;
      }
      if (created.length) {
        store.link(st, projectId, text, created);
        b.mentions.push(...created.map((c) => c.m));
      }
      b.docs.add(docId);
    }
    if (allowChanged) await store.db.projects.update(projectId, { allowList: [...allow], updatedAt: Date.now() });
    await store.commit(st, project, b);
    return out.filter((x) => x);
  });
}

export async function setMentionStatus(
  store: EntityStore,
  mentionId: string,
  status: "accepted" | "rejected",
): Promise<void> {
  const m0 = await store.mention(mentionId);
  await store.exclusive(m0.projectId, async () => {
    const project = await store.project(m0.projectId);
    const st = await store.state(project);
    const m = await store.mention(mentionId);
    if (m.status === status) return;
    const b = newBatch();
    const next: MentionRecord = { ...m, status };
    delete next.review;
    if (status === "rejected") {
      st.resolver.removeMention(m.id);
      b.mentions.push(next);
    } else {
      st.strong.add(m.text);
      if (!st.resolver.hasMention(m.id)) {
        const text = await store.text(m.docId);
        const back = m.entityId ? store.rid(project.id, m.entityId) : undefined;
        store.link(st, project.id, text, [{ m: next, entity: back }]);
      }
      b.mentions.push(next);
    }
    b.docs.add(m.docId);
    await store.commit(st, project, b);
  });
}

/** Changes the label and re-resolves the mention (it may join another entity). Confirms it. */
export async function setMentionLabel(store: EntityStore, mentionId: string, label: PiiLabel): Promise<void> {
  const m0 = await store.mention(mentionId);
  await store.exclusive(m0.projectId, async () => {
    const project = await store.project(m0.projectId);
    const st = await store.state(project);
    const m = await store.mention(mentionId);
    if (m.label === label && m.status === "accepted") return;
    const text = await store.text(m.docId);
    st.resolver.removeMention(m.id);
    const next: MentionRecord = { ...m, label, status: "accepted" };
    delete next.review;
    store.link(st, project.id, text, [{ m: next }]);
    st.strong.add(m.text);
    const b = newBatch();
    b.mentions.push(next);
    b.docs.add(m.docId);
    await store.commit(st, project, b);
  });
}

/** Rejects every mention with the same normalized surface form in the project and allow-lists the form. */
export async function rejectEverywhere(store: EntityStore, mentionId: string): Promise<number> {
  const m0 = await store.mention(mentionId);
  return store.exclusive(m0.projectId, async () => {
    const project = await store.project(m0.projectId);
    const st = await store.state(project);
    const m = await store.mention(mentionId);
    const key = normalizeForm(m.text);
    const b = newBatch();
    for (const status of ["auto", "accepted", "suggested"] as const) {
      for (const x of await store.db.mentions.where("[projectId+status]").equals([project.id, status]).toArray()) {
        if (normalizeForm(x.text) !== key) continue;
        st.resolver.removeMention(x.id);
        const next: MentionRecord = { ...x, status: "rejected" };
        delete next.review;
        b.mentions.push(next);
        b.docs.add(x.docId);
      }
    }
    if (key && !project.allowList.includes(key)) {
      await store.db.projects.update(project.id, { allowList: [...project.allowList, key], updatedAt: Date.now() });
    }
    await store.commit(st, project, b);
    return b.mentions.length;
  });
}

export async function assignMention(store: EntityStore, mentionId: string, entityId: string): Promise<void> {
  const m0 = await store.mention(mentionId);
  await store.exclusive(m0.projectId, async () => {
    const project = await store.project(m0.projectId);
    const st = await store.state(project);
    const m = await store.mention(mentionId);
    const rid = store.rid(project.id, entityId);
    if (!st.resolver.hasEntity(rid)) throw new Error("The chosen entity no longer exists.");
    const next: MentionRecord = { ...m, status: m.status === "rejected" ? "accepted" : m.status };
    delete next.review;
    if (!st.resolver.hasMention(m.id)) {
      store.link(st, project.id, await store.text(m.docId), [{ m: next, entity: rid }]);
    } else {
      st.resolver.assign(m.id, rid);
      store.applyLink(project.id, next, st.resolver.link(m.id)!);
    }
    const b = newBatch();
    b.mentions.push(next);
    b.docs.add(m.docId);
    await store.commit(st, project, b);
  });
}

/** Moves one mention into a new entity; returns the new entity id (the same id when it was the only mention). */
export async function splitMention(store: EntityStore, mentionId: string): Promise<string> {
  const m0 = await store.mention(mentionId);
  return store.exclusive(m0.projectId, async () => {
    const project = await store.project(m0.projectId);
    const st = await store.state(project);
    const m = await store.mention(mentionId);
    const cur = st.resolver.entityOf(m.id);
    if (!cur) throw new Error("A rejected mention cannot be split off; accept it first.");
    const ent = st.resolver.getEntity(cur);
    if (!ent || ent.mentionIds.length <= 1) return store.eid(project.id, cur);
    const nid = st.resolver.split(cur, [m.id]);
    const b = newBatch();
    b.mentions = store.relinked(st, project.id, [m]);
    b.docs.add(m.docId);
    await store.commit(st, project, b);
    return store.eid(project.id, nid);
  });
}

/** Merges entities into the target; the target keeps its pseudonym (and lock / ignored flags). */
export async function mergeEntities(store: EntityStore, targetId: string, sourceIds: string[]): Promise<void> {
  const target = await store.entity(targetId);
  await store.exclusive(target.projectId, async () => {
    const project = await store.project(target.projectId);
    const st = await store.state(project);
    const t = store.rid(project.id, targetId);
    if (!st.resolver.hasEntity(t)) throw new Error("The target entity no longer exists.");
    const srcs = [...new Set(sourceIds)].filter((s) => s !== targetId).map((s) => store.rid(project.id, s));
    if (!srcs.length) return;
    const moving: string[] = [];
    for (const s of srcs) moving.push(...(st.resolver.getEntity(s)?.mentionIds ?? []));
    st.resolver.merge(t, srcs);
    const recs = (await store.db.mentions.bulkGet(moving)).filter((x): x is MentionRecord => !!x);
    const b = newBatch();
    b.mentions = store.relinked(st, project.id, recs).map((x) => {
      const y = { ...x };
      delete y.review;
      return y;
    });
    for (const x of recs) b.docs.add(x.docId);
    // rejected mentions of the sources point at the target too (so "accept" restores them there)
    const srcEids = srcs.map((s) => store.eid(project.id, s));
    for (const x of await store.db.mentions.where("entityId").anyOf(srcEids).toArray()) {
      if (x.status === "rejected") b.mentions.push({ ...x, entityId: targetId });
    }
    await store.commit(st, project, b);
  });
}

export async function setEntityIgnored(store: EntityStore, entityId: string, ignored: boolean): Promise<void> {
  const e0 = await store.entity(entityId);
  await store.exclusive(e0.projectId, async () => {
    await store.db.entities.update(entityId, { ignored: ignored || undefined });
  });
}

/** Sets a user pseudonym (locked) or, with null, unlocks it and restores the generated one. */
export async function setPseudonym(store: EntityStore, entityId: string, pseudonym: string | null): Promise<void> {
  const e0 = await store.entity(entityId);
  await store.exclusive(e0.projectId, async () => {
    const project = await store.project(e0.projectId);
    const st = await store.state(project);
    const rid = store.rid(project.id, entityId);
    if (!st.resolver.hasEntity(rid)) throw new Error("The entity no longer exists.");
    if (pseudonym === null) {
      st.registry.unlock(rid);
    } else {
      const p = pseudonym.replace(/\s+/gu, " ").trim();
      if (!p) throw new Error("The pseudonym cannot be empty.");
      const key = matchKey(p);
      const others = await store.db.entities.where("projectId").equals(project.id).toArray();
      for (const o of others) {
        if (o.id !== entityId && matchKey(o.pseudonym) === key)
          throw new Error(`"${p}" is already the pseudonym of "${o.canonical}". Pseudonyms must be unique.`);
        if ([o.canonical, ...o.variants].some((v) => matchKey(v) === key)) {
          throw new Error(
            `"${p}" appears as real data in this project (${o.label}). Choose a pseudonym that does not occur in the documents.`,
          );
        }
      }
      st.registry.lock(rid, p);
    }
    await store.commit(st, project, newBatch());
  });
}
