// Entity service, output: the replacements of one document under the output policy, and key-file data (export and
// import of the original ↔ pseudonym mapping).

import { type ApplyMention, applyReplacements } from "../core/pseudo/apply";
import {
  actionFor,
  makeSettings,
  type PolicyEntity,
  type PseudoSettings,
  renderReplacement,
} from "../core/pseudo/policy";
import { bucketOf, matchKey } from "../core/resolve/normalize";
import { APPLIED_STATUSES, type OutputMode, PII_LABELS, type PiiLabel } from "../core/types";
import type { DocReplacement, EntityRecord, MentionRecord } from "./contracts";
import { type EntityStore, type ImportedEntry, isSurrogate, newBatch, stripUndefined } from "./entity-store";

/** Key file content (original ↔ pseudonym). Serialized / encrypted by src/services/vault.ts. */
export interface KeyFileData {
  version: 1;
  projectName: string;
  secret: string;
  exportedAt: string;
  entities: Array<{
    id: string;
    label: PiiLabel;
    canonical: string;
    variants: string[];
    pseudonym: string;
    locked?: boolean;
    ignored?: boolean;
    /** Resolver identity key ("per|jan|kowalski|m", "id|6773722916"): matches the same entity in another project. // added by review-logic */
    key?: string;
    /** Structured surrogate: lets an import render exactly the same pseudonyms in every format. // added by review-logic */
    surrogate?: unknown;
  }>;
  mappings: Array<{ original: string; replacement: string; label: PiiLabel; entityId: string; documents: number }>;
  /** Output mode the mappings' replacements were rendered with (the export's override, else the project's). // added for incognito */
  mode?: OutputMode;
}

const LABELS: ReadonlySet<string> = new Set<string>(PII_LABELS);

/** Output settings with an optional mode override (per-label "keep" stays, other per-label modes follow it). */
function outputSettings(base: PseudoSettings, override?: OutputMode): PseudoSettings {
  const s = makeSettings(base);
  if (!override) return s;
  const perLabel: PseudoSettings["perLabel"] = {};
  for (const [k, v] of Object.entries(s.perLabel) as Array<[PiiLabel, PseudoSettings["perLabel"][PiiLabel]]>)
    perLabel[k] = v === "keep" ? "keep" : override;
  return { ...s, mode: override, perLabel };
}

/** Replacements for one document under the project's output policy (or a mode override), sorted by start. */
export async function computeReplacements(
  store: EntityStore,
  docId: string,
  modeOverride?: OutputMode,
): Promise<DocReplacement[]> {
  const { project } = await store.docAndProject(docId);
  return store.exclusive(project.id, async () => {
    const proj = await store.project(project.id);
    const st = await store.state(proj);
    const content = await store.db.contents.get(docId);
    if (!content) return [];
    const text = content.text;
    const settings = outputSettings(proj.settings.output, modeOverride);
    const enabled = new Set(proj.settings.detection.enabledLabels);
    const ms = (await store.db.mentions.where("docId").equals(docId).toArray()).filter(
      (m) => APPLIED_STATUSES.has(m.status) && (enabled.has(m.label) || m.source === "manual" || m.source === "search"),
    );
    const entIds = [...new Set(ms.map((m) => m.entityId).filter((x): x is string => !!x))];
    const recs = new Map(
      (await store.db.entities.bulkGet(entIds)).filter((x): x is EntityRecord => !!x).map((e) => [e.id, e]),
    );
    const subjects = new Map<string, PolicyEntity>();
    for (const id of entIds) {
      const view = st.resolver.getEntity(store.rid(proj.id, id));
      if (!view) continue;
      const r = recs.get(id);
      subjects.set(id, { ...view, pseudonym: r?.pseudonym, pseudonymLocked: r?.pseudonymLocked, ignored: r?.ignored });
    }
    const live = ms.filter((m) => !(m.entityId && subjects.get(m.entityId)?.ignored));
    const before = st.registry.size;
    const cache = new Map<string, string | null>();
    const res = applyReplacements(
      text,
      live.map(
        (m): ApplyMention => ({
          id: m.id,
          start: m.start,
          end: m.end,
          label: m.label,
          entityId: m.entityId,
          source: m.source,
          status: m.status,
        }),
      ),
      (m, original, ctx) => {
        const entity = m.entityId ? subjects.get(m.entityId) : undefined;
        const lastWord = /([\p{L}]+)\s*$/u.exec(ctx)?.[1]?.toLowerCase() ?? "";
        const key = `${m.entityId ?? ""}\u0001${m.label}\u0001${original}\u0001${lastWord}`;
        if (cache.has(key)) return cache.get(key)!;
        const out = renderReplacement({ text: original, label: m.label, before: ctx, entity }, settings, st.registry);
        cache.set(key, out);
        return out;
      },
    );
    if (st.registry.size !== before) store.scheduleSave(st);
    return res.replacements.map((r) =>
      stripUndefined<DocReplacement>({
        mentionId: r.mentionIds[0],
        entityId: r.entityId,
        start: r.start,
        end: r.end,
        replacement: r.replacement,
        mode: actionFor(r.label, settings),
      }),
    );
  });
}

