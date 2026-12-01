// DOCX (OOXML WordprocessingML) text extraction with an exact offset map back into the package XML.
//
//   const doc = await openDocx(bytes);          // DocxDocument: archive + part XML (worker-side, used by rewrite)
//   doc.extraction.text                         // text for the model
//   doc.extraction.segments                     // text range -> (part, XML range) map
//   doc.extraction.paragraphs / stories         // viewer model (runs with formatting, tables, sections)
//   const ex = await extractDocx(bytes);        // = (await openDocx(bytes)).extraction (plain, structured-cloneable)
//
// Text layout (UTF-16 offsets):
//   stories in this order, separated by "\n\n":
//     body, header parts, footer parts, footnotes, endnotes, comments, glossary, drawing (SmartArt/chart text),
//     fields (field instructions such as HYPERLINK "mailto:..."), links (external relationship targets, tooltips),
//     alt (image alt text / titles / watermark text), metadata (docProps core/app/custom, revision + comment
//     authors, people.xml, docVars, customXml values).
//   paragraphs are separated by "\n"; table cells by "\t", table rows by "\n".
//   Text boxes are emitted as separate paragraphs right after the paragraph that anchors them.
//   Tracked changes follow Word's "All Markup" view: inserted and deleted text both appear inline. Where deleted and
//   non-deleted text touch without whitespace a synthetic "; " is inserted so the model does not glue two words or
//   merge two entities ("Ewy Szymańskiej; apl. radc."). Synthetic text (separators, "creator: " labels) has no segment
//   and cannot be rewritten.
//   Repeated metadata values (the same author on 300 revisions) appear once; all their XML locations are attached
//   to that one segment (`shadows`). The same mechanism maps duplicated text-box content in mc:Fallback.
//
// Pure TS: no DOM (DOMParser does not exist in Web Workers), no Node APIs.

import { decodeXml, decodeXmlBytes, localName, TOK_CLOSE, TOK_EOF, TOK_OPEN, XmlScanner } from "./xml";
import { defaultInflater, type Inflater, ZipArchive } from "./zip";

// ---------------------------------------------------------------------------------------------------------------
// public types
// ---------------------------------------------------------------------------------------------------------------

export type PartKind =
  | "document"
  | "header"
  | "footer"
  | "footnotes"
  | "endnotes"
  | "comments"
  | "glossary"
  | "drawing"
  | "people"
  | "styles"
  | "numbering"
  | "settings"
  | "core"
  | "app"
  | "custom"
  | "customXml"
  | "rels"
  | "contentTypes"
  | "other";

export type StoryKind =
  | "body"
  | "header"
  | "footer"
  | "footnotes"
  | "endnotes"
  | "comments"
  | "glossary"
  | "drawing"
  | "fields"
  | "links"
  | "alt"
  | "metadata";

/**
 * How a segment's text is stored in XML:
 *  - text:  element content of w:t / w:delText / m:t / a:t / c:v (escaped text)
 *  - instr: element content of w:instrText / w:delInstrText (field instruction)
 *  - char:  a single-character element (w:tab, w:br, w:cr, w:sym, w:noBreakHyphen, w:ptab): the XML range is the
 *           whole element, which the rewriter deletes when a span covers it
 *  - attr:  an attribute value (escaped, without quotes)
 *  - elem:  element content outside WordprocessingML runs (docProps values, customXml leaves)
 */
export type SegmentKind = "text" | "instr" | "char" | "attr" | "elem";

export interface XmlLoc {
  part: number;
  start: number;
  end: number;
}

export interface Segment {
  /** Text range [start, end) in DocxExtraction.text. */
  start: number;
  end: number;
  kind: SegmentKind;
  /** Index into DocxExtraction.parts and the XML range of the escaped value (or whole element for "char"). */
  part: number;
  xs: number;
  xe: number;
  /** Revision state: 1 = inside w:ins/w:moveTo, 2 = inside w:del/w:moveFrom (deleted text). */
  rev?: 1 | 2;
  /** Further XML locations holding the same value (deduplicated metadata, mc:Fallback copies). */
  shadows?: XmlLoc[];
  /** Index into DocxExtraction.values for attr/elem segments of hidden stories. */
  value?: number;
}

/** Run formatting bit flags (DocxRunFmt.f). */
export const F_BOLD = 1,
  F_ITALIC = 2,
  F_UNDERLINE = 4,
  F_STRIKE = 8,
  F_SUPER = 16,
  F_SUB = 32,
  F_INS = 64,
  F_DEL = 128,
  F_LINK = 256,
  F_CAPS = 512,
  F_HIDDEN = 1024,
  F_SMALLCAPS = 2048;

export interface DocxRunFmt {
  start: number;
  end: number;
  /** F_* bit flags. */
  f: number;
}

export interface DocxParagraph {
  start: number;
  end: number;
  story: number;
  style?: string;
  /** 0 = Title, 1..9 = heading level (from pStyle / outlineLvl via styles.xml). */
  heading?: number;
  align?: "center" | "right" | "both";
  list?: { numId: string; ilvl: number };
  /** Paragraph comes from a text box (w:txbxContent). */
  textbox?: boolean;
  /** Footnote/endnote/comment id the paragraph belongs to. */
  note?: string;
  /** Synthetic label prefix length for hidden-story lines ("creator: "). */
  label?: number;
  runs: DocxRunFmt[];
}

export type DocxBlock =
  | { kind: "p"; p: number }
  /** rows -> cells -> blocks */
  | { kind: "table"; rows: DocxBlock[][][] }
  | { kind: "break" }; // explicit page break before the next block

export interface DocxStory {
  kind: StoryKind;
  /** Part name for part-backed stories ("word/header1.xml"), empty for synthetic stories. */
  part: string;
  start: number;
  end: number;
  blocks: DocxBlock[];
}

/** How an un-replaced value is scrubbed by rewriteDocx({ scrubMetadata: true }). */
export type ScrubPolicy = "author" | "initials" | "blank" | "keep" | "basename" | "presence";

export interface ValueLoc extends XmlLoc {
  kind: "attr" | "elem";
  field: string;
  scrub: ScrubPolicy;
  /** "uri": the XML value is percent-encoded (relationship targets); the text shows it decoded. */
  encoding?: "uri";
}

/** Percent-decodes a URI for display to the model ("Zieli%C5%84ska" -> "Zielińska"); returns the input if malformed. */
export function decodeUriLoose(s: string): string {
  if (s.indexOf("%") < 0) return s;
  try {
    return decodeURI(s).replace(/%(2[3456BCF]|3[ABDF]|40)/gi, (m) => decodeURIComponent(m));
  } catch {
    return s;
  }
}

export interface ValueEntry {
  story: "fields" | "links" | "alt" | "metadata";
  value: string;
  /** Distinct field names ("revision author", "creator"...). */
  fields: string[];
  locs: ValueLoc[];
}

export interface DocxPartInfo {
  name: string;
  kind: PartKind;
  /** Source encoding (rewritten parts are always written as UTF-8). */
  encoding: string;
}

export interface DocxMetadata {
  title?: string;
  subject?: string;
  creator?: string;
  lastModifiedBy?: string;
  description?: string;
  keywords?: string;
  company?: string;
  manager?: string;
  created?: string;
  modified?: string;
  /** Page/word counts Word stored in docProps/app.xml at the last save (absent for many generators). */
  pages?: number;
  words?: number;
  revisionAuthors: string[];
  commentAuthors: string[];
}

export interface DocxStats {
  parts: number;
  xmlChars: number;
  segments: number;
  paragraphs: number;
  runs: number;
  tables: number;
  textboxes: number;
  revisions: { inserted: number; deleted: number };
  comments: number;
  footnotes: number;
  fields: number;
  hasImages: number;
  /** Explicit page breaks (w:br type=page, pageBreakBefore) and Word's w:lastRenderedPageBreak markers in the body. */
  pageBreaks: number;
  renderedPageBreaks: number;
  /** Best page-count estimate: app.xml Pages, else rendered/explicit breaks + 1, else body chars / 2600. */
  estimatedPages: number;
  /** Uncompressed size of all XML parts (bytes). */
  xmlBytes: number;
  timings: { unzipMs: number; parseMs: number; totalMs: number };
}

/** The part of an extraction the viewer needs (no offset map): what a worker should post to the UI thread. */
export interface DocxViewerModel {
  text: string;
  paragraphs: DocxParagraph[];
  stories: DocxStory[];
  metadata: DocxMetadata;
  warnings: string[];
}

export function toViewerModel(ex: DocxExtraction): DocxViewerModel {
  return {
    text: ex.text,
    paragraphs: ex.paragraphs,
    stories: ex.stories,
    metadata: ex.metadata,
    warnings: ex.warnings,
  };
}

export interface DocxExtraction {
  text: string;
  segments: Segment[];
  paragraphs: DocxParagraph[];
  stories: DocxStory[];
  values: ValueEntry[];
  parts: DocxPartInfo[];
  metadata: DocxMetadata;
  stats: DocxStats;
  warnings: string[];
}

/** Ranges the rewriter needs for structural options (accept revisions, remove comments, drop fallbacks...). */
export interface StructuralRanges {
  /** w:del / w:moveFrom containers, deleted table rows, *Change records, move ranges, paragraph-mark revision markers. */
  revRemove: XmlLoc[];
  /** Open/close tags of w:ins / w:moveTo containers (unwrap). */
  revUnwrap: XmlLoc[];
  /** Number of deleted paragraph marks (kept as paragraph breaks when accepting). */
  deletedParagraphMarks: number;
  /** commentRangeStart/End elements and runs holding commentReference. */
  commentMarks: XmlLoc[];
  /** mc:Fallback / extra mc:Choice elements whose text could not be aligned with the processed choice. */
  dropFallback: XmlLoc[];
  /** w15:presenceInfo elements of people.xml (account ids; removed when scrubbing metadata). */
  presence: XmlLoc[];
  /** Relationship elements by `${relsPart}#${Id}` and Override elements by part name. */
  relElements: Map<string, { loc: XmlLoc; target: string; type: string; external: boolean; targetLoc?: XmlLoc }>;
  overrides: Map<string, XmlLoc>;
}

