// Minimal ZIP (OPC package) reader/writer tuned for DOCX anonymization.
//
// - Reading parses the central directory only; entries are inflated lazily, so images, fonts and embedded objects
//   are never decompressed.
// - Writing copies untouched entries *raw* (still compressed, CRC from the central directory) and deflates only the
//   parts we rewrote. Compared with fflate unzipSync + zipSync this avoids inflating/re-deflating media and keeps
//   untouched parts byte-identical (see research/docx.md for numbers).
// - Inflate/deflate use the native DecompressionStream/CompressionStream("deflate-raw") when available (browsers,
//   workers, Node >= 21) and fall back to fflate.
//
// Pure TS (no DOM, no Node APIs).

import { deflateSync, inflateSync } from "fflate";

export interface ZipEntry {
  name: string;
  /** 0 = stored, 8 = deflate. */
  method: number;
  flags: number;
  crc: number;
  compressedSize: number;
  size: number;
  /** DOS time/date of the entry (copied to the output). */
  dosTime: number;
  dosDate: number;
  /** Offset of the local file header. */
  localOffset: number;
  /** Offset of the compressed data (computed from the local header). */
  dataOffset: number;
}

export class ZipError extends Error {}

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_EOCD64_LOC = 0x07064b50;
const SIG_CD = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

const utf8 = new TextDecoder("utf-8");
const utf8Enc = new TextEncoder();

export class ZipArchive {
  readonly bytes: Uint8Array;
  readonly entries: ZipEntry[];
  private readonly byName: Map<string, ZipEntry>;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.entries = readCentralDirectory(bytes);
    this.byName = new Map(this.entries.map((e) => [e.name, e]));
  }

  has(name: string): boolean {
    return this.byName.has(name);
  }
  get(name: string): ZipEntry | undefined {
    return this.byName.get(name);
  }

  /** Compressed bytes of an entry (a view, no copy). */
  raw(e: ZipEntry): Uint8Array {
    return this.bytes.subarray(e.dataOffset, e.dataOffset + e.compressedSize);
  }

  /** Uncompressed bytes of an entry. */
  async read(name: string, inflater: Inflater = defaultInflater): Promise<Uint8Array> {
    const e = this.byName.get(name);
    if (!e) throw new ZipError(`no such entry: ${name}`);
    return readEntry(this, e, inflater);
  }

  readSync(name: string): Uint8Array {
    const e = this.byName.get(name);
    if (!e) throw new ZipError(`no such entry: ${name}`);
    if (e.method === 0) return this.raw(e);
    if (e.method === 8) return inflateSync(this.raw(e), { out: new Uint8Array(e.size) });
    throw new ZipError(`unsupported compression method ${e.method} for ${e.name}`);
  }
}

async function readEntry(z: ZipArchive, e: ZipEntry, inflater: Inflater): Promise<Uint8Array> {
  if (e.method === 0) return z.raw(e);
  if (e.method === 8) return inflater(z.raw(e), e.size);
  throw new ZipError(`unsupported compression method ${e.method} for ${e.name}`);
}

