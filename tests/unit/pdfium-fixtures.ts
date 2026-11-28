// Hand-written PDFs for the PDFium engine tests: a minimal object writer with classic or stream cross-references,
// incremental revisions and the standard security handler (RC4, 128 bit, revision 3), because the cases here
// (owner-password encryption, an earlier revision, carriers that pdf-lib cannot write) need control over the bytes,
// without qpdf or another PDF tool. All values are invented; 44051401359 is the published example PESEL.
import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";

const PAD = Buffer.from("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a", "hex");

function rc4(key: Buffer, data: Buffer): Buffer {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
    out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

const md5 = (...parts: Buffer[]) => createHash("md5").update(Buffer.concat(parts)).digest();
const padPw = (pw: string) => Buffer.concat([Buffer.from(pw, "latin1"), PAD]).subarray(0, 32);

/** Standard security handler, V2 R3, 128-bit RC4 (ISO 32000-1, 7.6.3.3 algorithms 2, 3 and 5). */
class Rc4Security {
  readonly key: Buffer;
  readonly o: Buffer;
  readonly u: Buffer;
  readonly p = -3904; // printing and copying not allowed
  constructor(owner: string, user: string, id: Buffer) {
    let h = md5(padPw(owner || user));
    for (let i = 0; i < 50; i++) h = md5(h);
    const okey = h.subarray(0, 16);
    let o = rc4(okey, padPw(user));
    for (let i = 1; i <= 19; i++) o = rc4(Buffer.from(okey.map((b) => b ^ i)), o);
    this.o = o;
    const pb = Buffer.alloc(4);
    pb.writeInt32LE(this.p);
    let k = md5(padPw(user), o, pb, id);
    for (let i = 0; i < 50; i++) k = md5(k.subarray(0, 16));
    this.key = k.subarray(0, 16);
    let u = rc4(this.key, md5(PAD, id));
    for (let i = 1; i <= 19; i++) u = rc4(Buffer.from(this.key.map((b) => b ^ i)), u);
    this.u = Buffer.concat([u, Buffer.alloc(16)]);
  }
  objectKey(num: number, gen = 0): Buffer {
    const b = Buffer.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, gen & 255, (gen >> 8) & 255]);
    return md5(this.key, b).subarray(0, 16);
  }
  dict(): string {
    return `<< /Filter /Standard /V 2 /R 3 /Length 128 /P ${this.p} /O <${this.o.toString("hex")}> /U <${this.u.toString("hex")}> >>`;
  }
}

/** Helpers handed to an object body builder: strings and streams are encrypted with the object's key if needed. */
export interface ObjHelpers {
  /** A PDF string (hex): UTF-16BE with BOM when the text is not Latin-1-only ASCII. */
  str(text: string): string;
  /** A stream object body; `dict` holds the other keys without the outer << >> ("/Type /XObject ..."). */
  stream(dict: string, data: string | Buffer, opts?: { deflate?: boolean }): Buffer;
}

type Body = (h: ObjHelpers) => string | Buffer;

/**
 * Objects are numbered from 1 in the order of add(); revisions replace or add objects in an incremental update.
 * Object 1 must be the catalog.
 */
export class RawPdf {
  readonly objects: Body[] = [];
  readonly revisions: Map<number, Body>[] = [];

  add(body: Body): number {
    this.objects.push(body);
    return this.objects.length;
  }

  /** Reserves an object number to fill later with set() (for forward references). */
  reserve(): number {
    return this.add(() => "null");
  }

  set(num: number, body: Body): void {
    this.objects[num - 1] = body;
  }

  /** An incremental update replacing (or adding) the given objects. */
  revise(objs: Map<number, Body>): void {
    this.revisions.push(objs);
  }

