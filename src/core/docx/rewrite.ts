// Rewrites a DOCX so that given text ranges are replaced (anonymization / pseudonymization) while every other
// byte of formatting is preserved.
//
//   const ex = await extractDocx(bytes);
//   const out = await rewriteDocx(bytes, [{ start, end, text: "Adam Nowak" }, ...], { scrubMetadata: true });
//   out.bytes   // new .docx
//
// How a replacement over the extracted text becomes XML edits:
//   - the segments overlapping [start, end) are found (binary search);
//   - they are grouped into "pieces" of deleted (w:del) vs. surviving text, because Word shows those as alternative
//     texts: each piece receives the replacement so neither the accepted nor the rejected view leaks the original;
//   - within a piece the replacement goes into the first text-bearing node (so it takes that run's formatting); the
//     covered characters of the following nodes are removed, single-character elements (w:tab, w:br, w:sym...)
//     fully inside the span are deleted;
//   - every edit is applied to the node and to its shadows (deduplicated metadata values, mc:Fallback copies);
//   - xml:space="preserve" is added when the new text needs it.
// Untouched parts are copied into the new ZIP without recompression.
//
// Pure TS (no DOM): runs in a Web Worker.

import {
  type DocxDocument,
  DocxError,
  decodeUriLoose,
  type OpenOptions,
  openDocx,
  type Segment,
  segmentAt,
  type ValueLoc,
} from "./extract";
import { applyEdits, decodeXml, encodeXmlPart, escapeXmlAttr, escapeXmlText, type XmlEdit } from "./xml";
import { type Deflater, writeZip, type ZipOutEntry } from "./zip";

export interface Replacement {
  /** Range in DocxExtraction.text. */
  start: number;
  end: number;
  /** Replacement text ("" deletes). */
  text: string;
}

export interface RewriteOptions extends OpenOptions {
  /**
   * Replace metadata values that no replacement touched (default true): authors of revisions/comments and
   * creator/lastModifiedBy -> "<authorLabel> N"; comment initials -> "<A>N"; title, subject, description,
   * keywords, company, manager, custom properties, document variables, customXml values -> ""; people.xml
   * account ids removed; attached-template paths reduced to the file name.
   */
  scrubMetadata?: boolean;
  /** Label for scrubbed authors (default "Author"). */
  authorLabel?: string;
  /** Remove docProps/thumbnail.* (a picture of page 1). Default true. */
  removeThumbnail?: boolean;
  /** Remove comments (anchors, references and comment parts). Default false. */
  removeComments?: boolean;
  /**
   * Accept all tracked changes: deleted content (incl. deleted rows) is removed, insertions are unwrapped and
   * formatting revisions dropped. Deleted paragraph marks are kept as paragraph breaks. Default false.
   */
  acceptRevisions?: boolean;
  /** Deflate level for rewritten parts (fflate deflater only). */
  level?: number;
  deflater?: Deflater;
}

export interface RewriteResult {
  bytes: Uint8Array;
  /** Replacements that changed at least one XML node. */
  applied: number;
  /** Replacements that only covered synthetic text (separators, labels) and changed nothing. */
  skipped: Replacement[];
  partsChanged: string[];
  partsRemoved: string[];
  /** Metadata values scrubbed by `scrubMetadata`. */
  scrubbed: number;
  warnings: string[];
  timings: { openMs: number; editMs: number; zipMs: number; totalMs: number };
}

interface Op {
  from: number;
  to: number;
  text: string;
}

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
const isDeleted = (s: Segment) => s.rev === 2;

