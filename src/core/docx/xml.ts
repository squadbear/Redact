// Minimal, allocation-light XML pull scanner for OOXML parts.
//
// Why not DOMParser: it does not exist in Web Workers (verified in Chromium, see research/docx.md), and a DOM of a
// 500-page document.xml costs ~10x the source size in memory. OOXML parts are machine-written, namespace-prefixed
// and never use DTDs or custom entities, so a pull scanner that reports tag events with *source offsets* is enough
// and lets the rewriter splice the original string (untouched bytes stay byte-identical).
//
// Pure TS: no DOM, no Node APIs. Works in workers, Node and tests.
//
//   const sc = new XmlScanner(xml);
//   for (let t = sc.next(); t !== TOK_EOF; t = sc.next()) {
//     if (t === TOK_OPEN) { sc.name; sc.selfClosing; sc.start; sc.end; sc.attr("w:val") }
//     else if (t === TOK_CLOSE) { sc.name; sc.start; sc.end }
//   }
//
// Text between tags is not reported as tokens: callers that need element content take the range between the open
// tag's `end` and the close tag's `start` (see `contentRange` users in extract.ts). This keeps the hot loop small.

export const TOK_EOF = 0;
export const TOK_OPEN = 1;
export const TOK_CLOSE = 2;
export type XmlToken = typeof TOK_EOF | typeof TOK_OPEN | typeof TOK_CLOSE;

const GT = 62; // >
const SLASH = 47; // /
const BANG = 33; // !
const QMARK = 63; // ?
const DQ = 34; // "
const SQ = 39; // '
const EQ = 61; // =

function isNameEnd(c: number): boolean {
  // whitespace, '/', '>'
  return c === 32 || c === 9 || c === 10 || c === 13 || c === SLASH || c === GT;
}

/** A located attribute: `valueStart..valueEnd` is the escaped value (without quotes) in the source string. */
export interface XmlAttr {
  name: string;
  value: string;
  valueStart: number;
  valueEnd: number;
}

export class XmlError extends Error {}

/**
 * Pull scanner over an XML string. After `next()` returns TOK_OPEN or TOK_CLOSE, `name`, `start` (index of '<')
 * and `end` (index after '>') describe the tag; for TOK_OPEN `selfClosing` tells whether it was `<x/>`.
 * Comments, processing instructions, CDATA sections and DOCTYPE are skipped.
 */
export class XmlScanner {
  readonly src: string;
  pos = 0;
  name = "";
  start = 0;
  end = 0;
  selfClosing = false;
  /** Offsets of the attribute area of the last open tag (between the name and '>' or '/>'). */
  attrStart = 0;
  attrEnd = 0;

  constructor(src: string, from = 0) {
    this.src = src;
    this.pos = from;
  }

  next(): XmlToken {
    const s = this.src;
    const n = s.length;
    for (;;) {
      const lt = s.indexOf("<", this.pos);
      if (lt < 0 || lt + 1 >= n) {
        this.pos = n;
        return TOK_EOF;
      }
      const c1 = s.charCodeAt(lt + 1);
      if (c1 === BANG) {
        // <!-- comment -->, <![CDATA[ ... ]]>, <!DOCTYPE ...>
        if (s.startsWith("<!--", lt)) {
          const e = s.indexOf("-->", lt + 4);
          if (e < 0) throw new XmlError(`unterminated comment at ${lt}`);
          this.pos = e + 3;
        } else if (s.startsWith("<![CDATA[", lt)) {
          const e = s.indexOf("]]>", lt + 9);
          if (e < 0) throw new XmlError(`unterminated CDATA at ${lt}`);
          this.pos = e + 3;
        } else {
          const e = s.indexOf(">", lt + 2);
          if (e < 0) throw new XmlError(`unterminated declaration at ${lt}`);
          this.pos = e + 1;
        }
        continue;
      }
      if (c1 === QMARK) {
        const e = s.indexOf("?>", lt + 2);
        if (e < 0) throw new XmlError(`unterminated processing instruction at ${lt}`);
        this.pos = e + 2;
        continue;
      }
      if (c1 === SLASH) {
        const e = s.indexOf(">", lt + 2);
        if (e < 0) throw new XmlError(`unterminated end tag at ${lt}`);
        let ne = lt + 2;
        while (ne < e && !isNameEnd(s.charCodeAt(ne))) ne++;
        this.name = s.slice(lt + 2, ne);
        this.start = lt;
        this.end = e + 1;
        this.pos = e + 1;
        return TOK_CLOSE;
      }
      // open tag: scan name, then attributes honouring quotes ('>' may legally appear inside attribute values)
      let i = lt + 1;
      while (i < n && !isNameEnd(s.charCodeAt(i))) i++;
      this.name = s.slice(lt + 1, i);
      this.attrStart = i;
      let quote = 0;
      for (; i < n; i++) {
        const c = s.charCodeAt(i);
        if (quote) {
          if (c === quote) quote = 0;
        } else if (c === DQ || c === SQ) quote = c;
        else if (c === GT) break;
      }
      if (i >= n) throw new XmlError(`unterminated start tag at ${lt}`);
      this.selfClosing = s.charCodeAt(i - 1) === SLASH;
      this.attrEnd = this.selfClosing ? i - 1 : i;
      this.start = lt;
      this.end = i + 1;
      this.pos = i + 1;
      return TOK_OPEN;
    }
  }