  save(
    opts: { xrefStream?: boolean; encrypt?: { owner: string; user?: string }; info?: number; junkBefore?: string } = {},
  ): Uint8Array {
    const id = createHash("md5").update("pseudoano-test-file").digest();
    const sec = opts.encrypt ? new Rc4Security(opts.encrypt.owner, opts.encrypt.user ?? "", id) : null;
    const chunks: Buffer[] = [];
    let len = 0;
    const push = (b: Buffer | string) => {
      const buf = typeof b === "string" ? Buffer.from(b, "latin1") : b;
      chunks.push(buf);
      len += buf.length;
    };
    const head = Buffer.from(opts.junkBefore ?? "", "latin1");
    push(head);
    push("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n");
    const base = head.length;
    let size = this.objects.length + 1;
    let encNum = 0;
    if (sec) encNum = size++;
    const helpers = (num: number): ObjHelpers => {
      const k = sec && num !== encNum ? sec.objectKey(num) : null;
      return {
        str(text) {
          const ascii = /^[\x20-\x7e]*$/.test(text);
          const raw = ascii
            ? Buffer.from(text, "latin1")
            : Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, "utf16le").swap16()]);
          return `<${(k ? rc4(k, raw) : raw).toString("hex")}>`;
        },
        stream(dict, data, o = {}) {
          let raw = typeof data === "string" ? Buffer.from(data, "latin1") : data;
          let filter = "";
          if (o.deflate) {
            raw = deflateSync(raw);
            filter = " /Filter /FlateDecode";
          }
          const body = k ? rc4(k, raw) : raw;
          return Buffer.concat([
            Buffer.from(`<< ${dict}${filter} /Length ${body.length} >>\nstream\n`, "latin1"),
            body,
            Buffer.from("\nendstream", "latin1"),
          ]);
        },
      };
    };
    const writeObj = (num: number, body: Body, offsets: Map<number, number>) => {
      offsets.set(num, len - base);
      push(`${num} 0 obj\n`);
      push(body(helpers(num)));
      push("\nendobj\n");
    };
    const writeXref = (offsets: Map<number, number>, prev: number | null, first: boolean) => {
      const xrefAt = len - base;
      const trailerKeys = `/Size ${size} /Root 1 0 R${opts.info ? ` /Info ${opts.info} 0 R` : ""}${sec ? ` /Encrypt ${encNum} 0 R` : ""} /ID [<${id.toString("hex")}> <${id.toString("hex")}>]${prev !== null ? ` /Prev ${prev}` : ""}`;
      const nums = [...offsets.keys()].sort((a, b) => a - b);
      if (opts.xrefStream) {
        // one more object: the cross-reference stream itself (not encrypted)
        const self = size++;
        offsets.set(self, xrefAt);
        const all = first ? [0, ...nums, self] : [...nums, self];
        const rows: Buffer[] = [];
        const index: number[] = [];
        for (const n of all.sort((a, b) => a - b)) {
          const r = Buffer.alloc(6);
          if (n === 0) {
            r[0] = 0;
            r.writeUInt32BE(0, 1);
            r[5] = 255;
          } else {
            r[0] = 1;
            r.writeUInt32BE(offsets.get(n) ?? 0, 1);
            r[5] = 0;
          }
          rows.push(r);
          index.push(n, 1);
        }
        const data = deflateSync(Buffer.concat(rows));
        push(
          `${self} 0 obj\n<< /Type /XRef ${trailerKeys.replace(`/Size ${size - 1}`, `/Size ${size}`)} /W [1 4 1] /Index [${index.join(" ")}] /Filter /FlateDecode /Length ${data.length} >>\nstream\n`,
        );
        push(data);
        push("\nendstream\nendobj\n");
      } else {
        let s = "xref\n";
        if (first) s += "0 1\n0000000000 65535 f \n";
        for (const n of nums) s += `${n} 1\n${String(offsets.get(n)).padStart(10, "0")} 00000 n \n`;
        push(`${s}trailer\n<< ${trailerKeys} >>\n`);
      }
      push(`startxref\n${xrefAt}\n%%EOF\n`);
      return xrefAt;
    };
    const offsets = new Map<number, number>();
    this.objects.forEach((body, i) => {
      writeObj(i + 1, body, offsets);
    });
    if (sec) writeObj(encNum, () => sec.dict(), offsets);
    let prev = writeXref(offsets, null, true);
    for (const rev of this.revisions) {
      const ro = new Map<number, number>();
      for (const [num, body] of rev) writeObj(num, body, ro);
      prev = writeXref(ro, prev, false);
    }
    return new Uint8Array(Buffer.concat(chunks));
  }
}

/** A one-page document with Helvetica (not embedded) and the given content stream; returns writer and object ids. */
export function simplePage(content: string, opts: { mediaBox?: string; pageExtra?: string } = {}) {
  const pdf = new RawPdf();
  const catalog = pdf.reserve();
  const pages = pdf.reserve();
  const font = pdf.add(() => "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const contents = pdf.add((h) => h.stream("", content));
  const page = pdf.add(
    () =>
      `<< /Type /Page /Parent ${pages} 0 R /MediaBox ${opts.mediaBox ?? "[0 0 595 842]"} /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${contents} 0 R ${opts.pageExtra ?? ""} >>`,
  );
  pdf.set(catalog, () => `<< /Type /Catalog /Pages ${pages} 0 R >>`);
  pdf.set(pages, () => `<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`);
  return { pdf, catalog, pages, font, contents, page };
}

/** "(text) Tj" escaping for WinAnsi literal strings. */
export const lit = (s: string) => `(${s.replace(/([()\\])/g, "\\$1")})`;

/** A tiny RGB PNG: grey with a pure red block (the "secret" area); for pdf-lib's embedPng. */
export function redBlockPng(w: number, h: number, block: [number, number, number, number]): Buffer {
  const [bx, by, bw, bh] = block;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const red = x >= bx && x < bx + bw && y >= by && y < by + bh;
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = red ? 255 : 200;
      raw[o + 1] = red ? 0 : 200;
      raw[o + 2] = red ? 0 : 200;
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const l = Buffer.alloc(4);
    l.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([l, body, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** One page of `lines` lines of invoice-like text (Helvetica), encrypted with RC4 (owner password, optional user). */
export function encryptedPdf(encrypt: { owner: string; user?: string }, lines = 30, extra = ""): Uint8Array {
  const { pdf } = simplePage(
    [
      ...Array.from(
        { length: lines },
        (_, i) =>
          `BT /F1 10 Tf 50 ${800 - 20 * i} Td ${lit(`Wiersz ${i + 1}: Faktura dla Bursztyn sp. z o.o., numer FV/2025/03/${i}`)} Tj ET`,
      ),
      extra ? `BT /F1 10 Tf 50 ${790 - 20 * lines} Td ${lit(extra)} Tj ET` : "",
    ].join("\n"),
  );
  return pdf.save({ encrypt });
}

/** `bytes` with a free-text annotation on page 1 without an appearance stream (the engine generates one). */
export async function withFreeText(bytes: Uint8Array, contents: string, author: string): Promise<Uint8Array> {
  const d = await PDFDocument.load(bytes);
  const page = d.getPage(0);
  const annot = d.context.register(
    d.context.obj({
      Type: "Annot",
      Subtype: "FreeText",
      Rect: [300, 60, 560, 90],
      Contents: PDFString.of(contents),
      T: PDFString.of(author),
      DA: PDFString.of("/Helv 11 Tf 0 g"),
    }),
  );
  const annots = page.node.Annots() ?? d.context.obj([]);
  annots.push(annot);
  page.node.set(PDFName.of("Annots"), annots);
  return d.save();
}
