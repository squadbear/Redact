import type { Rect } from "../pdf/geometry.ts";
import { type RestoreReplyResult, restoreAliases, unescapeTokens } from "../pseudo/restore.ts";
import type { PiiLabel } from "../types.ts";

/** Offsets refer to the reviewed source text, after any document-format projection. */
export interface RequestMention {
  start: number;
  end: number;
  entityId: string;
  label: string;
  canonical: string;
  original?: string;
  /** The dominant mention's spelling when a union of overlapping spans is replaced. */
  variant?: string;
  /** The number the viewer's Preview shows for this entity. The approved copy reuses it when it is free. */
  index?: number;
}

export interface RequestPart {
  text: string;
  mentions: RequestMention[];
}

export interface Identity {
  id: string;
  label: string;
  index: number;
  canonical: string;
  variants: string[];
  note?: string;
}

export interface CollectionView {
  id: string;
  name: string;
  namespace: string;
  revision: number;
  identities: Identity[];
  counters: Record<string, number>;
}

export type IdentityChoice = "new" | { reuse: string };

export interface RequestDraft {
  question: RequestPart;
  sources: RequestPart[];
  collection?: CollectionView;
  choices?: Record<string, IdentityChoice | undefined>;
}

export type SourceReview = {
  marks: Array<{ start: number; end: number; label: PiiLabel; status: "accepted" | "rejected" }>;
} & (
  | { version: 1; projectionHash: string }
  | {
      version: 2;
      nativeTextHash: string;
      pdf?: { excludedPages: number[]; areas: Array<{ page: number; rect: Rect }> };
    }
);

export interface SourceReference {
  id: string;
  format: "txt" | "md" | "pdf" | "docx";
  sha256: string;
  /** The neutral filename and digest of the reviewed copy that was delivered. */
  exported?: { name: string; sha256: string };
  path?: string;
  review?: SourceReview;
}

export interface RenderedRequest {
  text: string;
  aliases: Record<string, string>;
  /** Collection identities created or explicitly linked in this review. */
  identities: Identity[];
  collectionRevision?: number;
}

export const reviewedMarkdownName = "Reviewed.md";

export interface Approval extends RenderedRequest {
  requestId: string;
  sources: SourceReference[];
  companion?: { name: typeof reviewedMarkdownName; sha256: string };
  collectionId?: string;
  predecessorId?: string;
}

