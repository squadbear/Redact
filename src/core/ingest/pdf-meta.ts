// Hidden PDF carriers of personal data that are not part of the page text (Info dictionary, XMP packet, annotation
// authors/contents, form field values, bookmarks, attachment names) are read by the PDFium engine
// (src/core/pdf/pdfium/meta.ts) into a FieldList and reported to the UI as MetadataField[]; they are removed on export
// by the clean output. This file holds the engine-independent parts: the capped field list and the XMP parser.
import type { MetadataField } from "../../services/contracts";

const MAX_FIELDS = 200;
const MAX_VALUE = 500;
const DATE_KEY = /date$/i;

const clip = (s: string) => (s.length > MAX_VALUE ? s.slice(0, MAX_VALUE) + "…" : s);

/** Metadata fields, de-duplicated and capped in count and length (the engine's MetaSink). */
class FieldList {
  readonly list: MetadataField[] = [];
  private seen = new Set<string>();
  add(field: string, value: string | undefined | null): void {
    const v = (value ?? "").replace(/\s+/g, " ").trim();
    if (!v || this.list.length >= MAX_FIELDS) return;
    const key = `${field}\u0000${v}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.list.push({ field, value: clip(v) });
  }
}

/** Text values of an XMP packet with their property names ("dc:creator", "pdf:Producer"...). Dates and ids skipped. */
export function xmpValues(xml: string): Array<{ field: string; value: string }> {
  const out: Array<{ field: string; value: string }> = [];
  const skip = (name: string) =>
    DATE_KEY.test(name) || /^xmpMM:|^stEvt:|^stRef:|^x:|^rdf:|^xmlns/.test(name) || name === "xml:lang";
  const decode = (s: string) =>
    s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_m, e: string) =>
      e === "amp"
        ? "&"
        : e === "lt"
          ? "<"
          : e === "gt"
            ? ">"
            : e === "quot"
              ? '"'
              : e === "apos"
                ? "'"
                : String.fromCodePoint(
                    e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10),
                  ),
    );
  const stack: string[] = [];
  const re = /<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<[?!][^>]*>|([^<]+)/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    if (m[5] !== undefined) {
      const v = decode(m[5]).trim();
      const prop = [...stack].reverse().find((n) => !n.startsWith("rdf:") && !n.startsWith("x:"));
      if (v && prop && !skip(prop)) out.push({ field: prop, value: v });
      continue;
    }
    if (!m[2]) continue;
    if (m[1]) {
      const i = stack.lastIndexOf(m[2]);
      if (i >= 0) stack.length = i;
      continue;
    }
    if (m[3]) {
      for (const a of m[3].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        const v = decode(a[2] ?? a[3] ?? "").trim();
        if (v && a[1].includes(":") && !skip(a[1])) out.push({ field: a[1], value: v });
      }
    }
    if (!m[4]) stack.push(m[2]);
  }
  return out;
}

export { FieldList };
