// Exact, case-sensitive replacement in plain text or Markdown. Source and output are separate so a restored
// name can never be mistaken for another alias in the same pass.
export interface RestoreReplyResult {
  text: string;
  restored: number;
  ambiguous: number;
  /** Unknown tokens matching the standard [LABEL_N] format. Invented natural-language aliases are indistinguishable from prose. */
  unmapped: number;
}

export interface ReplyAlias {
  replacement: string;
  original: string;
  entityId: string;
  canonical: string;
  reversible: boolean;
}

interface Match {
  entityId: string;
  original: string;
  canonical: string;
  reversible: boolean;
  ambiguous: boolean;
}

interface Node {
  next: Map<string, Node>;
  match?: Match;
}

const startsWord = /^[\p{L}\p{M}\p{N}]/u;
const endsWord = /[\p{L}\p{M}\p{N}]$/u;

// Common joiners distinguish Markdown punctuation from a compound name, domain or email address.
// An English possessive stays attached to the restored name.
const left = /(?<=[\p{L}\p{M}\p{N}]|[\p{L}\p{M}\p{N}][_.@+'’-])/uy;
const right = /(?:[\p{L}\p{M}\p{N}]|[_.@+-][\p{L}\p{M}\p{N}]|['’](?!s(?![\p{L}\p{M}\p{N}]))[\p{L}\p{M}\p{N}])/uy;
function completeName(source: string, start: number, end: number): boolean {
  left.lastIndex = start;
  right.lastIndex = end;
  const value = source.slice(start, end);
  return !(startsWord.test(value) && left.test(source)) && !(endsWord.test(value) && right.test(source));
}

/** Resolve conflicting spellings once, using the same rules for a live collection and an exported key. */
export function groupReplyAliases(aliases: Iterable<ReplyAlias>, exposed?: ReadonlySet<string>): Map<string, Match> {
  const matches = new Map<string, Match>();
  for (const alias of aliases) {
    if (!alias.replacement.trim()) continue;
    const current = matches.get(alias.replacement);
    if (!current) {
      matches.set(alias.replacement, { ...alias, ambiguous: exposed?.has(alias.replacement) ?? false });
    } else {
      if (current.entityId !== alias.entityId || current.reversible !== alias.reversible) current.ambiguous = true;
      if (current.original !== alias.original) current.original = current.canonical;
      current.reversible ||= alias.reversible;
    }
  }
  return matches;
}

const tokenShape = /^\[[A-Z][A-Z0-9_]*_\d+\]$/;
const escapedToken = /\\?\[([A-Z](?:[A-Z0-9_]|\\_)*)\\?\]/g;

/**
 * Markdown writers and converters such as pandoc escape placeholders as \[PERSON\_NAME\_1\]. Spell those plainly so they
 * restore. Only clearly escaped forms change: both brackets escaped or an escaped underscore. A literal backslash before
 * a placeholder, as in C:\Users\[USERNAME_1], is kept.
 */
export function unescapeTokens(text: string): string {
  return text.replace(escapedToken, (whole: string, inner: string) => {
    if (!(whole.startsWith("\\[") && whole.endsWith("\\]")) && !inner.includes("\\_")) return whole;
    const token = `[${inner.replaceAll("\\_", "_")}]`;
    return tokenShape.test(token) ? token : whole;
  });
}

export function restoreAliases(
  input: string,
  aliases: Iterable<ReplyAlias>,
  exposed?: ReadonlySet<string>,
): RestoreReplyResult {
  const text = unescapeTokens(input);
  const root: Node = { next: new Map() };
  for (const [replacement, match] of groupReplyAliases(aliases, exposed)) {
    let node = root;
    for (let i = 0; i < replacement.length; i++) {
      const char = replacement[i];
      let child = node.next.get(char);
      if (!child) {
        child = { next: new Map() };
        node.next.set(char, child);
      }
      node = child;
    }
    node.match = match;
  }
  const result: RestoreReplyResult = { text: input, restored: 0, ambiguous: 0, unmapped: 0 };
  const pieces: string[] = [];
  const indexed = /\[[A-Z][A-Z0-9_]*_\d+\]/y;
  let copied = 0;
  for (let start = 0; start < text.length; ) {
    let node: Node | undefined = root;
    let matched: Match | undefined;
    let end = start;
    for (let i = start; i < text.length; i++) {
      node = node.next.get(text[i]);
      if (!node) break;
      if (node.match && completeName(text, start, i + 1)) {
        matched = node.match;
        end = i + 1;
      }
    }
    if (text[start] === "[") {
      indexed.lastIndex = start;
      const token = indexed.exec(text);
      if (token && indexed.lastIndex > end) {
        result.unmapped++;
        start = indexed.lastIndex;
        continue;
      }
    }
    if (!matched) {
      start++;
      continue;
    }
    if (matched.reversible && matched.ambiguous) result.ambiguous++;
    else if (matched.reversible) {
      pieces.push(text.slice(copied, start), matched.original);
      copied = end;
      result.restored++;
    }
    start = end;
  }
  if (result.restored) result.text = pieces.join("") + text.slice(copied);
  return result;
}
