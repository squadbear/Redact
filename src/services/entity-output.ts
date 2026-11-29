// Entity service, output: the replacements of one document under the output policy, and key-file data (export and
// import of the original ↔ pseudonym mapping).

import { applyReplacements } from "../core/pseudo/apply";
import {
  actionFor,
  labelText,
  makeSettings,
  NO_SURROGATE,
  type PolicyEntity,
  type PseudoSettings,
  redactText,
  renderReplacement,
} from "../core/pseudo/policy";
import { groupReplyAliases, type ReplyAlias, restoreAliases } from "../core/pseudo/restore";
import { bucketOf, matchKey } from "../core/resolve/normalize";
import { APPLIED_STATUSES, type OutputMode, PII_LABELS, type PiiLabel } from "../core/types";
import type { DocReplacement, EntityRecord, ProjectRecord, RestoreReplyMode } from "./contracts";
import {
  type EntityStore,
  type ImportedEntry,
  isSurrogate,
  newBatch,
  type ProjectState,
  stripUndefined,
} from "./entity-store";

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
  mappings: Array<{
    original: string;
    replacement: string;
    label: PiiLabel;
    entityId: string;
    documents: number;
    /** Exact restoration spelling, false for an irreversible replacement, null for an ambiguous alias. Older keys omit it. */
    restoreAs?: string | false | null;
  }>;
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

