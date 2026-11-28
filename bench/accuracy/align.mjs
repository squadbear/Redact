// Character alignment between the GT plainText and text extracted from the real file.
// Only letters and digits are aligned (whitespace, punctuation, hyphenation and line breaks differ between the two
// and do not matter for "is this PII masked"). Characters are NFKC-normalized one by one (ligatures -> letters).
//
// alnumStream(text) -> { s: string of alnum chars, pos: Int32Array stream index -> text offset }
// alignStreams(a, b) -> { aToB: Int32Array, bToA: Int32Array } (-1 = unmatched), monotonic (LCS-like)
//   Myers O((N+M)D) diff with full trace for D <= MAX_D; otherwise anchored greedy alignment on unique 24-grams.

const ALNUM = /[\p{L}\p{N}]/u;

export function alnumStream(text) {
  const chars = [];
  const pos = [];
  for (let i = 0; i < text.length; i++) {
    let c = text[i];
    const cc = c.charCodeAt(0);
    if (cc >= 0xd800 && cc <= 0xdbff && i + 1 < text.length) {
      c = text.slice(i, i + 2);
    }
    if (cc < 128) {
      if ((cc >= 48 && cc <= 57) || (cc >= 65 && cc <= 90) || (cc >= 97 && cc <= 122)) {
        chars.push(c);
        pos.push(i);
      }
    } else {
      const n = c.normalize("NFKC");
      for (const ch of n)
        if (ALNUM.test(ch)) {
          chars.push(ch);
          pos.push(i);
        }
    }
    if (c.length === 2) i++;
  }
  return { s: chars.join(""), arr: chars, pos: Int32Array.from(pos) };
}

const MAX_D = 3000;

function myers(a, b, aOff, bOff, aToB, bToA) {
  const N = a.length,
    M = b.length;
  const max = N + M;
  if (max === 0) return true;
  const off = max + 1;
  const V = new Int32Array(2 * max + 3);
  const trace = [];
  let found = -1;
  for (let d = 0; d <= Math.min(max, MAX_D); d++) {
    trace.push(V.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && V[off + k - 1] < V[off + k + 1])) x = V[off + k + 1];
      else x = V[off + k - 1] + 1;
      let y = x - k;
      while (x < N && y < M && a[x] === b[y]) {
        x++;
        y++;
      }
      V[off + k] = x;
      if (x >= N && y >= M) {
        found = d;
        break;
      }
    }
    if (found >= 0) break;
  }
  if (found < 0) return false;
  // backtrack
  let x = N,
    y = M;
  for (let d = found; d > 0; d--) {
    const Vp = trace[d]; // snapshot BEFORE step d, covering k in [-d-1, d+1] -> index k + d + 1
    const get = (k) => Vp[k + d + 1];
    const k = x - y;
    let prevK;
    if (k === -d || (k !== d && get(k - 1) < get(k + 1))) prevK = k + 1;
    else prevK = k - 1;
    const prevX = get(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
      aToB[aOff + x] = bOff + y;
      bToA[bOff + y] = aOff + x;
    }
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    aToB[aOff + x] = bOff + y;
    bToA[bOff + y] = aOff + x;
  }
  return true;
}

