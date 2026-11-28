// Document model: entities, mention refs, runs, blocks, tagged templates.
//
// A document is a list of blocks; each block holds runs; a run is a piece of text optionally bound to a
// mention (entity + label) or a decoy (non-PII legal reference). Renderers (text / html / pdfkit / docx)
// all consume the same structure, so the ground truth offsets are derived from exactly what is rendered.

export class EntityRegistry {
  constructor() {
    this.list = [];
    this.byKey = new Map();
    this.counters = {};
  }
  /** Create (or return existing for `key`) entity. prefix: P/O/A/L/I/B/E/T/U/R/D/F/H/C/X */
  get(prefix, key, label, canonical, meta = {}) {
    const k = `${prefix}:${key}`;
    if (this.byKey.has(k)) return this.byKey.get(k);
    this.counters[prefix] = (this.counters[prefix] ?? 0) + 1;
    const ent = {
      entityId: prefix + String(this.counters[prefix]).padStart(3, "0"),
      label,
      canonical,
      forms: new Set(),
      meta,
      used: 0,
    };
    this.byKey.set(k, ent);
    this.list.push(ent);
    return ent;
  }
  toJSON() {
    return this.list
      .filter((e) => e.used > 0)
      .map((e) => ({
        entityId: e.entityId,
        label: e.label,
        canonical: e.canonical,
        forms: [...e.forms].sort(),
        meta: e.meta,
      }));
  }
}

/** A mention reference: rendering it produces a run with this text bound to the entity. */
export class M {
  constructor(ent, text, opts = {}) {
    if (!text) throw new Error(`empty mention text for ${ent.entityId}`);
    this.ent = ent;
    this.text = text;
    this.label = opts.label ?? ent.label;
    this.core = opts.core ?? !["DATE_TIME", "FINANCIAL_AMOUNT"].includes(this.label);
    if (opts.valid !== undefined) this.valid = opts.valid;
    else if (ent.meta.valid !== undefined) this.valid = ent.meta.valid;
    this.fmt = opts.fmt; // run formatting overrides {b,i,u}
  }
}
export class Decoy {
  constructor(text, kind) {
    this.text = text;
    this.kind = kind;
  }
}
export const decoy = (text, kind = "statute") => new Decoy(text, kind);

/** Flatten anything into runs. */
export function toRuns(v, out = []) {
  if (v == null || v === false) return out;
  if (Array.isArray(v)) {
    for (const x of v) toRuns(x, out);
    return out;
  }
  if (v instanceof M) {
    out.push({ t: v.text, m: v, ...(v.fmt ?? {}) });
    return out;
  }
  if (v instanceof Decoy) {
    out.push({ t: v.text, d: v.kind });
    return out;
  }
  if (typeof v === "string" || typeof v === "number") {
    if (String(v)) out.push({ t: String(v) });
    return out;
  }
  if (typeof v === "object" && "t" in v) {
    out.push(v);
    return out;
  }
  throw new Error("cannot convert to runs: " + JSON.stringify(v));
}

/** Tagged template → runs. */
export function t(strings, ...vals) {
  const out = [];
  strings.forEach((s, i) => {
    // Polish/English typography: a sentence ending with an abbreviation ("2023 r.", "k.c.", "S.A.") takes no second period.
    if (s && s[0] === "." && out.length && out.at(-1).t.endsWith(".")) s = s.slice(1);
    if (s) out.push({ t: s });
    if (i < vals.length) toRuns(vals[i], out);
  });
  return out;
}
const fmtRuns =
  (f) =>
  (...v) =>
    toRuns(v).map((r) => ({ ...r, ...f }));
export const B = fmtRuns({ b: true });
export const It = fmtRuns({ i: true });
export const U = fmtRuns({ u: true });
export const join = (items, sep = ", ") => items.flatMap((x, i) => (i ? [sep, x] : [x]));

// ---------- blocks ----------
export const P = (runs, opts = {}) => ({ type: "p", runs: toRuns(runs), ...opts });
export const H = (runs, level = 1, opts = {}) => ({
  type: "p",
  runs: toRuns(runs),
  style: level === 0 ? "title" : `h${level}`,
  keepNext: true,
  ...opts,
});
/** rows: array of arrays of cells (cell = anything toRuns accepts). opts: {header:true, widths:[fractions], small, align:[..]} */
export const TABLE = (rows, opts = {}) => ({
  type: "table",
  rows: rows.map((r) => r.map((c) => toRuns(c))),
  header: opts.header ?? true,
  ...opts,
});
export const PAGEBREAK = () => ({ type: "pagebreak" });
export const SPACER = (h = 1) => ({ type: "spacer", h });

export function runsText(runs) {
  return runs.map((r) => r.t).join("");
}
