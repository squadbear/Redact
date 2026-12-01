import { type ReplyAlias, restoreAliases } from "../core/pseudo/restore";
import { decrypt, isEnvelope, unwrapKeyFile } from "./vault";

export class KeyPassphraseRequiredError extends Error {
  constructor() {
    super("Enter the passphrase used to export this key file.");
  }
}

const INVALID_KEY = "Choose a JSON or CSV restoration key exported by Redact.";
const invalid = (): never => {
  throw new Error(INVALID_KEY);
};

interface Mapping {
  entityId: string;
  label: string;
  original: string;
  replacement: string;
  restoreAs?: string | false | null;
}

interface KeyEntity {
  canonical?: string;
  pseudonym?: string;
}

function keyAlias(row: Mapping, entity: KeyEntity | undefined): ReplyAlias {
  const indexed = /^\[([A-Z][A-Z0-9_]*)_\d+\]$/.exec(row.replacement)?.[1] === row.label;
  // Earlier exports omitted the policy and collision information. Only a standard indexed token or the entity's
  // recorded pseudonym demonstrates identity. A custom mask or a shared label might otherwise look like a name.
  const knownPseudonym =
    row.replacement === entity?.pseudonym && !/^\[[A-Z][A-Z0-9_]*\]$|^[█\s]+$/.test(row.replacement);
  const legacy = row.restoreAs === undefined;
  const original =
    typeof row.restoreAs === "string" ? row.restoreAs : indexed && entity?.canonical ? entity.canonical : row.original;
  return {
    // Old CSV keys have no canonical spelling. Different originals for one alias must remain ambiguous.
    entityId: legacy && !entity?.canonical ? JSON.stringify([row.entityId, row.original]) : row.entityId,
    canonical: entity?.canonical ?? original,
    replacement: row.replacement,
    original,
    reversible: legacy ? (indexed || knownPseudonym) && row.replacement !== row.original : row.restoreAs !== false,
  };
}

function jsonAliases(parsed: unknown, exposed: Set<string>): ReplyAlias[] {
  const data = unwrapKeyFile(parsed);
  if (data.version !== 1 || !Array.isArray(data.mappings) || !Array.isArray(data.entities)) return invalid();
  const entities = new Map<string, KeyEntity>();
  const legacy = data.mappings.some((m) => m?.restoreAs === undefined);
  for (const entity of data.entities) {
    if (
      !entity ||
      typeof entity.id !== "string" ||
      typeof entity.canonical !== "string" ||
      ("pseudonym" in entity && typeof entity.pseudonym !== "string")
    )
      return invalid();
    entities.set(entity.id, entity);
    if (legacy && entity.ignored) {
      exposed.add(entity.canonical);
      if (Array.isArray(entity.variants))
        for (const name of entity.variants) if (typeof name === "string") exposed.add(name);
    }
  }
  return data.mappings.map((m) => {
    if (
      !m ||
      typeof m.original !== "string" ||
      typeof m.replacement !== "string" ||
      typeof m.label !== "string" ||
      !entities.has(m.entityId)
    )
      return invalid();
    if (m.restoreAs !== undefined && m.restoreAs !== null && m.restoreAs !== false && typeof m.restoreAs !== "string")
      return invalid();
    if (m.restoreAs === null) exposed.add(m.replacement);
    return keyAlias(m, entities.get(m.entityId));
  });
}

/** Consume one complete CSV field at a time, including quoted CRLFs and doubled quotes. */
function* csvRows(csv: string): Generator<string[], void> {
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|\r|\n|$)/y;
  let row: string[] = [];
  while (true) {
    const match = field.exec(csv);
    if (!match) return invalid();
    row.push(match[1] === undefined ? match[2] : match[1].replaceAll('""', '"'));
    if (match[3] === ",") continue;
    if (row.length > 1 || row[0] !== "") yield row;
    if (field.lastIndex === csv.length) return;
    row = [];
  }
}

// Old spreadsheet-safe CSVs prefix formula-looking values with an apostrophe, indistinguishable from a
// literal apostrophe. New keys escape literal leading apostrophes as well and can round-trip either spelling.
const guarded = /^'[=+\-@\t\r]/;
function csvAliases(csv: string, exposed: Set<string>): ReplyAlias[] {
  const rows = csvRows(csv);
  const header = rows.next().value;
  if (!header || new Set(header).size !== header.length) return invalid();
  const columns = new Map(header.map((name, index) => [name, index]));
  for (const name of ["original", "replacement", "label", "entity_id"]) if (!columns.has(name)) return invalid();
  const modern = columns.has("restore_status");
  if (modern !== columns.has("restore_as")) return invalid();
  const aliases: ReplyAlias[] = [];
  for (const row of rows) {
    if (row.length !== header.length) return invalid();
    const cell = (name: string) => row[columns.get(name)!] ?? "";
    const value = (name: string) => {
      const s = cell(name);
      return guarded.test(s) || (modern && s.startsWith("''")) ? s.slice(1) : s;
    };
    const m: Mapping = {
      entityId: value("entity_id"),
      label: value("label"),
      original: value("original"),
      replacement: value("replacement"),
    };
    if (!m.entityId || !m.label) return invalid();
    if (modern) {
      switch (cell("restore_status")) {
        case "matched":
          m.restoreAs = value("restore_as");
          if (!m.restoreAs) return invalid();
          break;
        case "irreversible":
          m.restoreAs = false;
          break;
        case "ambiguous":
          m.restoreAs = null;
          exposed.add(m.replacement);
          break;
        default:
          return invalid();
      }
    } else if (guarded.test(cell("original")) || guarded.test(cell("replacement"))) {
      exposed.add(m.replacement);
    }
    aliases.push(keyAlias(m, { pseudonym: value("entity_pseudonym") }));
  }
  return aliases;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return invalid();
  }
}

/** Reads only the exported file. No secret, mapping or reply is imported into collection storage. */
export async function restoreReplyWithKey(file: File, reply: string, passphrase?: string) {
  if (file.size > 200 * 1024 * 1024) throw new Error("The key file is too large.");
  let text = (await file.text()).replace(/^\uFEFF/, "");
  let parsed = text.trimStart().startsWith("{") ? parseJson(text) : undefined;
  if (isEnvelope(parsed)) {
    if (!passphrase) throw new KeyPassphraseRequiredError();
    text = new TextDecoder().decode(await decrypt(parsed, passphrase));
    parsed = text.trimStart().startsWith("{") ? parseJson(text) : undefined;
  }
  const exposed = new Set<string>();
  const aliases = parsed === undefined ? csvAliases(text, exposed) : jsonAliases(parsed, exposed);
  return restoreAliases(reply, aliases, exposed);
}
