// Structural self-check of an OOXML package (cheap; run before offering a rewritten DOCX for download).
//
//   const problems = await validateDocxPackage(bytes);   // [] when OK
//
// Checks: ZIP readable; [Content_Types].xml present; every part has a content type (Override or Default by
// extension); every Override points to an existing part; every internal relationship target exists; every XML part
// is well-formed (balanced tags, terminated constructs, known entities, no duplicate attributes); the main document
// relationship exists.
//
// Pure TS (no DOM).

import { decodeXmlBytes, localName, parseAttrs, TOK_EOF, TOK_OPEN, XmlScanner } from "./xml";
import { defaultInflater, type Inflater, ZipArchive } from "./zip";

export async function validateDocxPackage(bytes: Uint8Array, inflater: Inflater = defaultInflater): Promise<string[]> {
  const problems: string[] = [];
  let zip: ZipArchive;
  try {
    zip = new ZipArchive(bytes);
  } catch (e) {
    return [`zip: ${(e as Error).message}`];
  }
  const names = new Set(zip.entries.map((e) => e.name));
  if (!names.has("[Content_Types].xml")) return ["[Content_Types].xml missing"];
  const xmlParts = new Map<string, string>();
  for (const e of zip.entries) {
    if (!/\.(xml|rels)$/i.test(e.name)) continue;
    try {
      const { xml } = decodeXmlBytes(await zip.read(e.name, inflater));
      xmlParts.set(e.name, xml);
      const err = checkWellFormed(xml);
      if (err) problems.push(`${e.name}: ${err}`);
    } catch (err) {
      problems.push(`${e.name}: cannot read (${(err as Error).message})`);
    }
  }
  // content types
  const ct = xmlParts.get("[Content_Types].xml") ?? "";
  const overrides = new Set<string>();
  const defaults = new Set<string>();
  {
    const sc = new XmlScanner(ct);
    for (let t = sc.next(); t !== TOK_EOF; t = sc.next()) {
      if (t !== TOK_OPEN) continue;
      const ln = localName(sc.name);
      if (ln === "Override") overrides.add((sc.attr("PartName") ?? "").replace(/^\//, ""));
      else if (ln === "Default") defaults.add((sc.attr("Extension") ?? "").toLowerCase());
    }
  }
  for (const o of overrides)
    if (!names.has(o) && !names.has(decodeURIComponent(o)))
      problems.push(`content type override for missing part ${o}`);
  for (const n of names) {
    if (n === "[Content_Types].xml" || n.endsWith("/")) continue;
    const ext = n.slice(n.lastIndexOf(".") + 1).toLowerCase();
    if (!overrides.has(n) && !defaults.has(ext)) problems.push(`no content type for ${n}`);
  }
  // relationships
  let hasMain = false;
  for (const [name, xml] of xmlParts) {
    if (!name.endsWith(".rels")) continue;
    const m = /^(.*?)_rels\/([^/]*)\.rels$/.exec(name);
    const base = m ? m[1] : "";
    const sc = new XmlScanner(xml);
    for (let t = sc.next(); t !== TOK_EOF; t = sc.next()) {
      if (t !== TOK_OPEN || localName(sc.name) !== "Relationship") continue;
      const type = sc.attr("Type") ?? "";
      if (name === "_rels/.rels" && /\/officeDocument$/.test(type)) hasMain = true;
      if (sc.attr("TargetMode") === "External") continue;
      const target = sc.attr("Target") ?? "";
      const resolved = normalize(target.startsWith("/") ? target.slice(1) : base + target);
      if (!names.has(resolved) && !names.has(decodeURIComponent(resolved)))
        problems.push(`${name}: relationship ${sc.attr("Id")} -> missing part ${resolved}`);
    }
  }
  if (!hasMain) problems.push("_rels/.rels: no officeDocument relationship");
  return problems;
}

function normalize(p: string): string {
  const out: string[] = [];
  for (const s of p.split("/")) {
    if (s === "" || s === ".") continue;
    if (s === "..") out.pop();
    else out.push(s);
  }
  return out.join("/");
}

const ENTITY = /&(?!(?:amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);)/;

/** Returns an error message or null. Balanced tags, valid entity references, unique attributes, single root. */
export function checkWellFormed(xml: string): string | null {
  const sc = new XmlScanner(xml);
  const stack: string[] = [];
  let roots = 0;
  let last = 0;
  try {
    for (let t = sc.next(); t !== TOK_EOF; t = sc.next()) {
      const between = xml.slice(last, sc.start);
      if (ENTITY.test(between)) return `bad entity reference near ${last}`;
      if (stack.length === 0 && between.trim() && !/^\s*(<\?[\s\S]*\?>)?\s*$/.test(between))
        return `text outside root near ${last}`;
      last = sc.end;
      if (t === TOK_OPEN) {
        if (stack.length === 0) roots++;
        const attrs = parseAttrs(xml, sc.attrStart, sc.attrEnd);
        if (attrs.length > 1) {
          const seen = new Set<string>();
          for (const a of attrs) {
            if (seen.has(a.name)) return `duplicate attribute ${a.name} on <${sc.name}> at ${sc.start}`;
            seen.add(a.name);
          }
        }
        for (const a of attrs)
          if (ENTITY.test(xml.slice(a.valueStart, a.valueEnd)) || xml.slice(a.valueStart, a.valueEnd).includes("<"))
            return `bad attribute value ${a.name} at ${a.valueStart}`;
        if (!sc.selfClosing) stack.push(sc.name);
      } else {
        const open = stack.pop();
        if (open !== sc.name) return `mismatched </${sc.name}> (open <${open ?? "none"}>) at ${sc.start}`;
      }
    }
  } catch (e) {
    return (e as Error).message;
  }
  if (stack.length) return `unclosed <${stack[stack.length - 1]}>`;
  if (roots !== 1) return `${roots} root elements`;
  return null;
}