const namespacePattern = /^[A-Z][A-Z0-9]{3,31}$/;
export const labelPattern = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;
/** Placeholders carry no namespace: `[PERSON_NAME_1]`. They mean something only together with their review ID. */
export const tokenPattern = /^\[([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)_([1-9]\d*)\]$/;

const tokenFor = (label: string, index: number) => `[${label}_${index}]`;
/** A remembered identity's private key in its collection. It never appears in outgoing text. */
const identityId = (namespace: string, label: string, index: number) => `[${namespace}_${label}_${index}]`;

/** Generate the exact outgoing text and its private restoration data in the same traversal. */
export function renderRequest(
  draft: RequestDraft,
  onReplacement?: (mention: RequestMention, token: string, collectionIdentityId?: string) => void,
): RenderedRequest {
  const { collection } = draft;
  if (collection && !namespacePattern.test(collection.namespace)) throw new Error("Invalid collection namespace.");
  const parts = [draft.question, ...draft.sources];
  const reserved = new Set<string>();
  // Restore also reads Markdown-escaped spellings such as \[PERSON\_NAME\_1\], so those count as taken too.
  for (const p of parts)
    for (const text of [p.text, unescapeTokens(p.text)])
      for (const m of text.matchAll(/\[[A-Z][A-Z0-9_]*_\d+\]/g)) reserved.add(m[0]);
  // One number sequence per label. With a collection it continues the collection's numbers, so a placeholder used
  // only in this review never equals a remembered identity's. Without one, each entity keeps the number Preview
  // showed, and an entity that can't (a literal collision) gets a number above all of them.
  const counters = new Map(Object.entries(collection?.counters ?? {}));
  if (!collection)
    for (const p of parts)
      for (const m of p.mentions)
        if (Number.isSafeInteger(m.index) && (m.index as number) > (counters.get(m.label) ?? 0))
          counters.set(m.label, m.index as number);
  const used = new Set<string>();
  const existing = new Map(collection?.identities.map((e) => [e.id, e]));
  const changed = new Map<string, Identity>();
  const tokenByIdentity = new Map<string, string>();
  const assigned = new Map<string, { token: string; label: string; identity?: Identity }>();
  const aliases: Record<string, string> = {};

  function nextIndex(label: string): number {
    let index = counters.get(label) ?? 0;
    do {
      index++;
    } while (reserved.has(tokenFor(label, index)));
    counters.set(label, index);
    return index;
  }

  function previewToken(m: RequestMention): string | undefined {
    if (collection || !Number.isSafeInteger(m.index) || (m.index as number) < 1) return undefined;
    const token = tokenFor(m.label, m.index as number);
    return reserved.has(token) || used.has(token) ? undefined : token;
  }

  function assign(m: RequestMention) {
    const choice = Object.hasOwn(draft.choices ?? {}, m.entityId) ? draft.choices?.[m.entityId] : undefined;
    let identity: Identity | undefined;
    if (choice && !collection) throw new Error("Choose a collection to remember an identity.");
    if (choice && collection) {
      if (choice === "new") {
        const index = nextIndex(m.label);
        identity = {
          id: identityId(collection.namespace, m.label, index),
          label: m.label,
          index,
          canonical: m.canonical,
          variants: [],
        };
      } else {
        const saved = changed.get(choice.reuse) ?? existing.get(choice.reuse);
        if (!saved || saved.label !== m.label) throw new Error("The selected identity is unavailable for this label.");
        identity = changed.get(saved.id) ?? { ...saved, variants: [...saved.variants] };
      }
      changed.set(identity.id, identity);
    }
    // A literal spelling in these sources must survive restoration. Use a request-local token
    // for an existing identity when its collection token appears literally in the input.
    let token = identity ? tokenByIdentity.get(identity.id) : undefined;
    if (!token) {
      token = identity ? tokenFor(m.label, identity.index) : previewToken(m);
      if (!token || reserved.has(token)) token = tokenFor(m.label, nextIndex(m.label));
      if (identity) tokenByIdentity.set(identity.id, token);
    }
    used.add(token);
    aliases[token] = identity?.canonical ?? m.canonical;
    return { token, label: m.label, identity };
  }

  function renderPart(part: RequestPart): string {
    const pieces: string[] = [];
    let pos = 0;
    for (const m of [...part.mentions].sort((a, b) => a.start - b.start)) {
      if (
        !Number.isInteger(m.start) ||
        !Number.isInteger(m.end) ||
        m.start < pos ||
        m.end <= m.start ||
        m.end > part.text.length
      )
        throw new Error("Review spans overlap or fall outside the source.");
      if (!m.entityId || !m.canonical.trim() || !labelPattern.test(m.label))
        throw new Error("Invalid reviewed identity.");
      const original = part.text.slice(m.start, m.end);
      if (m.original !== undefined && original !== m.original) throw new Error("The reviewed source has changed.");
      const assignment = assigned.get(m.entityId) ?? assign(m);
      if (assignment.label !== m.label) throw new Error("A reviewed identity has conflicting labels.");
      assigned.set(m.entityId, assignment);
      const variant = m.variant ?? original;
      if (assignment.identity && !assignment.identity.variants.includes(variant))
        assignment.identity.variants.push(variant);
      onReplacement?.(m, assignment.token, assignment.identity?.id);
      pieces.push(part.text.slice(pos, m.start), assignment.token);
      pos = m.end;
    }
    return pieces.join("") + part.text.slice(pos);
  }

  const question = renderPart(draft.question);
  const sections: string[] = [];
  if (question) sections.push("Question\n" + question);
  draft.sources.forEach((source, index) => {
    const text = renderPart(source);
    if (text) sections.push(`Source ${index + 1}\n${text}`);
  });
  if (sections.length) sections.unshift("Preserve bracketed placeholders exactly in your reply.");
  return {
    text: sections.join("\n\n"),
    aliases,
    identities: [...changed.values()],
    ...(collection ? { collectionRevision: collection.revision } : {}),
  };
}

export function restoreRequest(aliases: Readonly<Record<string, string>>, reply: string): RestoreReplyResult {
  return restoreAliases(
    reply,
    Object.entries(aliases).map(([token, value]) => ({
      replacement: token,
      canonical: value,
      original: value,
      entityId: token,
      reversible: true,
    })),
  );
}