/**
 * `modeOverride`: the export's output mode (ExportOptions.mode), so the mappings name the replacements actually
 * written into the exported documents (computeReplacements applies the same override).
 */
export async function exportKeyData(
  store: EntityStore,
  projectId: string,
  modeOverride?: OutputMode,
): Promise<KeyFileData> {
  return store.exclusive(projectId, async () => {
    const project = await store.project(projectId);
    const st = await store.state(project);
    const settings = outputSettings(project.settings.output, modeOverride);
    const recs = await store.db.entities.where("projectId").equals(projectId).toArray();
    const recById = new Map(recs.map((r) => [r.id, r]));
    const entities: KeyFileData["entities"] = [];
    for (const r of recs.sort((a, b) => a.label.localeCompare(b.label) || a.index - b.index)) {
      const view = st.resolver.getEntity(store.rid(projectId, r.id));
      entities.push(
        stripUndefined({
          id: r.id,
          label: r.label,
          canonical: r.canonical,
          variants: r.variants,
          pseudonym: r.pseudonym,
          locked: r.pseudonymLocked || undefined,
          ignored: r.ignored || undefined,
          key: view?.key,
          surrogate: view && !r.pseudonymLocked ? st.registry.surrogate(view) : undefined,
        }),
      );
    }
    // mappings: every applied surface form → its replacement under the project's output policy
    const groups = new Map<string, { m: MentionRecord; docs: Set<string> }>();
    for (const status of ["auto", "accepted"] as const) {
      for (const m of await store.db.mentions.where("[projectId+status]").equals([projectId, status]).toArray()) {
        if (!m.entityId) continue;
        const k = `${m.entityId}\u0001${m.label}\u0001${m.text}`;
        const g = groups.get(k);
        if (g) g.docs.add(m.docId);
        else groups.set(k, { m, docs: new Set([m.docId]) });
      }
    }
    const mappings: KeyFileData["mappings"] = [];
    for (const { m, docs } of groups.values()) {
      const rec = recById.get(m.entityId!);
      if (!rec || rec.ignored) continue;
      const view = st.resolver.getEntity(store.rid(projectId, rec.id));
      const replacement = renderReplacement(
        { text: m.text, label: m.label, entity: view ? { ...view, pseudonym: rec.pseudonym } : undefined },
        settings,
        st.registry,
      );
      if (replacement === null) continue;
      mappings.push({ original: m.text, replacement, label: m.label, entityId: rec.id, documents: docs.size });
    }
    mappings.sort((a, b) => a.entityId.localeCompare(b.entityId) || a.original.localeCompare(b.original));
    if (st.dirty) await store.save(st);
    return {
      version: 1,
      projectName: project.name,
      secret: project.secret,
      exportedAt: new Date().toISOString(),
      entities,
      mappings,
      mode: settings.mode,
    };
  });
}

/**
 * Imports a key file: matching entities (same identity key, else a shared surface form) take its pseudonyms now and
 * when they appear later. An empty project also adopts the key's secret, so new entities get the same pseudonyms.
 */
export async function importKeyData(
  store: EntityStore,
  projectId: string,
  data: KeyFileData,
): Promise<{ entities: number }> {
  if (!data || data.version !== 1 || !Array.isArray(data.entities) || typeof data.secret !== "string") {
    throw new Error("This is not a key file exported by this app (unsupported format or version).");
  }
  return store.exclusive(projectId, async () => {
    let project = await store.project(projectId);
    const st = await store.state(project);
    const docCount = await store.db.documents.where("projectId").equals(projectId).count();
    if (st.resolver.mentionCount === 0 && docCount === 0 && data.secret && data.secret !== project.secret) {
      await store.db.projects.update(projectId, { secret: data.secret, updatedAt: Date.now() });
      project = await store.project(projectId);
      st.registry = store.newRegistry(project);
    }
    const entries: ImportedEntry[] = [];
    for (const e of data.entities) {
      if (!e || typeof e.pseudonym !== "string" || !LABELS.has(e.label)) continue;
      const keys = [
        ...new Set(
          [e.canonical, ...(Array.isArray(e.variants) ? e.variants : [])]
            .filter((v): v is string => typeof v === "string")
            .map(matchKey)
            .filter(Boolean),
        ),
      ];
      entries.push(
        stripUndefined<ImportedEntry>({
          label: e.label,
          bucket: bucketOf(e.label),
          key: typeof e.key === "string" ? e.key : undefined,
          keys,
          pseudonym: e.pseudonym,
          locked: !!e.locked,
          ignored: !!e.ignored,
          surrogate: isSurrogate(e.surrogate) ? e.surrogate : undefined,
        }),
      );
    }
    // newest import wins: earlier entries for the same identity are replaced, applied entities re-matched
    st.imported = [...entries, ...st.imported];
    st.applied = new Map();
    await store.commit(st, project, newBatch());
    return { entities: entries.length };
  });
}