function readCentralDirectory(b: Uint8Array): ZipEntry[] {
  if (b.length >= 8 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) {
    throw new ZipError("OLE compound file: a password-protected DOCX or a legacy .doc, not an OOXML package");
  }
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  // EOCD: scan backwards (comment up to 64 KiB)
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError("not a ZIP file (no end of central directory)");
  let count = dv.getUint16(eocd + 10, true);
  let cdSize = dv.getUint32(eocd + 12, true);
  let cdOffset = dv.getUint32(eocd + 16, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || dv.getUint32(loc, true) !== SIG_EOCD64_LOC) throw new ZipError("ZIP64 locator missing");
    const e64 = Number(dv.getBigUint64(loc + 8, true));
    if (dv.getUint32(e64, true) !== SIG_EOCD64) throw new ZipError("ZIP64 EOCD missing");
    count = Number(dv.getBigUint64(e64 + 32, true));
    cdSize = Number(dv.getBigUint64(e64 + 40, true));
    cdOffset = Number(dv.getBigUint64(e64 + 48, true));
  }
  if (cdOffset + cdSize > b.length) throw new ZipError("truncated ZIP (central directory out of range)");
  const out: ZipEntry[] = [];
  let p = cdOffset;
  for (let k = 0; k < count; k++) {
    if (dv.getUint32(p, true) !== SIG_CD) throw new ZipError(`bad central directory entry #${k}`);
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const dosTime = dv.getUint16(p + 12, true);
    const dosDate = dv.getUint16(p + 14, true);
    const crc = dv.getUint32(p + 16, true);
    let compressedSize = dv.getUint32(p + 20, true);
    let size = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    let localOffset = dv.getUint32(p + 42, true);
    const name = utf8.decode(b.subarray(p + 46, p + 46 + nameLen));
    // ZIP64 extended information extra field
    if (size === 0xffffffff || compressedSize === 0xffffffff || localOffset === 0xffffffff) {
      let x = p + 46 + nameLen;
      const xe = x + extraLen;
      while (x + 4 <= xe) {
        const id = dv.getUint16(x, true);
        const len = dv.getUint16(x + 2, true);
        if (id === 0x0001) {
          let q = x + 4;
          if (size === 0xffffffff) {
            size = Number(dv.getBigUint64(q, true));
            q += 8;
          }
          if (compressedSize === 0xffffffff) {
            compressedSize = Number(dv.getBigUint64(q, true));
            q += 8;
          }
          if (localOffset === 0xffffffff) {
            localOffset = Number(dv.getBigUint64(q, true));
          }
          break;
        }
        x += 4 + len;
      }
    }
    if (flags & 1) throw new ZipError(`encrypted ZIP entry: ${name}`);
    if (dv.getUint32(localOffset, true) !== SIG_LOCAL) throw new ZipError(`bad local header for ${name}`);
    const dataOffset = localOffset + 30 + dv.getUint16(localOffset + 26, true) + dv.getUint16(localOffset + 28, true);
    if (dataOffset + compressedSize > b.length) throw new ZipError(`truncated entry ${name}`);
    out.push({ name, method, flags, crc, compressedSize, size, dosTime, dosDate, localOffset, dataOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// inflate / deflate
// ---------------------------------------------------------------------------------------------------------------

export type Inflater = (raw: Uint8Array, size: number) => Promise<Uint8Array>;
export type Deflater = (data: Uint8Array, level: number) => Promise<Uint8Array>;

const hasNativeStreams =
  typeof DecompressionStream === "function" &&
  typeof CompressionStream === "function" &&
  (() => {
    try {
      new DecompressionStream("deflate-raw" as CompressionFormat);
      return true;
    } catch {
      return false;
    }
  })();

async function streamThrough(
  data: Uint8Array,
  ts: TransformStream<Uint8Array, Uint8Array>,
  sizeHint: number,
): Promise<Uint8Array> {
  const writer = ts.writable.getWriter();
  void writer
    .write(data as Uint8Array<ArrayBuffer>)
    .then(() => writer.close())
    .catch(() => {});
  const reader = ts.readable.getReader();
  let out = new Uint8Array(sizeHint > 0 ? sizeHint : Math.max(1024, data.length * 4));
  let len = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (len + value.length > out.length) {
      const grown = new Uint8Array(Math.max(out.length * 2, len + value.length));
      grown.set(out.subarray(0, len));
      out = grown;
    }
    out.set(value, len);
    len += value.length;
  }
  return len === out.length ? out : out.subarray(0, len);
}

export const fflateInflater: Inflater = async (raw, size) => inflateSync(raw, { out: new Uint8Array(size) });
export const nativeInflater: Inflater = (raw, size) =>
  streamThrough(
    raw,
    new DecompressionStream("deflate-raw" as CompressionFormat) as TransformStream<Uint8Array, Uint8Array>,
    size,
  );
export const fflateDeflater: Deflater = async (data, level) =>
  deflateSync(data, { level: Math.max(0, Math.min(9, level)) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 });
/** Native deflate (zlib default level, ~6); `level` is ignored. */
export const nativeDeflater: Deflater = (data) =>
  streamThrough(
    data,
    new CompressionStream("deflate-raw" as CompressionFormat) as TransformStream<Uint8Array, Uint8Array>,
    0,
  );

export const defaultInflater: Inflater = hasNativeStreams ? nativeInflater : fflateInflater;
export const defaultDeflater: Deflater = hasNativeStreams ? nativeDeflater : fflateDeflater;

// ---------------------------------------------------------------------------------------------------------------
// CRC-32 (slicing-by-8)
// ---------------------------------------------------------------------------------------------------------------

const CRC_TABLES: Uint32Array[] = (() => {
  const t0 = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t0[n] = c >>> 0;
  }
  const tables = [t0];
  for (let k = 1; k < 8; k++) {
    const prev = tables[k - 1];
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) t[n] = (prev[n] >>> 8) ^ t0[prev[n] & 0xff];
    tables.push(t);
  }
  return tables;
})();

