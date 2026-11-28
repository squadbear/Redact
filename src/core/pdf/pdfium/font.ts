// Minimal TrueType reader for the replacement-text font: advance width per character and "has a glyph", from the
// `head`, `hhea`, `hmtx` and `cmap` (formats 4 and 12) tables. Enough to fit a label into a box before PDFium draws
// it; PDFium itself embeds the font file and maps characters to glyphs.

export interface FontMetrics {
  unitsPerEm: number;
  /** Advance width of `cp` in em (the .notdef advance when the font has no glyph for it). */
  advance(cp: number): number;
  hasGlyph(cp: number): boolean;
}

export class FontParseError extends Error {
  constructor(message: string) {
    super(`The replacement font could not be read: ${message}`);
    this.name = "FontParseError";
  }
}

/** Parses a TrueType / OpenType (glyf or CFF outlines) font file. Throws FontParseError on a malformed file. */
export function parseTrueType(bytes: Uint8Array): FontMetrics {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const need = (off: number, len: number) => {
    if (off < 0 || off + len > bytes.byteLength) throw new FontParseError("truncated table");
  };
  need(0, 12);
  const sfnt = v.getUint32(0);
  if (sfnt !== 0x00010000 && sfnt !== 0x4f54544f && sfnt !== 0x74727565)
    throw new FontParseError("not a TrueType font");
  const numTables = v.getUint16(4);
  const tables = new Map<string, { off: number; len: number }>();
  need(12, numTables * 16);
  for (let i = 0; i < numTables; i++) {
    const r = 12 + 16 * i;
    const tag = String.fromCharCode(bytes[r], bytes[r + 1], bytes[r + 2], bytes[r + 3]);
    const off = v.getUint32(r + 8),
      len = v.getUint32(r + 12);
    need(off, len);
    tables.set(tag, { off, len });
  }
  const table = (tag: string) => {
    const t = tables.get(tag);
    if (!t) throw new FontParseError(`no ${tag} table`);
    return t;
  };

  const head = table("head");
  need(head.off, 54);
  const unitsPerEm = v.getUint16(head.off + 18) || 1000;
  const hhea = table("hhea");
  need(hhea.off, 36);
  const numberOfHMetrics = v.getUint16(hhea.off + 34);
  const hmtx = table("hmtx");
  need(hmtx.off, 4 * numberOfHMetrics);
  if (!numberOfHMetrics) throw new FontParseError("no horizontal metrics");
  const advanceOf = (gid: number) => v.getUint16(hmtx.off + 4 * Math.min(gid, numberOfHMetrics - 1));

  const lookup = cmapLookup(v, table("cmap"), need);
  const cache = new Map<number, number>();
  return {
    unitsPerEm,
    hasGlyph: (cp) => lookup(cp) > 0,
    advance(cp) {
      let a = cache.get(cp);
      if (a === undefined) {
        a = advanceOf(lookup(cp)) / unitsPerEm;
        cache.set(cp, a);
      }
      return a;
    },
  };
}

/** Code point -> glyph id from the best Unicode subtable (format 12 preferred, then 4); 0 when unmapped. */
function cmapLookup(
  v: DataView,
  cmap: { off: number; len: number },
  need: (off: number, len: number) => void,
): (cp: number) => number {
  need(cmap.off, 4);
  const n = v.getUint16(cmap.off + 2);
  need(cmap.off + 4, 8 * n);
  let f4 = -1,
    f12 = -1;
  for (let i = 0; i < n; i++) {
    const r = cmap.off + 4 + 8 * i;
    const platform = v.getUint16(r),
      encoding = v.getUint16(r + 2);
    const off = cmap.off + v.getUint32(r + 4);
    // Unicode platform, or Windows Unicode BMP (1) / full repertoire (10)
    const unicode = platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10));
    if (!unicode) continue;
    need(off, 2);
    const format = v.getUint16(off);
    if (format === 12 && f12 < 0) f12 = off;
    else if (format === 4 && f4 < 0) f4 = off;
  }
  if (f12 >= 0) {
    need(f12, 16);
    const groups = v.getUint32(f12 + 12);
    need(f12 + 16, 12 * groups);
    return (cp) => {
      let lo = 0,
        hi = groups - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const g = f12 + 16 + 12 * mid;
        const start = v.getUint32(g),
          end = v.getUint32(g + 4);
        if (cp < start) hi = mid - 1;
        else if (cp > end) lo = mid + 1;
        else return v.getUint32(g + 8) + (cp - start);
      }
      return 0;
    };
  }
  if (f4 < 0) throw new FontParseError("no Unicode cmap");
  need(f4, 14);
  const segX2 = v.getUint16(f4 + 6);
  const segs = segX2 >> 1;
  const ends = f4 + 14;
  const starts = ends + segX2 + 2;
  const deltas = starts + segX2;
  const ranges = deltas + segX2;
  need(ends, 4 * segX2 + 2);
  return (cp) => {
    if (cp > 0xffff) return 0;
    let lo = 0,
      hi = segs - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const end = v.getUint16(ends + 2 * mid);
      const start = v.getUint16(starts + 2 * mid);
      if (cp > end) lo = mid + 1;
      else if (cp < start) hi = mid - 1;
      else {
        const delta = v.getInt16(deltas + 2 * mid);
        const ro = v.getUint16(ranges + 2 * mid);
        if (!ro) return (cp + delta) & 0xffff;
        const at = ranges + 2 * mid + ro + 2 * (cp - start);
        if (at + 2 > v.byteLength) return 0;
        const gid = v.getUint16(at);
        return gid ? (gid + delta) & 0xffff : 0;
      }
    }
    return 0;
  };
}