/** Render through the same policy, context and overlap handling for file export, key files and reply restoration. */
async function documentOutput(
  store: EntityStore,
  docId: string,
  project: ProjectRecord,
  state: ProjectState,
  settings: PseudoSettings,
  records?: ReadonlyMap<string, EntityRecord>,
  exposed?: Set<string>,
) {
  const content = await store.db.contents.get(docId);
  if (!content) return [];
  const enabled = new Set(project.settings.detection.enabledLabels);
  const all = (await store.db.mentions.where("docId").equals(docId).toArray()).filter(
    (m) => m.projectId === project.id,
  );
  const mentions = all.filter(
    (m) => APPLIED_STATUSES.has(m.status) && (enabled.has(m.label) || m.source === "manual" || m.source === "search"),
  );
  const ids = [...new Set(mentions.flatMap((m) => (m.entityId ? [m.entityId] : [])))];
  const entities =
    records ??
    new Map((await store.db.entities.bulkGet(ids)).filter((r): r is EntityRecord => !!r).map((r) => [r.id, r]));
  const subjects = new Map<string, PolicyEntity>();
  for (const id of ids) {
    const view = state.resolver.getEntity(store.rid(project.id, id));
    const r = entities.get(id);
    if (view)
      subjects.set(id, { ...view, pseudonym: r?.pseudonym, pseudonymLocked: r?.pseudonymLocked, ignored: r?.ignored });
    // An older collection can have persisted entities but no resolver snapshot. Their stable indices are sufficient
    // for indexed output. Natural aliases require a known registry entry or the canonical spelling stored with the entity.
    else if (r) subjects.set(id, { ...r, id: store.rid(project.id, id) });
  }
  const live = mentions.filter((m) => !m.entityId || !subjects.get(m.entityId)?.ignored);
  const cache = new Map<string, string | null>();
  const sourceById = new Map(live.map((m) => [m.id, m]));
  const { replacements } = applyReplacements(content.text, live, (m, original, before) => {
    const lastWord = /([\p{L}]+)\s*$/u.exec(before)?.[1]?.toLowerCase() ?? "";
    const key = `${m.entityId ?? ""}\u0001${m.label}\u0001${original}\u0001${lastWord}`;
    if (cache.has(key)) return cache.get(key)!;
    const entity = m.entityId ? subjects.get(m.entityId) : undefined;
    const out = renderReplacement({ text: original, label: m.label, before, entity }, settings, state.registry);
    cache.set(key, out);
    return out;
  });
  if (exposed) {
    // A locked alias can also be a real spelling that was kept, rejected, ignored or excluded elsewhere.
    // Protect only spellings that remain in the output. An overlapping replacement can cover an excluded mention.
    const changed = replacements.filter((r) => content.text.slice(r.start, r.end) !== r.replacement);
    let i = 0;
    for (const m of all.sort((a, b) => a.start - b.start)) {
      while (i < changed.length && changed[i].end <= m.start) i++;
      if (m.start >= 0 && m.start < m.end && m.end <= content.text.length && (!changed[i] || changed[i].start >= m.end))
        exposed.add(content.text.slice(m.start, m.end));
    }
  }
  return replacements.map((r) => {
    const dominant = sourceById.get(r.mentionIds[0])!;
    return { ...r, original: content.text.slice(dominant.start, dominant.end) };
  });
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
    const settings = outputSettings(proj.settings.output, modeOverride);
    const before = st.registry.size;
    const replacements = await documentOutput(store, docId, proj, st, settings);
    if (st.registry.size !== before) store.scheduleSave(st);
    return replacements.map((r) =>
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

async function collectionMappings(
  store: EntityStore,
  project: ProjectRecord,
  state: ProjectState,
  settings: PseudoSettings,
  records: ReadonlyMap<string, EntityRecord>,
  exposed?: Set<string>,
) {
  const groups = new Map<string, KeyFileData["mappings"][number]>();
  const ids = await store.db.documents.where("projectId").equals(project.id).primaryKeys();
  for (const docId of ids) {
    const seen = new Set<string>();
    for (const { original, replacement, entityId, label } of await documentOutput(
      store,
      docId,
      project,
      state,
      settings,
      records,
      exposed,
    )) {
      if (!entityId || !records.has(entityId)) continue;
      const key = JSON.stringify([entityId, label, original, replacement]);
      if (seen.has(key)) continue;
      seen.add(key);
      const row = groups.get(key);
      if (row) row.documents++;
      else groups.set(key, { entityId, label, original, replacement, documents: 1 });
    }
  }
  return [...groups.values()].sort(
    (a, b) => a.entityId.localeCompare(b.entityId) || a.original.localeCompare(b.original),
  );
}

function replyAlias(
  row: KeyFileData["mappings"][number],
  rec: EntityRecord,
  settings: PseudoSettings,
  genericLabels: ReadonlySet<string>,
  replacement = row.replacement,
): ReplyAlias {
  const action = actionFor(row.label, settings);
  const indexed = replacement === labelText(row.label, settings, rec.index);
  return {
    entityId: rec.id,
    canonical: rec.canonical,
    original: indexed ? rec.canonical : row.original,
    replacement,
    reversible:
      (action === "indexed" || action === "pseudonym") &&
      replacement !== row.original &&
      !genericLabels.has(replacement) &&
      replacement !== redactText(row.original, settings) &&
      (!indexed || settings.indexedTemplate.includes("{n}")),
  };
}

/** Only rendered indexed tokens and natural aliases have an identity. Shared fallback labels and masks never do. */
export async function restoreAgentReply(store: EntityStore, projectId: string, text: string, mode?: RestoreReplyMode) {
  const db = store.db;
  return db.transaction(
    "r",
    [db.projects, db.documents, db.contents, db.mentions, db.entities, db.resolvers],
    async () => {
      const project = await store.project(projectId);
      const st = await store.readOutputState(project);
      const settings = outputSettings(project.settings.output, mode);
      const records = new Map((await db.entities.where("projectId").equals(projectId).toArray()).map((e) => [e.id, e]));
      const saved = st.registry.exportState();
      const assigned = new Set([...saved.surrogates.map(([id]) => id), ...saved.locked.map(([id]) => id)]);
      const genericLabels = new Set(PII_LABELS.map((label) => labelText(label, settings)));
      const aliases: ReplyAlias[] = [];
      const exposed = new Set<string>();
      for (const m of await collectionMappings(store, project, st, settings, records, exposed)) {
        const rec = records.get(m.entityId)!;
        const action = actionFor(m.label, settings);
        const rid = store.rid(projectId, rec.id);
        let replacement = m.replacement;
        // Do not re-generate historical aliases when an old collection lacks its saved registry/resolver.
        // Its persisted canonical alias can still be used, and index/date/amount policies need no surrogate.
        if (
          action === "pseudonym" &&
          !NO_SURROGATE.has(m.label) &&
          m.label !== "DATE_TIME" &&
          m.label !== "DATE_OF_BIRTH" &&
          m.label !== "FINANCIAL_AMOUNT" &&
          (!assigned.has(rid) || !st.resolver.getEntity(rid))
        ) {
          if (m.original !== rec.canonical) continue;
          replacement = rec.pseudonym;
        }
        aliases.push(replyAlias(m, rec, settings, genericLabels, replacement));
      }
      return restoreAliases(text, aliases, exposed);
    },
  );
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
    const exposed = new Set<string>();
    const mappings = await collectionMappings(store, project, st, settings, recById, exposed);
    const genericLabels = new Set(PII_LABELS.map((label) => labelText(label, settings)));
    const matches = groupReplyAliases(
      mappings.map((m) => replyAlias(m, recById.get(m.entityId)!, settings, genericLabels)),
      exposed,
    );
    for (const m of mappings) {
      const match = matches.get(m.replacement);
      if (!match?.reversible) m.restoreAs = false;
      else m.restoreAs = match.ambiguous ? null : match.original;
    }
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