export function crc32(data: Uint8Array): number {
  const [t0, t1, t2, t3, t4, t5, t6, t7] = CRC_TABLES;
  let c = 0xffffffff;
  let i = 0;
  const n = data.length;
  const n8 = n - (n % 8);
  for (; i < n8; i += 8) {
    const a = c ^ (data[i] | (data[i + 1] << 8) | (data[i + 2] << 16) | (data[i + 3] << 24));
    c =
      t7[a & 0xff] ^
      t6[(a >>> 8) & 0xff] ^
      t5[(a >>> 16) & 0xff] ^
      t4[a >>> 24] ^
      t3[data[i + 4]] ^
      t2[data[i + 5]] ^
      t1[data[i + 6]] ^
      t0[data[i + 7]];
  }
  for (; i < n; i++) c = t0[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------------------------------------------------------
// writer
// ---------------------------------------------------------------------------------------------------------------

export type ZipOutEntry =
  /** Copy an entry of `from` verbatim (no inflate/deflate). */
  | { name: string; copy: ZipEntry; from: ZipArchive }
  /** New content; deflated unless `store`. `like` supplies the timestamp. */
  | { name: string; data: Uint8Array; store?: boolean; like?: ZipEntry };

/** Fixed timestamp for new entries (1980-01-01 00:00) -> deterministic output. */
const DOS_EPOCH_DATE = (0 << 9) | (1 << 5) | 1;

/**
 * Writes a ZIP archive. Entries are written in the given order (put "[Content_Types].xml" first, as Office does).
 * No data descriptors, no ZIP64 (throws above 4 GiB / 65535 entries — far beyond any DOCX limit we accept).
 */
export async function writeZip(
  entries: ZipOutEntry[],
  opts: { level?: number; deflater?: Deflater } = {},
): Promise<Uint8Array> {
  const level = opts.level ?? 6;
  const deflater = opts.deflater ?? defaultDeflater;
  if (entries.length > 0xffff) throw new ZipError("too many entries for a non-ZIP64 archive");
  interface Prepared {
    nameBytes: Uint8Array;
    method: number;
    flags: number;
    crc: number;
    size: number;
    data: Uint8Array;
    dosTime: number;
    dosDate: number;
    offset: number;
  }
  const prepared: Prepared[] = [];
  let offset = 0;
  for (const e of entries) {
    const nameBytes = utf8Enc.encode(e.name);
    // bit 11: UTF-8 names; never set bit 3 (data descriptor) since sizes are known
    const flagsUtf8 = /[^\x20-\x7e]/.test(e.name) ? 0x0800 : 0;
    let p: Prepared;
    if ("copy" in e) {
      const c = e.copy;
      p = {
        nameBytes,
        method: c.method,
        flags: (c.flags & 0x0006) | flagsUtf8,
        crc: c.crc,
        size: c.size,
        data: e.from.raw(c),
        dosTime: c.dosTime,
        dosDate: c.dosDate,
        offset,
      };
    } else {
      const store = e.store || e.data.length < 64;
      const data = store ? e.data : await deflater(e.data, level);
      p = {
        nameBytes,
        method: store ? 0 : 8,
        flags: flagsUtf8,
        crc: crc32(e.data),
        size: e.data.length,
        data,
        dosTime: e.like?.dosTime ?? 0,
        dosDate: e.like?.dosDate ?? DOS_EPOCH_DATE,
        offset,
      };
    }
    prepared.push(p);
    offset += 30 + nameBytes.length + p.data.length;
  }
  const cdStart = offset;
  let cdSize = 0;
  for (const p of prepared) cdSize += 46 + p.nameBytes.length;
  const total = cdStart + cdSize + 22;
  if (total > 0xffffffff) throw new ZipError("archive too large for a non-ZIP64 writer");
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  let q = 0;
  for (const p of prepared) {
    dv.setUint32(q, SIG_LOCAL, true);
    dv.setUint16(q + 4, 20, true);
    dv.setUint16(q + 6, p.flags, true);
    dv.setUint16(q + 8, p.method, true);
    dv.setUint16(q + 10, p.dosTime, true);
    dv.setUint16(q + 12, p.dosDate, true);
    dv.setUint32(q + 14, p.crc, true);
    dv.setUint32(q + 18, p.data.length, true);
    dv.setUint32(q + 22, p.size, true);
    dv.setUint16(q + 26, p.nameBytes.length, true);
    dv.setUint16(q + 28, 0, true);
    out.set(p.nameBytes, q + 30);
    out.set(p.data, q + 30 + p.nameBytes.length);
    q += 30 + p.nameBytes.length + p.data.length;
  }
  for (const p of prepared) {
    dv.setUint32(q, SIG_CD, true);
    dv.setUint16(q + 4, 20, true);
    dv.setUint16(q + 6, 20, true);
    dv.setUint16(q + 8, p.flags, true);
    dv.setUint16(q + 10, p.method, true);
    dv.setUint16(q + 12, p.dosTime, true);
    dv.setUint16(q + 14, p.dosDate, true);
    dv.setUint32(q + 16, p.crc, true);
    dv.setUint32(q + 20, p.data.length, true);
    dv.setUint32(q + 24, p.size, true);
    dv.setUint16(q + 28, p.nameBytes.length, true);
    // extra, comment, disk, internal attrs = 0
    dv.setUint32(q + 38, 0, true); // external attrs
    dv.setUint32(q + 42, p.offset, true);
    out.set(p.nameBytes, q + 46);
    q += 46 + p.nameBytes.length;
  }
  dv.setUint32(q, SIG_EOCD, true);
  dv.setUint16(q + 8, prepared.length, true);
  dv.setUint16(q + 10, prepared.length, true);
  dv.setUint32(q + 12, cdSize, true);
  dv.setUint32(q + 16, cdStart, true);
  return out;
}