/** Rewrites `input` (DOCX bytes or an opened document) with `replacements` over its extracted text. */
export async function rewriteDocx(
  input: Uint8Array | DocxDocument,
  replacements: Replacement[],
  opts: RewriteOptions = {},
): Promise<RewriteResult> {
  const t0 = now();
  const doc = input instanceof Uint8Array ? await openDocx(input, opts) : input;
  const t1 = now();
  const { extraction: ex, parts, structure } = doc;
  const segs = ex.segments;
  const warnings: string[] = [...ex.warnings];
  const scrub = opts.scrubMetadata ?? true;
  const authorLabel = opts.authorLabel ?? "Author";

  // ---- 1. replacements -> per-segment ops ----
  const sorted = [...replacements].sort((a, b) => a.start - b.start || a.end - b.end);
  const ops = new Map<number, Op[]>();
  const skipped: Replacement[] = [];
  let applied = 0;
  let prevEnd = 0;
  for (const r of sorted) {
    if (!(r.start >= 0 && r.end <= ex.text.length && r.start <= r.end))
      throw new DocxError(`replacement out of range: ${r.start}..${r.end}`);
    if (r.start < prevEnd)
      throw new DocxError(`overlapping replacements at ${r.start}..${r.end} (previous ends at ${prevEnd})`);
    prevEnd = r.end;
    if (r.start === r.end) {
      skipped.push(r);
      continue;
    }
    const covered: number[] = [];
    for (let i = segmentAt(segs, r.start); i < segs.length && segs[i].start < r.end; i++) covered.push(i);
    if (covered.length === 0) {
      skipped.push(r);
      continue;
    }
    applied++;
    // pieces: maximal runs of deleted / non-deleted segments
    let p = 0;
    while (p < covered.length) {
      const del = isDeleted(segs[covered[p]]);
      let q = p;
      while (q < covered.length && isDeleted(segs[covered[q]]) === del) q++;
      const piece = covered.slice(p, q);
      const host = piece.find((i) => segs[i].kind !== "char");
      for (const i of piece) {
        const s = segs[i];
        const from = Math.max(r.start, s.start) - s.start;
        const to = Math.min(r.end, s.end) - s.start;
        let list = ops.get(i);
        if (!list) ops.set(i, (list = []));
        list.push({ from, to, text: i === host ? r.text : "" });
      }
      p = q;
    }
  }

  // ---- 2. ops -> XML edits ----
  const edits = new Map<number, XmlEdit[]>();
  const addEdit = (part: number, e: XmlEdit) => {
    let l = edits.get(part);
    if (!l) edits.set(part, (l = []));
    l.push(e);
  };
  const touchedValues = new Set<number>();

  /** Writes `value` (decoded) at a location of the given kind, adding xml:space="preserve" when needed. */
  const writeValue = (
    part: number,
    xs: number,
    xe: number,
    kind: Segment["kind"] | ValueLoc["kind"],
    value: string,
  ) => {
    if (kind === "attr") {
      addEdit(part, { start: xs, end: xe, text: escapeXmlAttr(value) });
      return;
    }
    if (kind === "text" || kind === "instr") value = value.replace(/[\r\n\t]/g, " ");
    addEdit(part, { start: xs, end: xe, text: escapeXmlText(value) });
    if ((kind === "text" || kind === "instr") && needsPreserve(value))
      ensurePreserve(parts[part].xml, xs, (e) => addEdit(part, e));
  };

  for (const [i, list] of ops) {
    const s = segs[i];
    if (s.kind === "char") {
      // a single-character element fully covered by a span: delete the element (and its shadows)
      addEdit(s.part, { start: s.xs, end: s.xe, text: "" });
      for (const sh of s.shadows ?? []) addEdit(sh.part, { start: sh.start, end: sh.end, text: "" });
      continue;
    }
    list.sort((a, b) => b.from - a.from);
    const apply = (orig: string) => {
      let v = orig;
      for (const o of list) v = v.slice(0, o.from) + o.text + v.slice(o.to);
      return v;
    };
    if (s.value !== undefined) {
      touchedValues.add(s.value);
      for (const loc of ex.values[s.value].locs) {
        const raw = decodeXml(parts[loc.part].xml.slice(loc.start, loc.end));
        if (loc.encoding === "uri")
          writeValue(loc.part, loc.start, loc.end, loc.kind, encodeUriLoose(apply(decodeUriLoose(raw))));
        else writeValue(loc.part, loc.start, loc.end, loc.kind, apply(raw));
      }
      continue;
    }
    writeValue(s.part, s.xs, s.xe, s.kind, apply(decodeXml(parts[s.part].xml.slice(s.xs, s.xe))));
    for (const sh of s.shadows ?? []) {
      writeValue(sh.part, sh.start, sh.end, s.kind, apply(decodeXml(parts[sh.part].xml.slice(sh.start, sh.end))));
    }
  }

  // ---- 3. metadata scrubbing ----
  let scrubbed = 0;
  const removeParts = new Set<string>();
  if (scrub) {
    const authorIds = new Map<string, number>();
    const initialIds = new Map<string, number>();
    const authorFor = (v: string) => {
      let n = authorIds.get(v);
      if (n === undefined) authorIds.set(v, (n = authorIds.size + 1));
      return `${authorLabel} ${n}`;
    };
    ex.values.forEach((v, vi) => {
      if (touchedValues.has(vi)) return;
      for (const loc of v.locs) {
        let nv: string | null = null;
        switch (loc.scrub) {
          case "author":
            nv = authorFor(v.value);
            break;
          case "initials": {
            let n = initialIds.get(v.value);
            if (n === undefined) initialIds.set(v.value, (n = initialIds.size + 1));
            nv = `${authorLabel.charAt(0) || "A"}${n}`;
            break;
          }
          case "blank":
            nv = "";
            break;
          case "basename":
            nv = v.value.slice(Math.max(v.value.lastIndexOf("/"), v.value.lastIndexOf("\\")) + 1);
            break;
          case "presence":
            break; // element removed below
          case "keep":
            break;
        }
        if (nv !== null && nv !== v.value) {
          writeValue(loc.part, loc.start, loc.end, loc.kind, loc.encoding === "uri" ? encodeUriLoose(nv) : nv);
          scrubbed++;
        }
      }
    });
    // people.xml account ids ("S::jan.kowalski@firma.pl::<guid>"): the optional presence element is removed
    for (const l of structure.presence) addEdit(l.part, { start: l.start, end: l.end, text: "" });
    if (doc.thumbnail && (opts.removeThumbnail ?? true)) removeParts.add(doc.thumbnail.part);
  } else if (doc.thumbnail && opts.removeThumbnail) removeParts.add(doc.thumbnail.part);

  // ---- 4. structural options ----
  if (opts.acceptRevisions) {
    for (const l of structure.revRemove) if (l.end > l.start) addEdit(l.part, { start: l.start, end: l.end, text: "" });
    for (const l of structure.revUnwrap) addEdit(l.part, { start: l.start, end: l.end, text: "" });
    if (structure.deletedParagraphMarks)
      warnings.push(`${structure.deletedParagraphMarks} deleted paragraph mark(s) kept as paragraph breaks`);
  }
  if (opts.removeComments) {
    for (const l of structure.commentMarks) addEdit(l.part, { start: l.start, end: l.end, text: "" });
    for (const [, rel] of structure.relElements) {
      if (!rel.external && /\/(comments|commentsExtended|commentsIds|commentsExtensible)$/.test(rel.type))
        removeParts.add(rel.target);
    }
  }
  for (const l of structure.dropFallback) addEdit(l.part, { start: l.start, end: l.end, text: "" });

  // removed parts: their relationships, content-type overrides and own .rels
  if (removeParts.size) {
    for (const [, rel] of structure.relElements) {
      if (!rel.external && removeParts.has(rel.target))
        addEdit(rel.loc.part, { start: rel.loc.start, end: rel.loc.end, text: "" });
    }
    for (const name of [...removeParts]) {
      const o = structure.overrides.get(name);
      if (o) addEdit(o.part, { start: o.start, end: o.end, text: "" });
      const d = name.lastIndexOf("/");
      removeParts.add(`${name.slice(0, d + 1)}_rels/${name.slice(d + 1)}.rels`);
    }
  }
  const t2 = now();

  // ---- 5. write parts + zip ----
  const newData = new Map<string, Uint8Array>();
  const partsChanged: string[] = [];
  for (const [pi, list] of edits) {
    const part = parts[pi];
    if (removeParts.has(part.name)) continue;
    const xml = applyEdits(part.xml, list);
    if (xml === part.xml) continue;
    newData.set(part.name, encodeXmlPart(xml, part.encoding));
    partsChanged.push(part.name);
  }
  const entries: ZipOutEntry[] = [];
  const partsRemoved: string[] = [];
  for (const e of doc.zip.entries) {
    if (removeParts.has(e.name)) {
      partsRemoved.push(e.name);
      continue;
    }
    const data = newData.get(e.name);
    entries.push(data ? { name: e.name, data, like: e } : { name: e.name, copy: e, from: doc.zip });
  }
  const bytes = await writeZip(entries, { level: opts.level, deflater: opts.deflater });
  const t3 = now();
  return {
    bytes,
    applied,
    skipped,
    partsChanged,
    partsRemoved,
    scrubbed,
    warnings,
    timings: { openMs: t1 - t0, editMs: t2 - t1, zipMs: t3 - t2, totalMs: t3 - t0 },
  };
}

/** Re-encodes a (decoded, edited) URI: non-ASCII, spaces and other unsafe characters become %XX. */
function encodeUriLoose(s: string): string {
  try {
    return encodeURI(s).replace(/%25([0-9A-Fa-f]{2})/g, "%$1");
  } catch {
    return s;
  }
}

function needsPreserve(v: string): boolean {
  if (v.length === 0) return false;
  const a = v.charCodeAt(0);
  const z = v.charCodeAt(v.length - 1);
  return a === 32 || z === 32 || a === 9 || z === 9 || v.includes("  ");
}

/** Adds xml:space="preserve" to the element whose content starts at `contentStart`, if missing. */
function ensurePreserve(xml: string, contentStart: number, add: (e: XmlEdit) => void): void {
  const lt = xml.lastIndexOf("<", contentStart - 1);
  if (lt < 0) return;
  const tag = xml.slice(lt, contentStart);
  if (tag.includes("xml:space")) return;
  add({ start: contentStart - 1, end: contentStart - 1, text: ' xml:space="preserve"' });
}
