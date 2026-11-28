// Maps ground-truth mention texts onto an engine's page text (whitespace-insensitive, k-th occurrence, word-boundary
// occurrences preferred). Shared by the bench worker (via Vite) and Node (run.mjs).

const WS = /\s/;
const WORDCH = /[\p{L}\p{N}]/u;

/** Whitespace-free copy of `text` with a map back to original offsets. */
export function noWsIndex(text) {
  const map = new Int32Array(text.length);
  let s = "";
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (WS.test(c)) continue;
    s += c;
    map[n++] = i;
  }
  return { s, map: map.subarray(0, n), text };
}

export const stripWs = (t) => t.replace(/\s+/g, "");

/**
 * Finds the k-th occurrence of `needle` (whitespace ignored) in the indexed page text. Occurrences on word boundaries
 * (no letter/digit right before/after in the original text) are preferred. Returns {start, end} in original offsets.
 */
export function findInIndex(idx, needle, k = 0) {
  const pool = occurrences(idx, needle);
  if (!pool.length) return null;
  const p = pool[Math.min(k, pool.length - 1)];
  return { ...p, occurrences: pool.length };
}

/** All occurrences [{start, end}] of `needle` (whitespace ignored); word-bounded ones only, if there are any. */
export function occurrences(idx, needle) {
  const nd = stripWs(needle);
  if (!nd) return [];
  const all = [];
  for (let p = idx.s.indexOf(nd); p >= 0; p = idx.s.indexOf(nd, p + 1)) all.push(p);
  if (!all.length) return null;
  const bounded = all.filter((p) => {
    const a = idx.map[p],
      b = idx.map[p + nd.length - 1] + 1;
    const before = a > 0 ? idx.text[a - 1] : " ";
    const after = b < idx.text.length ? idx.text[b] : " ";
    return !(WORDCH.test(before) && WORDCH.test(nd[0])) && !(WORDCH.test(after) && WORDCH.test(nd[nd.length - 1]));
  });
  const pool = bounded.length ? bounded : all;
  return pool.map((p) => ({ start: idx.map[p], end: idx.map[p + nd.length - 1] + 1 }));
}

/**
 * Occurrence rank of each GT mention among all occurrences of its text on its GT page (not just among mentions:
 * "Jabłońskiej" alone must not resolve to the one inside an earlier "Doroty Jabłońskiej"). Input: GT object and its
 * mentions [{page (1-based), start, text}]. Returns the mentions with `k`.
 */
export function rankByGtText(gt, mentions) {
  const pages = gt.plainText.split("\f");
  const offs = [];
  let o = 0;
  for (const p of pages) {
    offs.push(o);
    o += p.length + 1;
  }
  const idx = new Map();
  return mentions.map((m) => {
    let ix = idx.get(m.page);
    if (!ix) {
      ix = noWsIndex(pages[m.page - 1]);
      idx.set(m.page, ix);
    }
    const occ = occurrences(ix, m.text);
    const local = m.start - offs[m.page - 1];
    let k = occ.findIndex((x) => x.start === local);
    if (k < 0) k = occ.filter((x) => x.start < local).length;
    return { ...m, k };
  });
}

/**
 * Assigns occurrence ranks to GT mentions: k = number of earlier mentions on the same page with the same
 * whitespace-free text. Input: [{page (1-based), text, ...}] in GT order. Returns the same objects with `k`.
 */
export function rankMentions(mentions) {
  const seen = new Map();
  return mentions.map((m) => {
    const key = `${m.page}\u0000${stripWs(m.text)}`;
    const k = seen.get(key) ?? 0;
    seen.set(key, k + 1);
    return { ...m, k };
  });
}
