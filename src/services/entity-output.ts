// Render reviewed replacements and their restoration mappings.
import { applyReplacements } from "../core/pseudo/apply";
import {
  actionFor,
  labelText,
  makeSettings,
  type PseudoSettings,
  redactText,
  renderReplacement,
} from "../core/pseudo/policy";
import { groupReplyAliases, type ReplyAlias, restoreAliases } from "../core/pseudo/restore";
import { APPLIED_STATUSES, type OutputMode, PII_LABELS, type PiiLabel } from "../core/types";
import type { DocReplacement, EntityRecord, ProjectRecord, RestoreReplyMode } from "./contracts";
import { type EntityStore, stripUndefined } from "./entity-store";

/** Key file content (originals and replacements). Serialized / encrypted by src/services/vault.ts. */
export interface KeyFileData {
  version: 1;
  projectName: string;
  exportedAt: string;
  entities: Array<{
    id: string;
    label: PiiLabel;
    canonical: string;
    variants: string[];
    ignored?: boolean;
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
  const live = mentions.filter((m) => !m.entityId || !entities.get(m.entityId)?.ignored);
  const sourceById = new Map(live.map((m) => [m.id, m]));
  const { replacements } = applyReplacements(content.text, live, (m, original) => {
    const entity = m.entityId ? entities.get(m.entityId) : undefined;
    return renderReplacement({ text: original, label: m.label, entity }, settings);
  });
  if (exposed) {
    // A placeholder can also be literal text that was kept, rejected, ignored or excluded elsewhere.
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
    const settings = outputSettings(proj.settings.output, modeOverride);
    const replacements = await documentOutput(store, docId, proj, settings);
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
): ReplyAlias {
  const action = actionFor(row.label, settings);
  const replacement = row.replacement;
  return {
    entityId: rec.id,
    canonical: rec.canonical,
    original: rec.canonical,
    replacement,
    reversible:
      action === "indexed" &&
      replacement !== row.original &&
      !genericLabels.has(replacement) &&
      replacement !== redactText(row.original, settings) &&
      settings.indexedTemplate.includes("{n}"),
  };
}

/** Restore indexed tokens using the current collection. */
export async function restoreAgentReply(store: EntityStore, projectId: string, text: string, mode?: RestoreReplyMode) {
  const db = store.db;
  return db.transaction("r", [db.projects, db.documents, db.contents, db.mentions, db.entities], async () => {
    const project = await store.project(projectId);
    const settings = outputSettings(project.settings.output, mode);
    const records = new Map((await db.entities.where("projectId").equals(projectId).toArray()).map((e) => [e.id, e]));
    const genericLabels = new Set(PII_LABELS.map((label) => labelText(label, settings)));
    const aliases: ReplyAlias[] = [];
    const exposed = new Set<string>();
    for (const m of await collectionMappings(store, project, settings, records, exposed)) {
      const rec = records.get(m.entityId)!;
      aliases.push(replyAlias(m, rec, settings, genericLabels));
    }
    return restoreAliases(text, aliases, exposed);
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
    const settings = outputSettings(project.settings.output, modeOverride);
    const recs = await store.db.entities.where("projectId").equals(projectId).toArray();
    const recById = new Map(recs.map((r) => [r.id, r]));
    const entities: KeyFileData["entities"] = [];
    for (const r of recs.sort((a, b) => a.label.localeCompare(b.label) || a.index - b.index)) {
      entities.push(
        stripUndefined({
          id: r.id,
          label: r.label,
          canonical: r.canonical,
          variants: r.variants,
          ignored: r.ignored || undefined,
        }),
      );
    }
    const exposed = new Set<string>();
    const mappings = await collectionMappings(store, project, settings, recById, exposed);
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
    return {
      version: 1,
      projectName: project.name,
      exportedAt: new Date().toISOString(),
      entities,
      mappings,
      mode: settings.mode,
    };
  });
}