  /** Raw (still escaped) value of attribute `qname` on the last open tag, or undefined. */
  rawAttr(qname: string): string | undefined {
    const r = this.attrRange(qname);
    return r ? this.src.slice(r[0], r[1]) : undefined;
  }

  /** Decoded value of attribute `qname` on the last open tag, or undefined. */
  attr(qname: string): string | undefined {
    const r = this.attrRange(qname);
    return r ? decodeXml(this.src.slice(r[0], r[1])) : undefined;
  }

  /** [valueStart, valueEnd) of attribute `qname` on the last open tag. */
  attrRange(qname: string): [number, number] | undefined {
    return findAttr(this.src, this.attrStart, this.attrEnd, qname);
  }

  /** All attributes of the last open tag. */
  attrs(): XmlAttr[] {
    return parseAttrs(this.src, this.attrStart, this.attrEnd);
  }

  /**
   * Skips to the matching close tag of the element just opened (must not be self-closing) and returns the index of
   * its '<'. The scanner is left positioned after that close tag; `start`/`end` describe it.
   */
  skipElement(): number {
    let depth = 1;
    for (;;) {
      const t = this.next();
      if (t === TOK_EOF) throw new XmlError("unexpected EOF while skipping element");
      if (t === TOK_OPEN) {
        if (!this.selfClosing) depth++;
      } else if (--depth === 0) return this.start;
    }
  }
}

/** Finds attribute `qname` between `from` and `to` (an open tag's attribute area). Returns the value range. */
export function findAttr(s: string, from: number, to: number, qname: string): [number, number] | undefined {
  let i = from;
  while (i < to) {
    let c = s.charCodeAt(i);
    while (i < to && (c === 32 || c === 9 || c === 10 || c === 13)) c = s.charCodeAt(++i);
    if (i >= to) return undefined;
    const ns = i;
    while (i < to && (c = s.charCodeAt(i)) !== EQ && c !== 32 && c !== 9 && c !== 10 && c !== 13) i++;
    const ne = i;
    while (i < to && s.charCodeAt(i) !== EQ) i++;
    i++;
    while (i < to && (c = s.charCodeAt(i)) !== DQ && c !== SQ) i++;
    const q = s.charCodeAt(i);
    const vs = i + 1;
    const ve = s.indexOf(q === SQ ? "'" : '"', vs);
    if (ve < 0 || ve > to) return undefined;
    if (ne - ns === qname.length && s.startsWith(qname, ns)) return [vs, ve];
    i = ve + 1;
  }
  return undefined;
}

export function parseAttrs(s: string, from: number, to: number): XmlAttr[] {
  const out: XmlAttr[] = [];
  let i = from;
  while (i < to) {
    let c = s.charCodeAt(i);
    while (i < to && (c === 32 || c === 9 || c === 10 || c === 13)) c = s.charCodeAt(++i);
    if (i >= to) break;
    const ns = i;
    while (i < to && (c = s.charCodeAt(i)) !== EQ && c !== 32 && c !== 9 && c !== 10 && c !== 13) i++;
    const name = s.slice(ns, i);
    while (i < to && s.charCodeAt(i) !== EQ) i++;
    i++;
    while (i < to && (c = s.charCodeAt(i)) !== DQ && c !== SQ) i++;
    const q = s.charCodeAt(i);
    const vs = i + 1;
    const ve = s.indexOf(q === SQ ? "'" : '"', vs);
    if (ve < 0 || ve > to) break;
    out.push({ name, value: decodeXml(s.slice(vs, ve)), valueStart: vs, valueEnd: ve });
    i = ve + 1;
  }
  return out;
}