export interface LoadedPart extends DocxPartInfo {
  xml: string;
}

export interface DocxDocument {
  zip: ZipArchive;
  parts: LoadedPart[];
  extraction: DocxExtraction;
  structure: StructuralRanges;
  /** Package-relative names of the main part and its relationships part. */
  mainPart: string;
  thumbnail?: { part: string; rel: string };
}

export interface OpenOptions {
  inflater?: Inflater;
  /**
   * Refuse packages whose XML parts inflate to more than this many bytes (zip-bomb / out-of-memory guard).
   * Default 192 MiB (a ~3000-page Word document; see research/docx.md for the measured limits).
   */
  maxXmlBytes?: number;
  /** Separator inserted between touching deleted/non-deleted text (default "; "). */
  revisionSeparator?: string;
}

export class DocxError extends Error {}

// ---------------------------------------------------------------------------------------------------------------
// constants
// ---------------------------------------------------------------------------------------------------------------

const CANON_NS: Record<string, string> = {
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main": "w",
  "http://purl.oclc.org/ooxml/wordprocessingml/main": "w",
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships": "r",
  "http://purl.oclc.org/ooxml/officeDocument/relationships": "r",
  "http://schemas.openxmlformats.org/markup-compatibility/2006": "mc",
  "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing": "wp",
  "http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing": "wp",
  "http://schemas.openxmlformats.org/drawingml/2006/main": "a",
  "http://purl.oclc.org/ooxml/drawingml/main": "a",
  "http://schemas.openxmlformats.org/drawingml/2006/picture": "pic",
  "http://schemas.openxmlformats.org/officeDocument/2006/math": "m",
  "urn:schemas-microsoft-com:vml": "v",
  "urn:schemas-microsoft-com:office:office": "o",
  "http://schemas.microsoft.com/office/word/2012/wordml": "w15",
};

const REL_OFFICE_DOC = /\/officeDocument$/;
const SKIP_FIELDS = new Set([
  "PAGE",
  "NUMPAGES",
  "SECTIONPAGES",
  "SECTION",
  "TOC",
  "PAGEREF",
  "REF",
  "NOTEREF",
  "SEQ",
  "STYLEREF",
  "FORMCHECKBOX",
  "FORMDROPDOWN",
  "FORMTEXT",
  "DATE",
  "TIME",
  "CREATEDATE",
  "SAVEDATE",
  "PRINTDATE",
  "EDITTIME",
  "NUMWORDS",
  "NUMCHARS",
  "FILESIZE",
  "LISTNUM",
  "AUTONUM",
  "AUTONUMLGL",
  "AUTONUMOUT",
  "SYMBOL",
  "EQ",
  "INDEX",
  "TOA",
  "BIBLIOGRAPHY",
  "GOTOBUTTON",
  "MACROBUTTON",
  "ADVANCE",
  "BIDIOUTLINE",
  "REVNUM",
  "COMPARE",
  "IF",
]);
/** Elements whose w:author/w:initials are revision or comment metadata. */
const AUTHOR_ELEMS = new Set([
  "w:ins",
  "w:del",
  "w:moveFrom",
  "w:moveTo",
  "w:cellIns",
  "w:cellDel",
  "w:cellMerge",
  "w:moveFromRangeStart",
  "w:moveToRangeStart",
  "w:customXmlInsRangeStart",
  "w:customXmlDelRangeStart",
  "w:customXmlMoveFromRangeStart",
  "w:customXmlMoveToRangeStart",
  "w:comment",
  "w:rPrChange",
  "w:pPrChange",
  "w:sectPrChange",
  "w:tblPrChange",
  "w:trPrChange",
  "w:tcPrChange",
  "w:tblGridChange",
  "w:numberingChange",
  "w:tblPrExChange",
]);
const CHANGE_ELEMS = new Set([
  "w:rPrChange",
  "w:pPrChange",
  "w:sectPrChange",
  "w:tblPrChange",
  "w:trPrChange",
  "w:tcPrChange",
  "w:tblGridChange",
  "w:numberingChange",
  "w:tblPrExChange",
]);
const CORE_FIELDS: Record<string, string> = {
  "dc:title": "title",
  "dc:subject": "subject",
  "dc:creator": "creator",
  "cp:keywords": "keywords",
  "dc:description": "description",
  "cp:lastModifiedBy": "lastModifiedBy",
  "cp:category": "category",
  "cp:contentStatus": "contentStatus",
  "dc:identifier": "identifier",
};
const APP_FIELDS = new Set(["Company", "Manager", "HyperlinkBase", "Template"]);

const WORD_CHAR = /[\p{L}\p{N}]/u;
const isWordCode = (c: number) =>
  (c >= 48 && c <= 57) ||
  (c >= 65 && c <= 90) ||
  (c >= 97 && c <= 122) ||
  (c > 127 && WORD_CHAR.test(String.fromCharCode(c)));

/** Tabs/newlines inside w:t are layout noise (pretty-printed XML); mapped 1:1 to spaces to keep offsets exact. */
function normalizeNodeText(s: string): string {
  return /[\t\n\r]/.test(s) ? s.replace(/[\t\n\r]/g, " ") : s;
}

function remapBlocks(bs: DocxBlock[], poff: number): DocxBlock[] {
  if (poff === 0) return bs;
  return bs.map((x) =>
    x.kind === "p"
      ? { kind: "p", p: x.p + poff }
      : x.kind === "table"
        ? { kind: "table", rows: x.rows.map((r) => r.map((c) => remapBlocks(c, poff))) }
        : x,
  );
}

// ---------------------------------------------------------------------------------------------------------------
// text builder
// ---------------------------------------------------------------------------------------------------------------

/** Accumulates text with segments/paragraphs/blocks at offsets relative to the builder. */
class TextBuilder {
  chunks: string[] = [];
  len = 0;
  segs: Segment[] = [];
  paras: DocxParagraph[] = [];
  blocks: DocxBlock[] = [];
  /** Separator to emit before the next paragraph ("\n" or "\t" for a new table cell). */
  pendingSep = "\n";
  lastChar = 0;

  push(s: string): void {
    if (s.length === 0) return;
    this.chunks.push(s);
    this.len += s.length;
    this.lastChar = s.charCodeAt(s.length - 1);
  }

  /** Appends `other` (built with relative offsets) at the current position. */
  append(other: TextBuilder): void {
    const off = this.len;
    const poff = this.paras.length;
    for (const c of other.chunks) this.chunks.push(c);
    this.len += other.len;
    if (other.len) this.lastChar = other.lastChar;
    for (const s of other.segs) {
      s.start += off;
      s.end += off;
      this.segs.push(s);
    }
    for (const p of other.paras) {
      p.start += off;
      p.end += off;
      for (const r of p.runs) {
        r.start += off;
        r.end += off;
      }
      this.paras.push(p);
    }
    for (const b of remapBlocks(other.blocks, poff)) this.blocks.push(b);
  }

  toString(): string {
    return this.chunks.join("");
  }
}

// ---------------------------------------------------------------------------------------------------------------
// package loading
// ---------------------------------------------------------------------------------------------------------------

interface RelInfo {
  id: string;
  type: string;
  target: string;
  external: boolean;
  resolved: string;
}

function resolvePartName(baseDir: string, target: string): string {
  if (target.startsWith("/")) return normalizePath(target.slice(1));
  return normalizePath(baseDir ? `${baseDir}/${target}` : target);
}
function normalizePath(p: string): string {
  const out: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return out.join("/");
}
function dirOf(part: string): string {
  const i = part.lastIndexOf("/");
  return i < 0 ? "" : part.slice(0, i);
}
function relsPartOf(part: string): string {
  const d = dirOf(part);
  const f = part.slice(d.length ? d.length + 1 : 0);
  return `${d ? d + "/" : ""}_rels/${f}.rels`;
}
const natural = new Intl.Collator("en", { numeric: true }).compare;
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/**
 * Opens a DOCX/DOTX/DOCM package and extracts text + offset map. Throws DocxError for non-OOXML input
 * (legacy .doc, password-protected files, corrupt ZIPs).
 */