// Fallback for very different sequences: anchors = 24-grams unique in both; LIS over anchor pairs; extend each
// anchor both ways; Myers inside the gaps when small.
function anchored(a, b, aOff, bOff, aToB, bToA) {
  const K = 24;
  const ga = new Map(),
    gb = new Map();
  for (let i = 0; i + K <= a.length; i++) {
    const g = a.slice(i, i + K);
    ga.set(g, ga.has(g) ? -1 : i);
  }
  for (let j = 0; j + K <= b.length; j++) {
    const g = b.slice(j, j + K);
    gb.set(g, gb.has(g) ? -1 : j);
  }
  const pairs = [];
  for (const [g, i] of ga) {
    if (i < 0) continue;
    const j = gb.get(g);
    if (j != null && j >= 0) pairs.push([i, j]);
  }
  pairs.sort((p, q) => p[0] - q[0]);
  // LIS on j
  const tails = [],
    tailIdx = [],
    prev = new Int32Array(pairs.length).fill(-1);
  for (let t = 0; t < pairs.length; t++) {
    const j = pairs[t][1];
    let lo = 0,
      hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid] < j) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = j;
    tailIdx[lo] = t;
    prev[t] = lo > 0 ? tailIdx[lo - 1] : -1;
  }
  const chain = [];
  for (let t = tailIdx[tails.length - 1] ?? -1; t >= 0; t = prev[t]) chain.push(pairs[t]);
  chain.reverse();
  let ai = 0,
    bj = 0;
  for (const [i0, j0] of chain) {
    if (i0 < ai || j0 < bj) continue;
    // gap before anchor
    const ga2 = a.slice(ai, i0),
      gb2 = b.slice(bj, j0);
    if (ga2.length && gb2.length && ga2.length + gb2.length < 20000) myers(ga2, gb2, aOff + ai, bOff + bj, aToB, bToA);
    let i = i0,
      j = j0;
    while (i < a.length && j < b.length && a[i] === b[j]) {
      aToB[aOff + i] = bOff + j;
      bToA[bOff + j] = aOff + i;
      i++;
      j++;
    }
    ai = i;
    bj = j;
  }
  const ga2 = a.slice(ai),
    gb2 = b.slice(bj);
  if (ga2.length && gb2.length && ga2.length + gb2.length < 20000) myers(ga2, gb2, aOff + ai, bOff + bj, aToB, bToA);
}

/** Aligns alnum stream a (GT) with b (extracted). Optional segments: [[aStart,aEnd,bStart,bEnd],...] aligned separately. */
export function alignStreams(a, b, segments = null) {
  const aToB = new Int32Array(a.length).fill(-1);
  const bToA = new Int32Array(b.length).fill(-1);
  const segs = segments ?? [[0, a.length, 0, b.length]];
  let fallbacks = 0;
  for (const [as, ae, bs, be] of segs) {
    const sa = a.slice(as, ae),
      sb = b.slice(bs, be);
    // trim common prefix/suffix first (fast path)
    let p = 0;
    while (p < sa.length && p < sb.length && sa[p] === sb[p]) {
      aToB[as + p] = bs + p;
      bToA[bs + p] = as + p;
      p++;
    }
    let q = 0;
    while (q < sa.length - p && q < sb.length - p && sa[sa.length - 1 - q] === sb[sb.length - 1 - q]) {
      aToB[ae - 1 - q] = be - 1 - q;
      bToA[be - 1 - q] = ae - 1 - q;
      q++;
    }
    const ma = sa.slice(p, sa.length - q),
      mb = sb.slice(p, sb.length - q);
    if (!ma.length || !mb.length) continue;
    if (!myers(ma, mb, as + p, bs + p, aToB, bToA)) {
      fallbacks++;
      anchored(ma, mb, as + p, bs + p, aToB, bToA);
    }
  }
  // Residual passes: text that moved (pdfkit draws footers first, columns, rotated pages) is not matched by a
  // monotonic alignment. Align the leftovers of both sides with each other; keep only runs of >= 4 chars.
  for (let pass = 0; pass < 2; pass++) {
    const ra = [],
      rb = [];
    for (let i = 0; i < aToB.length; i++) if (aToB[i] < 0) ra.push(i);
    for (let j = 0; j < bToA.length; j++) if (bToA[j] < 0) rb.push(j);
    if (ra.length < 4 || rb.length < 4) break;
    const sa = ra.map((i) => a[i]),
      sb = rb.map((j) => b[j]);
    const tA = new Int32Array(sa.length).fill(-1),
      tB = new Int32Array(sb.length).fill(-1);
    if (!myers(sa, sb, 0, 0, tA, tB)) anchored(sa, sb, 0, 0, tA, tB);
    let added = 0;
    for (let i = 0; i < tA.length; ) {
      if (tA[i] < 0) {
        i++;
        continue;
      }
      let e = i + 1;
      while (e < tA.length && tA[e] === tA[e - 1] + 1) e++;
      if (e - i >= 4)
        for (let k = i; k < e; k++) {
          aToB[ra[k]] = rb[tA[k]];
          bToA[rb[tA[k]]] = ra[k];
          added++;
        }
      i = e;
    }
    if (!added) break;
  }
  let matched = 0;
  for (let i = 0; i < aToB.length; i++) if (aToB[i] >= 0) matched++;
  return { aToB, bToA, matched, fallbacks };
}
