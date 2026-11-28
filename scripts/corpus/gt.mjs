export class TextAcc {
  constructor() {
    this.text = "";
    this.mentions = [];
    this.decoys = [];
    this.page = 1;
    this.imagePages = new Set();
    this.pageStarts = [0];
  }
  newPage() {
    this.text += "\f";
    this.page++;
    this.pageStarts.push(this.text.length);
  }
  nl() {
    if (this.text.length && !this.text.endsWith("\n") && !this.text.endsWith("\f")) this.text += "\n";
  }
  raw(s) {
    this.text += s;
  }
  runs(runs, part) {
    for (const r of runs) {
      const start = this.text.length;
      this.text += r.t;
      if (r.m)
        this.mention(
          r.m,
          start,
          r.tr === "ins" ? "tracked-insert" : r.tr === "del" ? "tracked-delete" : (r.part ?? part),
          this.format === "pdf" && !!r.hyDone,
        );
      else if (r.d) this.decoys.push({ text: r.t, kind: r.d, page: this.page, start, end: start + r.t.length });
    }
  }
  mention(m, start, part, hyphenated) {
    const end = start + m.text.length;
    m.ent.used++;
    m.ent.forms.add(m.text);
    const rec = {
      entityId: m.ent.entityId,
      label: m.label,
      text: m.text,
      page: this.page,
      part: this.imagePages.has(this.page) ? "image-only" : part,
      start,
      end,
      core: m.core,
    };
    if (m.valid !== undefined) rec.valid = m.valid;
    if (hyphenated) rec.hyphenatedInPdf = true;
    this.mentions.push(rec);
  }
  /** add a metadata line "<field>: <value>" where value is a mention */
  meta(field, m) {
    this.nl();
    this.raw(field + ": ");
    this.mention(m, this.text.length, "metadata");
    this.text += m.text;
  }
}

function blockText(acc, b, part) {
  if (b.type === "p") {
    acc.nl();
    acc.runs(b.runs, b.part ?? part);
    return;
  }
  if (b.type === "spacer" || b.type === "pagebreak") return;
  if (b.type === "cols" || b.type === "textbox") {
    for (const x of b.blocks) {
      acc.nl();
      acc.runs(x.runs, b.type === "textbox" ? "textbox" : (x.part ?? part));
    }
    return;
  }
  if (b.type === "table") {
    for (const row of b.rows) {
      acc.nl();
      row.forEach((cell, ci) => {
        if (ci) acc.raw("\t");
        acc.runs(cell, b.part ?? "table");
      });
    }
    return;
  }
  throw new Error("blockText: " + b.type);
}

/**
 * @param doc   document spec
 * @param pages materialized pages: [[block...]]
 * @param format "pdf" | "docx"
 */
export function buildGT(doc, pages, format) {
  const acc = new TextAcc();
  const imagePages = new Set(
    format === "pdf" ? (doc.pdf?.imageOnly ? pages.map((_, i) => i + 1) : (doc.pdf?.imagePages ?? [])) : [],
  );
  acc.imagePages = imagePages;
  acc.format = format;
  const total = pages.length;
  pages.forEach((blocks, pi) => {
    if (pi) acc.newPage();
    if (format === "pdf" && doc.header) {
      const h = doc.header(pi + 1, total);
      if (h)
        for (const line of h) {
          acc.nl();
          acc.runs(line, "header");
        }
    }
    for (const b of blocks) blockText(acc, b, "body");
    if (format === "pdf" && doc.footer) {
      const f = doc.footer(pi + 1, total);
      if (f)
        for (const line of f) {
          acc.nl();
          acc.runs(line, "footer");
        }
    }
  });
  if (format === "docx") {
    const h = doc.header?.(null, total);
    if (h)
      for (const line of h) {
        acc.nl();
        acc.runs(line, "header");
      }
    const f = doc.footer?.(null, total);
    if (f)
      for (const line of f) {
        acc.nl();
        acc.runs(line, "footer");
      }
    for (const [, fn] of Object.entries(doc.footnotes ?? {})) {
      acc.nl();
      acc.runs(fn, "footnote");
    }
    for (const c of doc.comments ?? []) {
      acc.nl();
      acc.runs(c.runs, "comment");
    }
    const authors = new Map();
    for (const c of doc.comments ?? [])
      authors.set("comment author:" + c.author.canonical, ["comment author", c.author]);
    for (const page of pages)
      for (const b of page)
        for (const r of allRuns(b))
          if (r.tr && r.author) authors.set("revision author:" + r.author.canonical, ["revision author", r.author]);
    for (const [, [field, person]] of authors) acc.meta(field, person.full(0));
    if (doc.docxMeta?.creator) acc.meta("creator", doc.docxMeta.creator);
    if (doc.docxMeta?.lastModifiedBy) acc.meta("lastModifiedBy", doc.docxMeta.lastModifiedBy);
  }
  if (format === "pdf" && doc.pdf?.author) acc.meta("Author", doc.pdf.author);
  // self-check: offsets
  for (const m of acc.mentions) {
    if (acc.text.slice(m.start, m.end) !== m.text) throw new Error(`GT offset mismatch in ${doc.id}: ${m.text}`);
    const pg = 1 + (acc.text.slice(0, m.start).match(/\f/g)?.length ?? 0);
    if (pg !== m.page) throw new Error(`GT page mismatch in ${doc.id}: ${m.text} ${pg} vs ${m.page}`);
  }
  return { plainText: acc.text, mentions: acc.mentions, decoys: acc.decoys, pages: total };
}

export function* allRuns(b) {
  if (b.type === "p") yield* b.runs;
  else if (b.type === "table") for (const row of b.rows) for (const c of row) yield* c;
  else if (b.type === "cols" || b.type === "textbox") for (const x of b.blocks) yield* x.runs;
}