export async function openDocx(bytes: Uint8Array, opts: OpenOptions = {}): Promise<DocxDocument> {
  const t0 = now();
  let zip: ZipArchive;
  try {
    zip = new ZipArchive(bytes);
  } catch (e) {
    throw new DocxError((e as Error).message);
  }
  const inflater = opts.inflater ?? defaultInflater;
  const warnings: string[] = [];

  // content types
  const ctEntry = zip.get("[Content_Types].xml");
  if (!ctEntry) throw new DocxError("not an OOXML package: [Content_Types].xml missing");

  // Decide which parts we need, then inflate them in parallel (native DecompressionStream is async).
  const names = zip.entries.map((e) => e.name);
  const wanted = names.filter(
    (n) =>
      n === "[Content_Types].xml" ||
      n.endsWith(".rels") ||
      (/\.xml$/i.test(n) && !/^word\/(media|embeddings|fonts)\//.test(n)),
  );
  let xmlBytes = 0;
  for (const n of wanted) xmlBytes += zip.get(n)!.size;
  const maxXml = opts.maxXmlBytes ?? 192 * 1048576;
  if (xmlBytes > maxXml)
    throw new DocxError(
      `document too large: ${Math.round(xmlBytes / 1048576)} MiB of XML (limit ${Math.round(maxXml / 1048576)} MiB)`,
    );
  const loaded = new Map<string, Uint8Array>();
  await Promise.all(
    wanted.map(async (n) => {
      loaded.set(n, await zip.read(n, inflater));
    }),
  );
  const tUnzip = now();

  const parts: LoadedPart[] = [];
  const partIndex = new Map<string, number>();
  const addPart = (name: string, kind: PartKind): number => {
    const ex = partIndex.get(name);
    if (ex !== undefined) {
      if (parts[ex].kind === "other") parts[ex].kind = kind;
      return ex;
    }
    const b = loaded.get(name);
    if (!b) return -1;
    const { xml, encoding } = decodeXmlBytes(b);
    loaded.delete(name);
    parts.push({ name, kind, encoding, xml });
    partIndex.set(name, parts.length - 1);
    return parts.length - 1;
  };

  const ctx = new Extractor(parts, warnings, opts.revisionSeparator ?? "; ");

  // [Content_Types].xml
  const ctIdx = addPart("[Content_Types].xml", "contentTypes");
  const contentTypes = ctx.readContentTypes(ctIdx);

  // relationships of every part
  const rels = new Map<string, RelInfo[]>(); // source part -> rels
  for (const n of names.filter((x) => x.endsWith(".rels")).sort(natural)) {
    const idx = addPart(n, "rels");
    if (idx < 0) continue;
    const m = /^(.*?)_rels\/([^/]*)\.rels$/.exec(n);
    const source = m ? `${m[1]}${m[2]}` : "";
    rels.set(source, ctx.readRels(idx, dirOf(source)));
  }

  // main part
  const pkgRels = rels.get("") ?? [];
  let mainPart = pkgRels.find((r) => REL_OFFICE_DOC.test(r.type) && !r.external)?.resolved;
  if (!mainPart || !zip.has(mainPart)) {
    mainPart = [...contentTypes.overrides.entries()].find(([, ct]) =>
      /wordprocessingml\.(document|template)\.main|ms-word\.(document|template)\.macroEnabled/.test(ct),
    )?.[0];
  }
  if (!mainPart || !zip.has(mainPart)) {
    if (zip.has("word/document.xml")) mainPart = "word/document.xml";
    else throw new DocxError("not a WordprocessingML package (no main document part)");
  }

  const mainRels = rels.get(mainPart) ?? [];
  const byType = (suffix: string) =>
    mainRels.filter((r) => !r.external && r.type.endsWith(suffix) && zip.has(r.resolved)).map((r) => r.resolved);
  const uniqSorted = (xs: string[]) => [...new Set(xs)].sort(natural);

  // styles first (heading levels for the viewer)
  for (const s of byType("/styles")) ctx.readStyles(addPart(s, "styles"));
  // Newer Word versions can choose this alternative style set. Keep it available
  // to consumers checking inherited visibility without overriding the base style model.
  for (const s of byType("/stylesWithEffects")) addPart(s, "styles");

  ctx.readStory(addPart(mainPart, "document"), "body");
  for (const p of uniqSorted(byType("/header"))) ctx.readStory(addPart(p, "header"), "header");
  for (const p of uniqSorted(byType("/footer"))) ctx.readStory(addPart(p, "footer"), "footer");
  for (const p of uniqSorted(byType("/footnotes"))) ctx.readStory(addPart(p, "footnotes"), "footnotes");
  for (const p of uniqSorted(byType("/endnotes"))) ctx.readStory(addPart(p, "endnotes"), "endnotes");
  for (const p of uniqSorted(byType("/comments"))) ctx.readStory(addPart(p, "comments"), "comments");
  for (const p of uniqSorted(byType("/glossaryDocument"))) ctx.readStory(addPart(p, "glossary"), "glossary");
  // headers/footers/notes of the glossary document
  for (const g of uniqSorted(byType("/glossaryDocument"))) {
    for (const r of rels.get(g) ?? []) {
      if (r.external || !zip.has(r.resolved) || partIndex.has(r.resolved)) continue;
      if (/\/(header|footer|footnotes|endnotes|comments)$/.test(r.type))
        ctx.readStory(addPart(r.resolved, "glossary"), "glossary");
    }
  }
  // SmartArt / charts
  for (const n of names.filter((x) => /^word\/(diagrams|charts)\/[^/]+\.xml$/.test(x)).sort(natural)) {
    const ct = contentTypes.overrides.get(n) ?? "";
    if (
      /drawingml\.(diagramData|diagramDrawing|chart)\+xml|drawing\+xml|chart/.test(ct) ||
      /\/(data|drawing|chart)\d*\.xml$/.test(n)
    ) {
      ctx.readDrawingPart(addPart(n, "drawing"));
    }
  }
  // aux WordprocessingML parts: authors in formatting revisions, settings (docVars, attached template, mail merge)
  for (const p of byType("/numbering")) ctx.readAux(addPart(p, "numbering"));
  for (const p of byType("/settings")) ctx.readAux(addPart(p, "settings"));
  for (const s of byType("/styles")) ctx.readAux(partIndex.get(s)!);
  for (const p of byType("/people")) ctx.readPeople(addPart(p, "people"));
  // docProps
  let thumbnail: { part: string; rel: string } | undefined;
  for (const r of pkgRels) {
    if (r.external) continue;
    if (r.type.endsWith("/core-properties") && zip.has(r.resolved)) ctx.readCore(addPart(r.resolved, "core"));
    else if (r.type.endsWith("/extended-properties") && zip.has(r.resolved)) ctx.readApp(addPart(r.resolved, "app"));
    else if (r.type.endsWith("/custom-properties") && zip.has(r.resolved))
      ctx.readCustom(addPart(r.resolved, "custom"));
    else if (r.type.endsWith("/thumbnail") && zip.has(r.resolved))
      thumbnail = { part: r.resolved, rel: `_rels/.rels#${r.id}` };
  }
  // customXml data stores (values bound to content controls are re-applied by Word on open!)
  for (const n of names.filter((x) => /^customXml\/item\d*\.xml$/i.test(x)).sort(natural))
    ctx.readCustomXml(addPart(n, "customXml"));
  // external relationship targets (hyperlinks, attached template paths, linked images, subdocuments)
  for (const [source, list] of rels) {
    const relsName = source === "" ? "_rels/.rels" : relsPartOf(source);
    for (const r of list) {
      if (!r.external) continue;
      const short = r.type.slice(r.type.lastIndexOf("/") + 1);
      const scrub: ScrubPolicy =
        short === "attachedTemplate" || short === "dataSource" || short === "mailMergeSource" ? "basename" : "keep";
      const rel = ctx.structure.relElements.get(`${relsName}#${r.id}`);
      const shown = decodeUriLoose(r.target);
      if (rel?.targetLoc)
        ctx.addValue("links", short, shown, {
          ...rel.targetLoc,
          kind: "attr",
          field: short,
          scrub,
          ...(shown !== r.target ? { encoding: "uri" as const } : {}),
        });
    }
  }
  // warnings for content we cannot process
  const media = names.filter((n) => /^word\/media\//.test(n));
  if (media.length)
    warnings.push(`${media.length} image(s) in word/media are kept unchanged (text inside images is not processed)`);
  const emb = names.filter((n) => /^word\/embeddings\//.test(n));
  if (emb.length)
    warnings.push(
      `${emb.length} embedded object(s) (word/embeddings) are kept unchanged and may contain personal data`,
    );
  if (ctx.altChunks) warnings.push(`${ctx.altChunks} w:altChunk import(s) (HTML/RTF/DOCX chunks) are not processed`);
  if (zip.entries.some((e) => /vbaProject\.bin$/i.test(e.name)))
    warnings.push("document contains VBA macros (kept unchanged)");

  const tParsed = now();
  const extraction = ctx.finish(names, media.length);
  extraction.stats.xmlBytes = xmlBytes;
  extraction.stats.timings = { unzipMs: tUnzip - t0, parseMs: tParsed - tUnzip, totalMs: now() - t0 };
  return { zip, parts, extraction, structure: ctx.structure, mainPart, thumbnail };
}

/** Extracts text + offset map + viewer model. The result is plain data (safe to postMessage). */
export async function extractDocx(bytes: Uint8Array, opts: OpenOptions = {}): Promise<DocxExtraction> {
  return (await openDocx(bytes, opts)).extraction;
}

// ---------------------------------------------------------------------------------------------------------------
// extractor
// ---------------------------------------------------------------------------------------------------------------

interface ParaState {
  para: DocxParagraph;
  b: TextBuilder;
  container: DocxBlock[];
  deferred: TextBuilder[];
  lastDel: boolean | null;
  hasPageBreakBefore: boolean;
}

interface FieldState {
  phase: "instr" | "result";
  pieces: { text: string; kind: SegmentKind; part: number; xs: number; xe: number; rev?: 1 | 2 }[];
}

/** A text node seen inside a suppressed mc:Fallback (a copy of mc:Choice content). */
interface Shadow {
  kind: SegmentKind;
  text: string;
  part: number;
  xs: number;
  xe: number;
  twins?: XmlLoc[];
}

interface AcFrame {
  choiceTaken: boolean;
  /** Choice content range in `created` (frames outside suppressed regions). */
  createdFrom: number;
  createdTo: number;
  /** Collector that was active when this frame opened (frames inside a suppressed fallback), else null. */
  parentCollector: Shadow[] | null;
  /** Choice content range in parentCollector. */
  choiceFrom: number;
  choiceTo: number;
  /** Nodes of this frame's own mc:Fallback while it is being suppressed, else null. */
  collector: Shadow[] | null;
  fbStart: number;
}

interface CreatedRec {
  seg: Segment;
  text: string;
}

interface StyleInfo {
  name?: string;
  basedOn?: string;
  outline?: number;
}

class Extractor {
  readonly parts: LoadedPart[];
  readonly warnings: string[];
  readonly revSep: string;
  readonly out = new TextBuilder();
  readonly stories: DocxStory[] = [];
  readonly fieldsB = new TextBuilder();
  readonly values: ValueEntry[] = [];
  private readonly valueIndex = new Map<string, number>();
  readonly structure: StructuralRanges = {
    revRemove: [],
    revUnwrap: [],
    deletedParagraphMarks: 0,
    commentMarks: [],
    dropFallback: [],
    presence: [],
    relElements: new Map(),
    overrides: new Map(),
  };
  readonly styles = new Map<string, StyleInfo>();
  readonly metadata: DocxMetadata = { revisionAuthors: [], commentAuthors: [] };
  stats = {
    tables: 0,
    textboxes: 0,
    ins: 0,
    del: 0,
    comments: 0,
    footnotes: 0,
    fields: 0,
    pageBreaks: 0,
    renderedPageBreaks: 0,
  };
  altChunks = 0;

  constructor(parts: LoadedPart[], warnings: string[], revSep: string) {
    this.parts = parts;
    this.warnings = warnings;
    this.revSep = revSep;
  }

  // ---- values (hidden stories) ----

  addValue(story: ValueEntry["story"], field: string, value: string, loc: ValueLoc): void {
    if (!value || !value.trim()) return;
    const key = `${story}\u0000${value}`;
    let i = this.valueIndex.get(key);
    if (i === undefined) {
      i = this.values.length;
      this.values.push({ story, value, fields: [field], locs: [loc] });
      this.valueIndex.set(key, i);
    } else {
      const v = this.values[i];
      if (!v.fields.includes(field)) v.fields.push(field);
      v.locs.push(loc);
    }
  }

  private attrValue(
    story: ValueEntry["story"],
    field: string,
    part: number,
    sc: XmlScanner,
    qname: string,
    scrub: ScrubPolicy,
  ): string | undefined {
    const r = sc.attrRange(qname);
    if (!r) return undefined;
    const value = decodeXml(sc.src.slice(r[0], r[1]));
    this.addValue(story, field, value, { part, start: r[0], end: r[1], kind: "attr", field, scrub });
    return value;
  }

  // ---- [Content_Types].xml and .rels ----

  readContentTypes(idx: number): { overrides: Map<string, string>; defaults: Map<string, string> } {
    const overrides = new Map<string, string>();
    const defaults = new Map<string, string>();
    const sc = new XmlScanner(this.parts[idx].xml);
    for (let t = sc.next(); t !== TOK_EOF; t = sc.next()) {
      if (t !== TOK_OPEN) continue;
      const ln = localName(sc.name);
      if (ln === "Override") {
        const pn = (sc.attr("PartName") ?? "").replace(/^\//, "");
        overrides.set(pn, sc.attr("ContentType") ?? "");
        const start = sc.start;
        const end = sc.selfClosing ? sc.end : (sc.skipElement(), sc.end);
        this.structure.overrides.set(pn, { part: idx, start, end });
      } else if (ln === "Default") {
        defaults.set((sc.attr("Extension") ?? "").toLowerCase(), sc.attr("ContentType") ?? "");
      }
    }
    return { overrides, defaults };
  }

  readRels(idx: number, baseDir: string): RelInfo[] {
    const out: RelInfo[] = [];
    const part = this.parts[idx];
    const sc = new XmlScanner(part.xml);
    for (let t = sc.next(); t !== TOK_EOF; t = sc.next()) {
      if (t !== TOK_OPEN || localName(sc.name) !== "Relationship") continue;
      const id = sc.attr("Id") ?? "";
      const type = sc.attr("Type") ?? "";
      const tr = sc.attrRange("Target");
      const target = tr ? decodeXml(part.xml.slice(tr[0], tr[1])) : "";
      const external = (sc.attr("TargetMode") ?? "") === "External";
      const start = sc.start;
      const end = sc.selfClosing ? sc.end : (sc.skipElement(), sc.end);
      const resolved = external ? target : resolvePartName(baseDir, target);
      out.push({ id, type, target, external, resolved });
      this.structure.relElements.set(`${part.name}#${id}`, {
        loc: { part: idx, start, end },
        target: resolved,
        type,
        external,
        targetLoc: tr ? { part: idx, start: tr[0], end: tr[1] } : undefined,
      });
    }
    return out;
  }

  // ---- styles ----

  readStyles(idx: number): void {
    if (idx < 0) return;
    const sc = new XmlScanner(this.parts[idx].xml);
    let cur: StyleInfo | null = null;
    for (let t = sc.next(); t !== TOK_EOF; t = sc.next()) {
      if (t === TOK_OPEN) {
        const n = sc.name;
        if (n === "w:style") {
          cur = null;
          if ((sc.attr("w:type") ?? "paragraph") === "paragraph") {
            cur = {};
            this.styles.set(sc.attr("w:styleId") ?? "", cur);
          }
        } else if (cur) {
          if (n === "w:name") cur.name = sc.attr("w:val");
          else if (n === "w:basedOn") cur.basedOn = sc.attr("w:val");
          else if (n === "w:outlineLvl") cur.outline = Number(sc.attr("w:val"));
          else if (CHANGE_ELEMS.has(n) && !sc.selfClosing) sc.skipElement();
        }
      } else if (sc.name === "w:style") cur = null;
    }
  }

  headingLevel(styleId: string | undefined, outline: number | undefined): number | undefined {
    if (outline !== undefined && outline >= 0 && outline < 9) return outline + 1;
    let id = styleId;
    for (let guard = 0; id && guard < 12; guard++) {
      const s = this.styles.get(id);
      const name = (s?.name ?? id).toLowerCase();
      if (name === "title") return 0;
      const m = /^heading\s*(\d)$/.exec(name);
      if (m) return Number(m[1]);
      if (s?.outline !== undefined && s.outline >= 0 && s.outline < 9) return s.outline + 1;
      id = s?.basedOn;
    }
    return undefined;
  }

  // ---- WordprocessingML stories ----

  readStory(idx: number, kind: StoryKind): void {
    if (idx < 0) return;
    const part = this.parts[idx];
    const xml = part.xml;
    const storyIndex = this.stories.length;
    const sb = new TextBuilder();
    const sc = new XmlScanner(xml);
    /** Open (non-self-closing) element names, canonical prefixes. */
    const stack: string[] = [];
    // Namespace prefix normalization: only needed when the part does not use the conventional prefixes.
    let rename: Map<string, string> | null = null;

    // output state
    let b = sb;
    let container: DocxBlock[] = sb.blocks;
    const containerStack: DocxBlock[][] = [];
    const tableStack: {
      block: { kind: "table"; rows: DocxBlock[][][] };
      row: DocxBlock[][] | null;
      cellCount: number;
      hiddenCell?: boolean;
    }[] = [];
    const txbxStack: { b: TextBuilder; container: DocxBlock[]; para: ParaState | null }[] = [];
    const trStack: { start: number; deleted: boolean; hidden?: boolean }[] = [];
    const delStack: XmlLoc[] = [];
    let para: ParaState | null = null;
    let note: string | undefined;
    let pendingPageBreak = false;

    // run / revision / field / alternate-content state
    let runFlags = 0;
    let runStart = -1;
    let runHasCommentRef = false;
    let insDepth = 0;
    let delDepth = 0;
    let linkDepth = 0;
    let suppressDepth = 0; // > 0 inside an mc:Fallback whose mc:Choice was already extracted
    const fields: FieldState[] = [];
    const acStack: AcFrame[] = [];
    const created: CreatedRec[] = [];

    const rev = (): 1 | 2 | undefined => (delDepth > 0 ? 2 : insDepth > 0 ? 1 : undefined);
    /** Nearest active fallback collector (innermost frame whose mc:Fallback is being suppressed). */
    const collector = (): Shadow[] | null => {
      for (let i = acStack.length - 1; i >= 0; i--) if (acStack[i].collector) return acStack[i].collector;
      return null;
    };
    const shadow = (kind: SegmentKind, text: string, xs: number, xe: number) =>
      collector()?.push({ kind, text, part: idx, xs, xe });

    const emit = (text: string, kind: SegmentKind, xs: number, xe: number) => {
      if (text.length === 0) return;
      if (suppressDepth > 0) {
        shadow(kind, text, xs, xe);
        return;
      }
      const r = rev();
      if (para) {
        const isDel = r === 2;
        // keep deleted and surviving words apart for the model: "Szymańskiej; apl." (only between letters/digits)
        if (
          para.lastDel !== null &&
          para.lastDel !== isDel &&
          b.len > para.para.start &&
          isWordCode(b.lastChar) &&
          isWordCode(text.charCodeAt(0))
        ) {
          b.push(this.revSep);
        }
        para.lastDel = isDel;
      }
      const start = b.len;
      b.push(text);
      const seg: Segment = { start, end: b.len, kind, part: idx, xs, xe };
      if (r) seg.rev = r;
      b.segs.push(seg);
      if (acStack.length) created.push({ seg, text });
      if (para) {
        // Word does not display text from hidden rows or continuation cells. Preserve
        // the text and its offsets for binary redaction, and flag it for visible-only output.
        const hiddenTableText = trStack.some((row) => row.hidden) || tableStack.some((table) => table.hiddenCell);
        const f =
          runFlags |
          (hiddenTableText ? F_HIDDEN : 0) |
          (r === 1 ? F_INS : r === 2 ? F_DEL : 0) |
          (linkDepth > 0 ? F_LINK : 0);
        const runs = para.para.runs;
        const last = runs[runs.length - 1];
        if (last && last.end === start && last.f === f) last.end = b.len;
        else runs.push({ start, end: b.len, f });
      }
    };

    const pageBreak = () => {
      // a break before any text of the current paragraph starts a page at this paragraph, otherwise at the next one
      if (para && para.para.end === -1 && b.len === para.para.start) para.hasPageBreakBefore = true;
      else pendingPageBreak = true;
    };

    const openPara = () => {
      // a separator is needed after any earlier paragraph of this builder, even an empty one
      if (b.len > 0 || b.paras.length > 0) b.push(b.pendingSep);
      b.pendingSep = "\n";
      const p: DocxParagraph = { start: b.len, end: -1, story: storyIndex, runs: [] };
      if (txbxStack.length > 0) p.textbox = true;
      if (note !== undefined) p.note = note;
      para = { para: p, b, container, deferred: [], lastDel: null, hasPageBreakBefore: pendingPageBreak };
      pendingPageBreak = false;
    };

    const closePara = () => {
      const ps = para;
      if (!ps) return;
      para = null;
      ps.para.end = ps.b.len;
      if (ps.hasPageBreakBefore && (ps.b.paras.length > 0 || this.out.len > 0)) ps.container.push({ kind: "break" });
      ps.b.paras.push(ps.para);
      ps.container.push({ kind: "p", p: ps.b.paras.length - 1 });
      for (const d of ps.deferred) {
        if (d.len === 0 && d.paras.length === 0) continue;
        // text-box paragraphs follow their anchor paragraph (always present, maybe empty), in the same container
        ps.b.push("\n");
        const poff = ps.b.paras.length;
        const blocks = d.blocks;
        d.blocks = [];
        ps.b.append(d);
        for (const x of remapBlocks(blocks, poff)) ps.container.push(x);
      }
    };

    const finalizeField = (f: FieldState) => {
      this.stats.fields++;
      if (f.pieces.length === 0) return;
      const instr = f.pieces.map((p) => p.text).join("");
      const kw = /^\s*([A-Za-z]+)/.exec(instr)?.[1]?.toUpperCase() ?? "";
      if (!kw || SKIP_FIELDS.has(kw)) return;
      if (suppressDepth > 0) {
        for (const p of f.pieces) shadow(p.kind, p.text, p.xs, p.xe);
        return;
      }
      const fb = this.fieldsB;
      if (fb.len > 0) fb.push("\n");
      const p: DocxParagraph = { start: fb.len, end: fb.len, story: -1, runs: [] };
      for (const piece of f.pieces) {
        const start = fb.len;
        fb.push(piece.text);
        const seg: Segment = { start, end: fb.len, kind: piece.kind, part: piece.part, xs: piece.xs, xe: piece.xe };
        if (piece.rev) seg.rev = piece.rev;
        fb.segs.push(seg);
        if (acStack.length) created.push({ seg, text: piece.text });
      }
      p.end = fb.len;
      p.runs.push({ start: p.start, end: p.end, f: 0 });
      fb.paras.push(p);
      fb.blocks.push({ kind: "p", p: fb.paras.length - 1 });
    };

    /** End offset of the element just opened (skips its content when it is not self-closing). */
    const elementEnd = (): number => (sc.selfClosing ? sc.end : (sc.skipElement(), sc.end));
    const inRunProps = (parent: string) => parent === "w:rPr" && stack[stack.length - 2] === "w:r";

    for (let t = sc.next(); t !== TOK_EOF; t = sc.next()) {
      if (t === TOK_CLOSE) {
        const name = stack.pop() ?? "";
        switch (name) {
          case "w:p":
            closePara();
            break;
          case "w:r":
            if (runHasCommentRef) this.structure.commentMarks.push({ part: idx, start: runStart, end: sc.end });
            runFlags = 0;
            runStart = -1;
            runHasCommentRef = false;
            break;
          case "w:ins":
          case "w:moveTo":
            insDepth--;
            this.structure.revUnwrap.push({ part: idx, start: sc.start, end: sc.end });
            break;
          case "w:del":
          case "w:moveFrom": {
            delDepth--;
            const loc = delStack.pop();
            if (loc) loc.end = sc.end;
            break;
          }
          case "w:hyperlink":
            linkDepth--;
            break;
          case "w:tc":
            container = containerStack.pop() ?? sb.blocks;
            break;
          case "w:tr": {
            const tr = trStack.pop();
            if (tr?.deleted) this.structure.revRemove.push({ part: idx, start: tr.start, end: sc.end });
            break;
          }
          case "w:tbl":
            if (suppressDepth === 0) tableStack.pop();
            break;
          case "w:txbxContent": {
            const fr = txbxStack.pop();
            if (!fr) break;
            if (para) closePara(); // malformed: unclosed paragraph inside the text box
            const inner = b;
            b = fr.b;
            container = fr.container;
            para = fr.para;
            if (suppressDepth > 0) break;
            if (para) para.deferred.push(inner);
            else {
              // text box outside a paragraph (unusual): append in place
              if ((b.len > 0 || b.paras.length > 0) && inner.paras.length > 0) b.push("\n");
              const poff = b.paras.length;
              const blocks = inner.blocks;
              inner.blocks = [];
              b.append(inner);
              for (const x of remapBlocks(blocks, poff)) container.push(x);
            }
            break;
          }
          case "w:footnote":
          case "w:endnote":
          case "w:comment":
            note = undefined;
            break;
          case "mc:Choice": {
            const ac = acStack[acStack.length - 1];
            if (ac && !ac.choiceTaken) {
              ac.choiceTaken = true;
              if (ac.parentCollector) ac.choiceTo = ac.parentCollector.length;
              else ac.createdTo = created.length;
            }
            break;
          }
          case "mc:Fallback": {
            const ac = acStack[acStack.length - 1];
            if (ac && ac.collector) {
              suppressDepth--;
              const nodes = ac.collector;
              ac.collector = null;
              this.alignFallback(ac, nodes, created, idx, sc.end);
            }
            break;
          }
          case "mc:AlternateContent":
            acStack.pop();
            if (!acStack.length) created.length = 0;
            break;
          default:
            break;
        }
        continue;
      }

      // ---- open tag ----
      let name = sc.name;
      if (stack.length === 0) rename = this.prefixRenames(sc);
      if (rename) {
        const c = name.indexOf(":");
        const to = rename.get(c < 0 ? "" : name.slice(0, c));
        if (to !== undefined) name = `${to}:${c < 0 ? name : name.slice(c + 1)}`;
      }
      const parent = stack.length ? stack[stack.length - 1] : "";
      const selfClosing = sc.selfClosing;
      let push = !selfClosing;

      switch (name) {
        case "w:p":
          if (suppressDepth === 0) {
            if (para) closePara();
            openPara();
          }
          break;
        case "w:pStyle":
          if (parent === "w:pPr" && para) {
            const v = sc.attr("w:val");
            if (v) {
              para.para.style = v;
              const h = this.headingLevel(v, undefined);
              if (h !== undefined) para.para.heading = h;
            }
          }
          break;
        case "w:outlineLvl":
          if (parent === "w:pPr" && para) {
            const h = this.headingLevel(undefined, Number(sc.attr("w:val")));
            if (h !== undefined) para.para.heading = h;
          }
          break;
        case "w:jc":
          if (parent === "w:pPr" && para) {
            const v = sc.attr("w:val");
            if (v === "center" || v === "right" || v === "both") para.para.align = v;
            else if (v === "end") para.para.align = "right";
            else if (v === "distribute") para.para.align = "both";
          }
          break;
        case "w:numId":
          if (parent === "w:numPr" && para) {
            const v = sc.attr("w:val") ?? "0";
            if (v !== "0") para.para.list = { numId: v, ilvl: para.para.list?.ilvl ?? 0 };
          }
          break;
        case "w:ilvl":
          if (parent === "w:numPr" && para)
            para.para.list = { numId: para.para.list?.numId ?? "", ilvl: Number(sc.attr("w:val") ?? 0) };
          break;
        case "w:pageBreakBefore":
          if (parent === "w:pPr" && para) {
            const v = sc.attr("w:val");
            if (v !== "0" && v !== "false") {
              para.hasPageBreakBefore = true;
              if (kind === "body") this.stats.pageBreaks++;
            }
          }
          break;
        case "w:lastRenderedPageBreak":
          if (kind === "body" && suppressDepth === 0) this.stats.renderedPageBreaks++;
          pageBreak();
          break;
        case "w:r":
          runFlags = 0;
          runStart = sc.start;
          runHasCommentRef = false;
          break;
        case "w:b":
        case "w:i":
        case "w:strike":
        case "w:dstrike":
        case "w:caps":
        case "w:smallCaps":
          if (inRunProps(parent)) {
            const v = sc.attr("w:val");
            const on = v === undefined || (v !== "0" && v !== "false" && v !== "off");
            const bit =
              name === "w:b"
                ? F_BOLD
                : name === "w:i"
                  ? F_ITALIC
                  : name === "w:caps"
                    ? F_CAPS
                    : name === "w:smallCaps"
                      ? F_SMALLCAPS
                      : F_STRIKE;
            runFlags = on ? runFlags | bit : runFlags & ~bit;
          }
          break;
        case "w:vanish":
        case "w:webHidden":
        case "w:specVanish":
          if (inRunProps(parent)) {
            const value = sc.attr("w:val");
            if (value !== "0" && value !== "false" && value !== "off") runFlags |= F_HIDDEN;
          }
          break;
        case "w:u":
          if (inRunProps(parent)) {
            const v = sc.attr("w:val");
            runFlags = v && v !== "none" ? runFlags | F_UNDERLINE : runFlags & ~F_UNDERLINE;
          }
          break;
        case "w:vertAlign":
          if (inRunProps(parent)) {
            const v = sc.attr("w:val");
            runFlags =
              (runFlags & ~(F_SUPER | F_SUB)) | (v === "superscript" ? F_SUPER : v === "subscript" ? F_SUB : 0);
          }
          break;
        case "w:t":
        case "w:delText":
        case "m:t":
          if (!selfClosing) {
            const cs = sc.end;
            const ce = sc.skipElement();
            push = false;
            emit(normalizeNodeText(decodeXml(xml.slice(cs, ce))), "text", cs, ce);
          }
          break;
        case "w:instrText":
        case "w:delInstrText":
          if (!selfClosing) {
            const cs = sc.end;
            const ce = sc.skipElement();
            push = false;
            const f = fields[fields.length - 1];
            if (f && f.phase === "instr") {
              const r = rev();
              f.pieces.push({
                text: normalizeNodeText(decodeXml(xml.slice(cs, ce))),
                kind: "instr",
                part: idx,
                xs: cs,
                xe: ce,
                ...(r ? { rev: r } : {}),
              });
            }
          }
          break;
        case "w:fldChar": {
          const ft = sc.attr("w:fldCharType");
          if (ft === "begin") fields.push({ phase: "instr", pieces: [] });
          else if (ft === "separate") {
            const f = fields[fields.length - 1];
            if (f) f.phase = "result";
          } else if (ft === "end") {
            const f = fields.pop();
            if (f) finalizeField(f);
          }
          break;
        }
        case "w:fldSimple": {
          const r = sc.attrRange("w:instr");
          if (r)
            finalizeField({
              phase: "result",
              pieces: [
                {
                  text: normalizeNodeText(decodeXml(xml.slice(r[0], r[1]))),
                  kind: "attr",
                  part: idx,
                  xs: r[0],
                  xe: r[1],
                },
              ],
            });
          break;
        }
        case "w:tab":
        case "w:ptab":
          if (parent === "w:r") {
            const s0 = sc.start;
            push = false;
            emit("\t", "char", s0, elementEnd());
          }
          break;
        case "w:br":
        case "w:cr":
          if (parent === "w:r") {
            const type = sc.attr("w:type");
            const s0 = sc.start;
            push = false;
            const e0 = elementEnd();
            if (type === "page") {
              pageBreak();
              if (kind === "body" && suppressDepth === 0) this.stats.pageBreaks++;
            }
            emit("\n", "char", s0, e0);
          }
          break;
        case "w:noBreakHyphen":
          if (parent === "w:r") {
            const s0 = sc.start;
            push = false;
            emit("-", "char", s0, elementEnd());
          }
          break;
        case "w:sym":
          if (parent === "w:r") {
            const code = parseInt(sc.attr("w:char") ?? "", 16);
            // symbol-font code points (U+F000..) are not meaningful text: show a placeholder
            const ch =
              Number.isFinite(code) && code > 0 && code < 0xd800 && !(code >= 0xe000 && code <= 0xf8ff)
                ? String.fromCharCode(code)
                : "□";
            const s0 = sc.start;
            push = false;
            emit(ch, "char", s0, elementEnd());
          }
          break;
        case "w:ins":
        case "w:moveTo":
          this.authorAttrs(idx, sc, name);
          if (parent === "w:rPr" || parent === "w:trPr" || parent === "w:tcPr" || parent === "w:numPr") {
            // paragraph-mark / row / cell insertion marker
            const s0 = sc.start;
            push = false;
            this.structure.revRemove.push({ part: idx, start: s0, end: elementEnd() });
          } else if (!selfClosing) {
            insDepth++;
            if (suppressDepth === 0) this.stats.ins++;
            this.structure.revUnwrap.push({ part: idx, start: sc.start, end: sc.end });
          }
          break;
        case "w:del":
        case "w:moveFrom":
          this.authorAttrs(idx, sc, name);
          if (parent === "w:rPr" || parent === "w:trPr" || parent === "w:tcPr" || parent === "w:numPr") {
            if (parent === "w:trPr" && trStack.length) trStack[trStack.length - 1].deleted = true;
            else if (parent === "w:rPr" && stack[stack.length - 2] === "w:pPr") this.structure.deletedParagraphMarks++;
            const s0 = sc.start;
            push = false;
            this.structure.revRemove.push({ part: idx, start: s0, end: elementEnd() });
          } else if (!selfClosing) {
            delDepth++;
            if (suppressDepth === 0) this.stats.del++;
            const loc: XmlLoc = { part: idx, start: sc.start, end: -1 }; // end set when the element closes
            this.structure.revRemove.push(loc);
            delStack.push(loc);
          }
          break;
        case "w:cellIns":
        case "w:cellDel":
        case "w:cellMerge":
        case "w:moveFromRangeStart":
        case "w:moveToRangeStart":
        case "w:moveFromRangeEnd":
        case "w:moveToRangeEnd": {
          this.authorAttrs(idx, sc, name);
          const s0 = sc.start;
          push = false;
          this.structure.revRemove.push({ part: idx, start: s0, end: elementEnd() });
          break;
        }
        case "w:hyperlink": {
          if (!selfClosing) linkDepth++;
          const r = sc.attrRange("w:tooltip");
          if (r)
            this.addValue("links", "tooltip", decodeXml(xml.slice(r[0], r[1])), {
              part: idx,
              start: r[0],
              end: r[1],
              kind: "attr",
              field: "tooltip",
              scrub: "keep",
            });
          break;
        }
        case "w:tbl":
          if (suppressDepth === 0 && !selfClosing) {
            const block: { kind: "table"; rows: DocxBlock[][][] } = { kind: "table", rows: [] };
            if (para) closePara(); // malformed: table inside an open paragraph
            container.push(block);
            tableStack.push({ block, row: null, cellCount: 0 });
            this.stats.tables++;
          }
          break;
        case "w:tr":
          if (!selfClosing) {
            trStack.push({ start: sc.start, deleted: false });
            const ts = tableStack[tableStack.length - 1];
            if (suppressDepth === 0 && ts) {
              ts.row = [];
              ts.block.rows.push(ts.row);
              ts.cellCount = 0;
            }
          }
          break;
        case "w:tc":
          if (!selfClosing) {
            containerStack.push(container);
            const ts = tableStack[tableStack.length - 1];
            if (suppressDepth === 0 && ts) {
              ts.hiddenCell = false;
              if (!ts.row) {
                ts.row = [];
                ts.block.rows.push(ts.row);
              }
              const cell: DocxBlock[] = [];
              ts.row.push(cell);
              if (ts.cellCount > 0 && (b.len > 0 || b.paras.length > 0)) b.pendingSep = "\t";
              ts.cellCount++;
              container = cell;
            }
          }
          break;
        case "w:hidden":
          if (parent === "w:trPr" && trStack.length) {
            const value = sc.attr("w:val");
            trStack[trStack.length - 1].hidden = value !== "off" && value !== "false" && value !== "0";
          }
          break;
        case "w:hMerge":
        case "w:vMerge":
          if (parent === "w:tcPr" && tableStack.length && sc.attr("w:val") !== "restart")
            tableStack[tableStack.length - 1].hiddenCell = true;
          break;
        case "w:txbxContent":
          if (!selfClosing) {
            if (suppressDepth === 0) this.stats.textboxes++;
            txbxStack.push({ b, container, para });
            b = new TextBuilder();
            container = b.blocks;
            para = null;
          }
          break;
        case "w:footnote":
        case "w:endnote": {
          const type = sc.attr("w:type");
          if (type === "separator" || type === "continuationSeparator" || type === "continuationNotice") {
            if (!selfClosing) {
              sc.skipElement();
              push = false;
            }
          } else {
            note = sc.attr("w:id");
            if (name === "w:footnote") this.stats.footnotes++;
          }
          break;
        }
        case "w:comment":
          note = sc.attr("w:id");
          this.stats.comments++;
          this.authorAttrs(idx, sc, name);
          break;
        case "w:commentRangeStart":
        case "w:commentRangeEnd": {
          const s0 = sc.start;
          push = false;
          this.structure.commentMarks.push({ part: idx, start: s0, end: elementEnd() });
          break;
        }
        case "w:commentReference":
          if (runStart >= 0) runHasCommentRef = true;
          else this.structure.commentMarks.push({ part: idx, start: sc.start, end: sc.end });
          break;
        case "w:sdtPr":
        case "w:sdtEndPr":
          // content-control properties: no visible text
          if (!selfClosing) {
            sc.skipElement();
            push = false;
          }
          break;
        case "w:smartTagPr":
        case "w:customXmlPr":
          if (!selfClosing) {
            // smart tags / custom XML markup may carry values ("FirstName" = "Jan")
            const from = sc.end;
            const to = sc.skipElement();
            push = false;
            this.scanAttrValues(idx, from, to, "w:attr", "w:val", "smart tag attribute");
          }
          break;
        case "mc:AlternateContent":
          if (!selfClosing) {
            acStack.push({
              choiceTaken: false,
              createdFrom: created.length,
              createdTo: created.length,
              parentCollector: suppressDepth > 0 ? collector() : null,
              choiceFrom: 0,
              choiceTo: 0,
              collector: null,
              fbStart: -1,
            });
          }
          break;
        case "mc:Choice": {
          const ac = acStack[acStack.length - 1];
          if (ac && ac.choiceTaken && !selfClosing) {
            // further choices are never shown once the first one is understood; removed on rewrite
            const s0 = sc.start;
            push = false;
            this.structure.dropFallback.push({ part: idx, start: s0, end: elementEnd() });
          } else if (ac) {
            if (ac.parentCollector) ac.choiceFrom = ac.parentCollector.length;
            else ac.createdFrom = created.length;
          }
          break;
        }
        case "mc:Fallback": {
          const ac = acStack[acStack.length - 1];
          if (ac && ac.choiceTaken && !selfClosing) {
            // same content as the processed mc:Choice (Word writes both): map it, do not extract it twice
            suppressDepth++;
            ac.fbStart = sc.start;
            ac.collector = [];
          }
          break;
        }
        case "wp:docPr":
        case "pic:cNvPr":
        case "wps:cNvPr":
        case "a14:cNvPr": {
          this.attrValue("alt", "alt text", idx, sc, "descr", "keep");
          this.attrValue("alt", "image title", idx, sc, "title", "keep");
          const nr = sc.attrRange("name");
          if (nr) {
            const v = decodeXml(xml.slice(nr[0], nr[1]));
            if (/\.[a-z0-9]{2,4}$/i.test(v))
              this.addValue("alt", "image name", v, {
                part: idx,
                start: nr[0],
                end: nr[1],
                kind: "attr",
                field: "image name",
                scrub: "keep",
              });
          }
          break;
        }
        case "v:shape":
        case "v:rect":
        case "v:roundrect":
        case "v:oval":
        case "v:group":
          this.attrValue("alt", "alt text", idx, sc, "alt", "keep");
          break;
        case "v:imagedata":
          this.attrValue("alt", "image title", idx, sc, "o:title", "keep");
          break;
        case "v:textpath":
          this.attrValue("alt", "watermark", idx, sc, "string", "keep");
          break;
        case "w:permStart":
          this.attrValue("metadata", "editor", idx, sc, "w:ed", "blank");
          break;
        case "w:altChunk":
          this.altChunks++;
          break;
        default:
          if (CHANGE_ELEMS.has(name)) {
            // formatting revision: the author is metadata, the old properties are not text
            this.authorAttrs(idx, sc, name);
            const s0 = sc.start;
            push = false;
            this.structure.revRemove.push({ part: idx, start: s0, end: elementEnd() });
          }
          break;
      }
      if (push) stack.push(name);
    }
    while (para) closePara(); // malformed input: unclosed paragraph

    // append the story to the document text (stories without text, e.g. separator-only endnotes, are omitted)
    if (sb.len === 0) return;
    if (this.out.len > 0) this.out.push("\n\n");
    const start = this.out.len;
    const poff = this.out.paras.length;
    const blocks = sb.blocks;
    sb.blocks = [];
    this.out.append(sb);
    this.stories.push({ kind, part: part.name, start, end: this.out.len, blocks: remapBlocks(blocks, poff) });
  }

  /** Records w:author / w:initials of revision and comment elements. */
  private authorAttrs(idx: number, sc: XmlScanner, name: string): void {
    const isComment = name === "w:comment";
    const a = this.attrValue(
      "metadata",
      isComment ? "comment author" : "revision author",
      idx,
      sc,
      "w:author",
      "author",
    );
    if (a !== undefined) {
      const list = isComment ? this.metadata.commentAuthors : this.metadata.revisionAuthors;
      if (!list.includes(a)) list.push(a);
    }
    if (isComment) this.attrValue("metadata", "comment initials", idx, sc, "w:initials", "initials");
  }

  /** Attribute `attr` of every `elem` element between `from` and `to`. */
  private scanAttrValues(idx: number, from: number, to: number, elem: string, attr: string, field: string): void {
    const sc = new XmlScanner(this.parts[idx].xml, from);
    for (let t = sc.next(); t !== TOK_EOF && sc.start < to; t = sc.next()) {
      if (t === TOK_OPEN && sc.name === elem) this.attrValue("metadata", field, idx, sc, attr, "blank");
    }
  }

  private prefixRenames(sc: XmlScanner): Map<string, string> | null {
    let map: Map<string, string> | null = null;
    for (const a of sc.attrs()) {
      if (a.name !== "xmlns" && !a.name.startsWith("xmlns:")) continue;
      const pre = a.name === "xmlns" ? "" : a.name.slice(6);
      const canon = CANON_NS[a.value];
      if (canon !== undefined && canon !== pre) (map ??= new Map()).set(pre, canon);
    }
    return map;
  }

  /**
   * Maps the text nodes of a suppressed mc:Fallback onto the mc:Choice content they duplicate (same node texts in
   * the same order). Mapped nodes become shadows (rewritten together with their primary); if the copies differ the
   * whole fallback is removed on rewrite instead, so no unmapped text can survive.
   */
  private alignFallback(ac: AcFrame, nodes: Shadow[], created: CreatedRec[], idx: number, fbEnd: number): void {
    const textual = (k: SegmentKind) => k === "text" || k === "char" || k === "instr" || k === "attr";
    const targets: { text: string; kind: SegmentKind; link: (locs: XmlLoc[]) => void }[] = ac.parentCollector
      ? ac.parentCollector.slice(ac.choiceFrom, ac.choiceTo).map((t) => ({
          text: t.text,
          kind: t.kind,
          link: (l: XmlLoc[]) => {
            (t.twins ??= []).push(...l);
          },
        }))
      : created
          .slice(ac.createdFrom, ac.createdTo)
          .filter((c) => textual(c.seg.kind))
          .map((c) => ({
            text: c.text,
            kind: c.seg.kind,
            link: (l: XmlLoc[]) => {
              (c.seg.shadows ??= []).push(...l);
            },
          }));
    let ok = targets.length === nodes.length;
    for (let i = 0; ok && i < nodes.length; i++)
      ok = targets[i].text === nodes[i].text && targets[i].kind === nodes[i].kind;
    if (ok) {
      for (let i = 0; i < nodes.length; i++)
        targets[i].link([{ part: nodes[i].part, start: nodes[i].xs, end: nodes[i].xe }, ...(nodes[i].twins ?? [])]);
    } else {
      this.structure.dropFallback.push({ part: idx, start: ac.fbStart, end: fbEnd });
      this.warnings.push(
        `mc:Fallback content in ${this.parts[idx].name} differs from mc:Choice; it is removed on rewrite`,
      );
    }
  }

  // ---- other parts ----

  /** Formatting-revision authors in styles/numbering/settings + settings values. */
  readAux(idx: number): void {
    if (idx < 0) return;
    const part = this.parts[idx];
    const sc = new XmlScanner(part.xml);
    for (let t = sc.next(); t !== TOK_EOF; t = sc.next()) {
      if (t !== TOK_OPEN) continue;
      const n = sc.name;
      if (AUTHOR_ELEMS.has(n)) {
        this.authorAttrs(idx, sc, n);
        if (CHANGE_ELEMS.has(n) || n === "w:ins" || n === "w:del") {
          const s0 = sc.start;
          const e0 = sc.selfClosing ? sc.end : (sc.skipElement(), sc.end);
          this.structure.revRemove.push({ part: idx, start: s0, end: e0 });
        }
      } else if (part.kind === "settings") {
        if (n === "w:docVar") {
          const nm = sc.attr("w:name") ?? "";
          this.attrValue("metadata", `document variable ${nm}`, idx, sc, "w:val", "blank");
        } else if (n === "w:connectString" || n === "w:query" || n === "w:udl" || n === "w:mailSubject") {
          this.attrValue("metadata", `mail merge ${localName(n)}`, idx, sc, "w:val", "blank");
        }
      }
    }
  }

  readPeople(idx: number): void {
    if (idx < 0) return;
    const sc = new XmlScanner(this.parts[idx].xml);
    for (let t = sc.next(); t !== TOK_EOF; t = sc.next()) {
      if (t !== TOK_OPEN) continue;
      const n = localName(sc.name);
      if (n === "person") {
        const a = this.attrValue(
          "metadata",
          "revision author",
          idx,
          sc,
          sc.name.includes(":") ? `${sc.name.split(":")[0]}:author` : "author",
          "author",
        );
        if (a !== undefined && !this.metadata.revisionAuthors.includes(a)) this.metadata.revisionAuthors.push(a);
      } else if (n === "presenceInfo") {
        const pre = sc.name.includes(":") ? `${sc.name.split(":")[0]}:` : "";
        this.attrValue("metadata", "account id", idx, sc, `${pre}userId`, "presence");
        const s0 = sc.start;
        this.structure.presence.push({
          part: idx,
          start: s0,
          end: sc.selfClosing ? sc.end : (sc.skipElement(), sc.end),
        });
      }
    }
  }

  readCore(idx: number): void {
    if (idx < 0) return;
    const xml = this.parts[idx].xml;
    const sc = new XmlScanner(xml);
    for (let t = sc.next(); t !== TOK_EOF; t = sc.next()) {
      if (t !== TOK_OPEN || sc.selfClosing) continue;
      const field = CORE_FIELDS[sc.name];
      const n = sc.name;
      if (n === "dcterms:created" || n === "dcterms:modified") {
        const cs = sc.end;
        const ce = sc.skipElement();
        this.metadata[n === "dcterms:created" ? "created" : "modified"] = decodeXml(xml.slice(cs, ce));
        continue;
      }
      if (!field) continue;
      const cs = sc.end;
      const ce = sc.skipElement();
      const value = decodeXml(xml.slice(cs, ce));
      const scrub: ScrubPolicy = field === "creator" || field === "lastModifiedBy" ? "author" : "blank";
      this.addValue("metadata", field, value, { part: idx, start: cs, end: ce, kind: "elem", field, scrub });
      if (field in { title: 1, subject: 1, creator: 1, lastModifiedBy: 1, description: 1, keywords: 1 }) {
        (this.metadata as unknown as Record<string, string>)[field] = value;
      }
    }
  }

  readApp(idx: number): void {
    if (idx < 0) return;
    const xml = this.parts[idx].xml;
    const sc = new XmlScanner(xml);
    let inTitles = 0;
    for (let t = sc.next(); t !== TOK_EOF; t = sc.next()) {
      const ln = localName(sc.name);
      if (t === TOK_CLOSE) {
        if (ln === "TitlesOfParts") inTitles = 0;
        continue;
      }
      if (sc.selfClosing) continue;
      if (ln === "TitlesOfParts") {
        inTitles = 1;
        continue;
      }
      if (ln === "Pages" || ln === "Words") {
        const cs = sc.end;
        const n = Number(decodeXml(xml.slice(cs, sc.skipElement())).trim());
        if (Number.isFinite(n) && n > 0) this.metadata[ln === "Pages" ? "pages" : "words"] = n;
        continue;
      }
      if (APP_FIELDS.has(ln) || (inTitles && (ln === "lpstr" || ln === "lpwstr"))) {
        const field = inTitles ? "title of part" : ln === "HyperlinkBase" ? "hyperlink base" : ln.toLowerCase();
        const cs = sc.end;
        const ce = sc.skipElement();
        const value = decodeXml(xml.slice(cs, ce));
        this.addValue("metadata", field, value, { part: idx, start: cs, end: ce, kind: "elem", field, scrub: "blank" });
        if (ln === "Company") this.metadata.company = value;
        if (ln === "Manager") this.metadata.manager = value;
      }
    }
  }

  readCustom(idx: number): void {
    if (idx < 0) return;
    const xml = this.parts[idx].xml;
    const sc = new XmlScanner(xml);
    let prop = "";
    for (let t = sc.next(); t !== TOK_EOF; t = sc.next()) {
      if (t !== TOK_OPEN) continue;
      const ln = localName(sc.name);
      if (ln === "property") {
        prop = sc.attr("name") ?? "";
        continue;
      }
      if (sc.selfClosing || !sc.name.startsWith("vt:")) continue;
      const stringy = ln === "lpwstr" || ln === "lpstr" || ln === "bstr";
      const cs = sc.end;
      const ce = sc.skipElement();
      const field = `custom property ${prop}`;
      this.addValue("metadata", field, decodeXml(xml.slice(cs, ce)), {
        part: idx,
        start: cs,
        end: ce,
        kind: "elem",
        field,
        scrub: stringy ? "blank" : "keep",
      });
    }
  }

  readCustomXml(idx: number): void {
    if (idx < 0) return;
    const xml = this.parts[idx].xml;
    const sc = new XmlScanner(xml);
    let depth = 0;
    let leafStart = -1;
    let leafName = "";
    for (let t = sc.next(); t !== TOK_EOF; t = sc.next()) {
      if (t === TOK_OPEN) {
        if (depth === 0 && /(^|:)(schema|contentTypeSchema)$/.test(sc.name)) return; // SharePoint schema, no values
        if (sc.selfClosing) {
          leafStart = -1;
          continue;
        }
        depth++;
        leafStart = sc.end;
        leafName = localName(sc.name);
      } else {
        depth--;
        if (leafStart >= 0) {
          const value = decodeXml(xml.slice(leafStart, sc.start));
          if (value.trim() && value.length <= 2000) {
            const field = `custom XML ${leafName}`;
            this.addValue("metadata", field, value, {
              part: idx,
              start: leafStart,
              end: sc.start,
              kind: "elem",
              field,
              scrub: "blank",
            });
          }
        }
        leafStart = -1;
      }
    }
  }

  /** SmartArt data/drawing parts and charts: DrawingML a:t text and chart string caches. */
  readDrawingPart(idx: number): void {
    if (idx < 0) return;
    const part = this.parts[idx];
    const xml = part.xml;
    const storyIndex = this.stories.length;
    const story: DocxStory = { kind: "drawing", part: part.name, start: 0, end: 0, blocks: [] };
    const b = new TextBuilder();
    const sc = new XmlScanner(xml);
    let p: DocxParagraph | null = null;
    let inStrCache = 0;
    const flush = () => {
      if (!p) return;
      p.end = b.len;
      if (p.end > p.start) {
        b.paras.push(p);
        b.blocks.push({ kind: "p", p: b.paras.length - 1 });
      }
      p = null;
    };
    for (let t = sc.next(); t !== TOK_EOF; t = sc.next()) {
      const ln = localName(sc.name);
      if (t === TOK_CLOSE) {
        if (ln === "p") flush();
        else if (ln === "strCache") inStrCache--;
        continue;
      }
      if (sc.selfClosing) continue;
      if (ln === "strCache") {
        inStrCache++;
        continue;
      }
      if (sc.name === "a:t" || (inStrCache > 0 && sc.name === "c:v")) {
        const cs = sc.end;
        const ce = sc.skipElement();
        const text = decodeXml(xml.slice(cs, ce)).replace(/[\t\n\r]/g, " ");
        if (!text) continue;
        if (!p) {
          if (b.len > 0) b.push("\n");
          p = { start: b.len, end: b.len, story: storyIndex, runs: [] };
        }
        const start = b.len;
        b.push(text);
        b.segs.push({ start, end: b.len, kind: "text", part: idx, xs: cs, xe: ce });
        p.runs.push({ start, end: b.len, f: 0 });
        if (sc.name === "c:v") flush();
      }
    }
    flush();
    if (b.len === 0) return;
    if (this.out.len > 0) this.out.push("\n\n");
    const off = this.out.len;
    const poff = this.out.paras.length;
    const blocks = b.blocks;
    b.blocks = [];
    this.out.append(b);
    story.blocks = blocks.map((x) => (x.kind === "p" ? { kind: "p", p: x.p + poff } : x));
    story.start = off;
    story.end = this.out.len;
    this.stories.push(story);
  }

  // ---- assembly ----

  finish(entryNames: string[], images: number): DocxExtraction {
    const out = this.out;
    // fields story
    if (this.fieldsB.len > 0) this.appendSynthetic("fields", this.fieldsB);
    // value stories
    for (const kind of ["links", "alt", "metadata"] as const) {
      const vb = new TextBuilder();
      const storyIndex = this.stories.length;
      for (let i = 0; i < this.values.length; i++) {
        const v = this.values[i];
        if (v.story !== kind) continue;
        if (vb.len > 0) vb.push("\n");
        const p: DocxParagraph = { start: vb.len, end: vb.len, story: storyIndex, runs: [] };
        const label = `${v.fields.join(", ")}: `;
        vb.push(label);
        p.label = label.length;
        // values with line breaks (multi-line descriptions) keep them, mapped 1:1
        const start = vb.len;
        vb.push(v.value);
        const [first, ...rest] = v.locs;
        const seg: Segment = {
          start,
          end: vb.len,
          kind: first.kind,
          part: first.part,
          xs: first.start,
          xe: first.end,
          value: i,
        };
        if (rest.length) seg.shadows = rest.map((l) => ({ part: l.part, start: l.start, end: l.end }));
        vb.segs.push(seg);
        p.end = vb.len;
        p.runs.push({ start, end: vb.len, f: 0 });
        vb.paras.push(p);
        vb.blocks.push({ kind: "p", p: vb.paras.length - 1 });
      }
      if (vb.len > 0) this.appendSynthetic(kind, vb);
    }
    // set story indices for synthetic paragraphs
    for (let s = 0; s < this.stories.length; s++) {
      const st = this.stories[s];
      const visit = (bs: DocxBlock[]) => {
        for (const x of bs) {
          if (x.kind === "p") out.paras[x.p].story = s;
          else if (x.kind === "table") x.rows.forEach((r) => r.forEach(visit));
        }
      };
      visit(st.blocks);
    }
    const segments = out.segs;
    // segments are produced in text order except text boxes (appended later in builder order) — keep sorted
    let sorted = true;
    for (let i = 1; i < segments.length; i++)
      if (segments[i].start < segments[i - 1].start) {
        sorted = false;
        break;
      }
    if (!sorted) segments.sort((a, b) => a.start - b.start);
    let runs = 0;
    let xmlChars = 0;
    for (const p of out.paras) runs += p.runs.length;
    for (const p of this.parts) xmlChars += p.xml.length;
    void entryNames;
    return {
      text: out.toString(),
      segments,
      paragraphs: out.paras,
      stories: this.stories,
      values: this.values,
      parts: this.parts.map((p) => ({ name: p.name, kind: p.kind, encoding: p.encoding })),
      metadata: this.metadata,
      stats: {
        parts: this.parts.length,
        xmlChars,
        segments: segments.length,
        paragraphs: out.paras.length,
        runs,
        tables: this.stats.tables,
        textboxes: this.stats.textboxes,
        revisions: { inserted: this.stats.ins, deleted: this.stats.del },
        comments: this.stats.comments,
        footnotes: this.stats.footnotes,
        fields: this.stats.fields,
        hasImages: images,
        pageBreaks: this.stats.pageBreaks,
        renderedPageBreaks: this.stats.renderedPageBreaks,
        estimatedPages:
          this.metadata.pages ??
          (Math.max(this.stats.pageBreaks, this.stats.renderedPageBreaks) > 0
            ? Math.max(this.stats.pageBreaks, this.stats.renderedPageBreaks) + 1
            : Math.max(
                1,
                Math.ceil(
                  ((this.stories.find((s) => s.kind === "body")?.end ?? 0) -
                    (this.stories.find((s) => s.kind === "body")?.start ?? 0)) /
                    2600,
                ),
              )),
        xmlBytes: 0,
        timings: { unzipMs: 0, parseMs: 0, totalMs: 0 },
      },
      warnings: this.warnings,
    };
  }

  private appendSynthetic(kind: StoryKind, b: TextBuilder): void {
    if (this.out.len > 0) this.out.push("\n\n");
    const off = this.out.len;
    const poff = this.out.paras.length;
    const blocks = b.blocks;
    b.blocks = [];
    this.out.append(b);
    this.stories.push({
      kind,
      part: "",
      start: off,
      end: this.out.len,
      blocks: blocks.map((x) => (x.kind === "p" ? { kind: "p", p: x.p + poff } : x)),
    });
  }
}

/** Index of the first segment whose end is > offset (segments sorted by start, non-overlapping). */
export function segmentAt(segments: Segment[], offset: number): number {
  let lo = 0;
  let hi = segments.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (segments[mid].end <= offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Paragraph containing text offset `pos` (paragraphs sorted by start). */
export function paragraphAt(paragraphs: DocxParagraph[], pos: number): number {
  let lo = 0;
  let hi = paragraphs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (paragraphs[mid].start <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