/** Local part of a qualified name: "w:t" -> "t". */
export function localName(qname: string): string {
  const i = qname.indexOf(":");
  return i < 0 ? qname : qname.slice(i + 1);
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const ENTITY_RE = /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g;

/** Decodes the 5 predefined entities and numeric character references (+ CDATA sections in element content). */
export function decodeXml(raw: string): string {
  if (raw.indexOf("&") < 0 && raw.indexOf("<") < 0) return raw;
  if (raw.indexOf("<![CDATA[") >= 0) {
    // rare in OOXML; decode piecewise
    let out = "";
    let i = 0;
    for (;;) {
      const c = raw.indexOf("<![CDATA[", i);
      if (c < 0) {
        out += decodeEntities(raw.slice(i));
        break;
      }
      out += decodeEntities(raw.slice(i, c));
      const e = raw.indexOf("]]>", c + 9);
      out += raw.slice(c + 9, e < 0 ? raw.length : e);
      if (e < 0) break;
      i = e + 3;
    }
    return out;
  }
  return decodeEntities(raw);
}

function decodeEntities(raw: string): string {
  if (raw.indexOf("&") < 0) return raw;
  return raw.replace(ENTITY_RE, (m, e: string) => {
    if (e.charCodeAt(0) === 35 /* # */) {
      const cp = e.charCodeAt(1) === 120 /* x */ ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return NAMED[e] ?? m;
  });
}

/** Escapes text for element content. */
export function escapeXmlText(s: string): string {
  if (!/[&<>\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s)) return s;
  return stripInvalidXmlChars(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Escapes text for a double-quoted attribute value (also tabs/newlines, which attribute normalization would eat). */
export function escapeXmlAttr(s: string): string {
  if (!/[&<>"\t\n\r\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s)) return s;
  return stripInvalidXmlChars(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/\t/g, "&#9;")
    .replace(/\n/g, "&#10;")
    .replace(/\r/g, "&#13;");
}

function stripInvalidXmlChars(s: string): string {
  // XML 1.0 forbids C0 controls except TAB, LF, CR.
  return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
}

/** Decodes an XML part's bytes: UTF-8 (default, BOM stripped) or UTF-16 LE/BE with BOM. */
export function decodeXmlBytes(bytes: Uint8Array): { xml: string; encoding: "utf-8" | "utf-16le" | "utf-16be" } {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { xml: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "utf-16le" };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { xml: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "utf-16be" };
  }
  // TextDecoder strips a UTF-8 BOM by default (ignoreBOM: false).
  return { xml: utf8Decoder.decode(bytes), encoding: "utf-8" };
}

const utf8Decoder = new TextDecoder("utf-8");
const utf8Encoder = new TextEncoder();

/** Encodes an (edited) part as UTF-8, fixing the XML declaration if the source was UTF-16. */
export function encodeXmlPart(xml: string, sourceEncoding: string): Uint8Array {
  if (sourceEncoding !== "utf-8") {
    xml = xml.replace(/^(<\?xml[^>]*?encoding=["'])[^"']*(["'])/, "$1UTF-8$2");
  }
  return utf8Encoder.encode(xml);
}

/** One splice of a source string: replace [start, end) with `text`. */
export interface XmlEdit {
  start: number;
  end: number;
  text: string;
}

/**
 * Applies non-overlapping edits to `src`. Edits fully contained in an earlier (wider) removal are dropped, so callers
 * may remove an element and independently edit text inside it. Pure insertions (start === end) at the same position
 * keep their input order. Throws on partial overlaps (a bug in the caller).
 */
export function applyEdits(src: string, edits: XmlEdit[]): string {
  if (edits.length === 0) return src;
  const sorted = edits
    .map((e, i) => ({ e, i }))
    .sort(
      (a, b) =>
        a.e.start - b.e.start ||
        // zero-width insertions first, then wider edits before the ones they contain
        Number(a.e.end !== a.e.start) - Number(b.e.end !== b.e.start) ||
        b.e.end - a.e.end ||
        a.i - b.i,
    )
    .map((x) => x.e);
  const out: string[] = [];
  let pos = 0;
  for (const e of sorted) {
    if (e.start < pos) {
      if (e.end <= pos) continue; // inside a previous wider edit
      throw new XmlError(`overlapping edits at ${e.start}..${e.end} (previous ended at ${pos})`);
    }
    out.push(src.slice(pos, e.start), e.text);
    pos = e.end;
  }
  out.push(src.slice(pos));
  return out.join("");
}
