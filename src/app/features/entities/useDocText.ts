// Document texts for context snippets in side panels. Small LRU (texts of 500-page documents are ~3 MB each), shared
// across components; loads lazily through services.getContent.
import { useEffect, useState } from "react";
import { services } from "@/services";

const MAX = 4;
const cache = new Map<string, Promise<string | undefined>>();

function load(docId: string): Promise<string | undefined> {
  let p = cache.get(docId);
  if (p) {
    cache.delete(docId);
    cache.set(docId, p);
    return p;
  }
  p = services.getContent(docId).then(
    (c) => c?.text,
    () => undefined,
  );
  cache.set(docId, p);
  while (cache.size > MAX) cache.delete(cache.keys().next().value as string);
  return p;
}

/** Drops cached texts of deleted documents (added for cleanup). */
export function forgetDocTexts(docIds: Iterable<string>): void {
  for (const id of docIds) cache.delete(id);
}

export function useDocText(docId: string | undefined, enabled = true): string | undefined {
  const [text, setText] = useState<{ id: string; text?: string }>();
  useEffect(() => {
    if (!docId || !enabled) return;
    let alive = true;
    void load(docId).then((t) => {
      if (alive) setText({ id: docId, text: t });
    });
    return () => {
      alive = false;
    };
  }, [docId, enabled]);
  return text && text.id === docId ? text.text : undefined;
}

/** ~`width` chars of context on each side, cut at whitespace, newlines flattened. */
export function snippet(
  text: string,
  start: number,
  end: number,
  width = 48,
): { before: string; hit: string; after: string } {
  let a = Math.max(0, start - width),
    b = Math.min(text.length, end + width);
  if (a > 0) {
    const sp = text.indexOf(" ", a);
    if (sp > 0 && sp < start) a = sp + 1;
  }
  if (b < text.length) {
    const sp = text.lastIndexOf(" ", b);
    if (sp > end) b = sp;
  }
  const flat = (s: string) => s.replace(/[\s\f]+/g, " ");
  return {
    before: (a > 0 ? "…" : "") + flat(text.slice(a, start)),
    hit: flat(text.slice(start, end)),
    after: flat(text.slice(end, b)) + (b < text.length ? "…" : ""),
  };
}
