// Ground-truth helpers for the DOCX pipeline (used by tests/unit/docx.test.ts and bench/docx/run.mjs).
// Pure TS, no DOM.

export interface GtMention {
  entityId: string;
  label: string;
  text: string;
  part: string;
  start: number;
  end: number;
  core: boolean;
}

export interface GtDoc {
  id: string;
  plainText: string;
  mentions: GtMention[];
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Regex for a mention text: flexible whitespace, not inside a longer word/number. */
export function mentionRegex(text: string, flags = "gu"): RegExp {
  const body = text.trim().split(/\s+/).map(esc).join("\\s+");
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, flags);
}

/**
 * Greedy longest-first, non-overlapping occurrences of every distinct mention text in `text`
 * (what a consistent pseudonymization layer does with known surface forms: replace them everywhere).
 */
export function findOccurrences(text: string, forms: Iterable<string>): { start: number; end: number; form: string }[] {
  const distinct = [...new Set([...forms].filter((f) => f.trim().length > 0))].sort((a, b) => b.length - a.length);
  const taken = new Uint8Array(text.length);
  const out: { start: number; end: number; form: string }[] = [];
  for (const form of distinct) {
    const re = mentionRegex(form);
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const s = m.index;
      const e = s + m[0].length;
      let free = true;
      for (let i = s; i < e; i++)
        if (taken[i]) {
          free = false;
          break;
        }
      if (!free) continue;
      taken.fill(1, s, e);
      out.push({ start: s, end: e, form });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Deterministic replacement token, e.g. "[PERSON_NAME_P001]". */
export const tokenFor = (m: Pick<GtMention, "label" | "entityId">) => `[${m.label}_${m.entityId}]`;

/** Replacements for every occurrence of every GT mention form (core and optional) in the extracted text. */
export function gtReplacements(text: string, mentions: GtMention[]): { start: number; end: number; text: string }[] {
  const byForm = new Map<string, GtMention>();
  for (const m of mentions) if (!byForm.has(m.text)) byForm.set(m.text, m);
  return findOccurrences(text, byForm.keys()).map((o) => ({
    start: o.start,
    end: o.end,
    text: tokenFor(byForm.get(o.form)!),
  }));
}

/** Count non-overlapping (longest-first) occurrences of each form in `text`. */
export function countForms(text: string, forms: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const o of findOccurrences(text, forms)) counts.set(o.form, (counts.get(o.form) ?? 0) + 1);
  return counts;
}

export interface CoverageRow {
  part: string;
  mentions: number;
  /** form occurs at least once in the extracted text */
  present: number;
  /** extracted text has at least as many occurrences of the form as GT has mentions of it */
  allOccurrences: number;
}

/** Coverage of GT mentions by an extracted text, per GT part type. */
export function coverageByPart(extracted: string, gt: GtDoc): { rows: CoverageRow[]; duplicated: string[] } {
  const forms = gt.mentions.map((m) => m.text);
  const found = countForms(extracted, forms);
  const gtCount = new Map<string, number>();
  for (const m of gt.mentions) gtCount.set(m.text, (gtCount.get(m.text) ?? 0) + 1);
  const rows = new Map<string, CoverageRow>();
  for (const m of gt.mentions) {
    let r = rows.get(m.part);
    if (!r) rows.set(m.part, (r = { part: m.part, mentions: 0, present: 0, allOccurrences: 0 }));
    r.mentions++;
    const f = found.get(m.text) ?? 0;
    if (f > 0) r.present++;
    if (f >= (gtCount.get(m.text) ?? 0)) r.allOccurrences++;
  }
  const duplicated = [...gtCount].filter(([t, n]) => (found.get(t) ?? 0) > n).map(([t]) => t);
  return { rows: [...rows.values()], duplicated };
}

/** Applies replacements to a string (sorted, non-overlapping). */
export function applyToString(text: string, reps: { start: number; end: number; text: string }[]): string {
  let out = "";
  let pos = 0;
  for (const r of [...reps].sort((a, b) => a.start - b.start)) {
    out += text.slice(pos, r.start) + r.text;
    pos = r.end;
  }
  return out + text.slice(pos);
}

/** Text of all XML parts with tags removed (catches PII split across runs) and the raw decoded XML. */
export function residueTexts(parts: { name: string; xml: string }[]): { stripped: string; raw: string } {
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
  let stripped = "";
  let raw = "";
  // percent-encoded text (hyperlink targets) is decoded too, sequence by sequence
  const uri = (s: string) =>
    s.replace(/(%[0-9A-Fa-f]{2})+/g, (m) => {
      try {
        return decodeURIComponent(m);
      } catch {
        return m;
      }
    });
  for (const p of parts) {
    stripped += decode(p.xml.replace(/<[^>]*>/g, "")) + "\n";
    raw += uri(decode(p.xml)) + "\n";
  }
  return { stripped, raw };
}
