// Rendering of text-view rows: paragraphs with run formatting and mention marks, tables, page breaks, PDF page text.
// Every text piece is a <span data-o> (document offset) so DOM selections map back to offsets exactly.
import { memo, type ReactNode } from "react";
import type { ViewerMode } from "@/app/state/ui";
import { cn } from "@/app/ui";
import {
  type DocxBlock,
  type DocxParagraph,
  type DocxViewerModel,
  F_BOLD,
  F_CAPS,
  F_DEL,
  F_HIDDEN,
  F_INS,
  F_ITALIC,
  F_LINK,
  F_SMALLCAPS,
  F_STRIKE,
  F_SUB,
  F_SUPER,
  F_UNDERLINE,
} from "@/core/docx";
import { LABEL_GROUP } from "@/core/types";
import type { DocReplacement, MentionRecord } from "@/services";
import { buildInline, type RunFmt, splitByRanges } from "../model/inline";
import { bucketByRanges } from "../model/mentions";

export interface RenderCtx {
  text: string;
  mode: ViewerMode;
  replacements?: ReadonlyMap<string, DocReplacement>;
  selectedId?: string;
  /** Sorted document ranges of PDF text under an area box (added for area redaction). */
  covered?: ReadonlyArray<readonly [number, number]>;
}

const fmtCache = new Map<number, string>();
/** Tailwind classes for a run-format bit set (cached per combination). */
export function fmtClass(f: number): string {
  if (!f) return "";
  let c = fmtCache.get(f);
  if (c !== undefined) return c;
  const out: string[] = [];
  if (f & F_BOLD) out.push("font-semibold");
  if (f & F_ITALIC) out.push("italic");
  const underline = !!(f & (F_UNDERLINE | F_LINK | F_INS)),
    strike = !!(f & (F_STRIKE | F_DEL));
  if (underline && strike) out.push("[text-decoration-line:underline_line-through]");
  else if (underline) out.push("underline");
  else if (strike) out.push("line-through");
  if (f & F_SUPER) out.push("align-super text-[0.72em]");
  if (f & F_SUB) out.push("align-sub text-[0.72em]");
  if (f & F_INS) out.push("text-ok decoration-ok/70 decoration-2 bg-ok/8");
  if (f & F_DEL) out.push("text-danger/80 decoration-danger/70 bg-danger/6");
  if (f & F_LINK && !(f & (F_INS | F_DEL))) out.push("text-accent decoration-accent/50");
  if (f & F_CAPS) out.push("uppercase");
  if (f & F_SMALLCAPS) out.push("[font-variant:small-caps]");
  if (f & F_HIDDEN) out.push("opacity-50 decoration-dotted");
  c = out.join(" ");
  fmtCache.set(f, c);
  return c;
}

const revisionTitle = (f: number) => (f & F_INS ? "Tracked insertion" : f & F_DEL ? "Tracked deletion" : undefined);

/** Inline content of [start, end): text pieces and mention marks (replacement text in preview mode). */
export function Inline({
  start,
  end,
  runs,
  mentions,
  ctx,
  mutedPrefix = 0,
}: {
  start: number;
  end: number;
  runs?: readonly RunFmt[];
  mentions?: readonly MentionRecord[];
  ctx: RenderCtx;
  mutedPrefix?: number;
}) {
  const nodes = buildInline(start, end, runs, mentions ?? []);
  const preview = ctx.mode === "preview";
  const piece = (s: number, e: number, f: number, key: string | number) => {
    if (mutedPrefix && s < start + mutedPrefix) {
      const cut = Math.min(e, start + mutedPrefix);
      return (
        <span key={key}>
          <span data-o={s} className="text-muted">
            {ctx.text.slice(s, cut)}
          </span>
          {cut < e && (
            <span data-o={cut} className={fmtClass(f) || undefined}>
              {ctx.text.slice(cut, e)}
            </span>
          )}
        </span>
      );
    }
    return (
      <span key={key} data-o={s} className={fmtClass(f) || undefined} title={revisionTitle(f)}>
        {ctx.text.slice(s, e)}
      </span>
    );
  };
  const out: ReactNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.kind === "text") {
      out.push(piece(n.start, n.end, n.f, i));
      continue;
    }
    const m = n.mention;
    const common = {
      "data-mid": m.id,
      "data-g": LABEL_GROUP[m.label],
      "data-s": m.status,
      "data-sel": m.id === ctx.selectedId ? "" : undefined,
    };
    const r = preview ? ctx.replacements?.get(m.id) : undefined;
    const applied = m.status === "auto" || m.status === "accepted";
    if (preview && applied && r && r.mode !== "keep") {
      if (!n.head) continue; // replacement printed once, at the mention's first piece
      out.push(
        <mark key={i} className="pii-mark pii-repl" {...common}>
          {r.replacement}
        </mark>,
      );
      continue;
    }
    if (preview && applied && !r && !ctx.replacements) {
      if (!n.head) continue;
      out.push(
        <mark key={i} className="pii-mark pii-repl" {...common}>
          [{m.label}]
        </mark>,
      );
      continue;
    }
    out.push(
      <mark key={i} className={cn("pii-mark", preview && r?.mode === "keep" && "pii-keep")} {...common}>
        {n.parts.map((p, j) => piece(p.start, p.end, p.f, j))}
      </mark>,
    );
  }
  return <>{out}</>;
}

const HEADING = [
  "text-[1.6em] font-semibold leading-tight tracking-tight",
  "text-[1.35em] font-semibold leading-snug",
  "text-[1.18em] font-semibold",
  "text-[1.06em] font-semibold",
];
const ALIGN = { center: "text-center", right: "text-right", both: "text-justify" } as const;

export const Paragraph = memo(function Paragraph({
  p,
  mentions,
  ctx,
  noteStart,
  compact,
}: {
  p: DocxParagraph;
  mentions?: readonly MentionRecord[];
  ctx: RenderCtx;
  noteStart?: string;
  compact?: boolean;
}) {
  const heading = p.heading !== undefined ? HEADING[Math.min(p.heading, HEADING.length - 1)] : undefined;
  const indent = p.list ? { paddingLeft: `${1.4 * (p.list.ilvl + 1)}em` } : undefined;
  return (
    <p
      className={cn(
        "relative whitespace-pre-wrap break-words",
        compact ? "my-0" : heading ? "mb-[0.5em] mt-[0.8em]" : "mb-[0.55em]",
        heading,
        p.align && ALIGN[p.align],
        p.textbox && "rounded border-l-2 border-border-strong bg-subtle/50 px-2 py-1",
      )}
      style={indent}
    >
      {noteStart && (
        <span className="mr-1.5 select-none rounded bg-subtle px-1 font-sans text-[0.75em] font-medium text-muted">
          #{noteStart}
        </span>
      )}
      {p.list && (
        <span aria-hidden className="absolute select-none text-muted" style={{ marginLeft: "-1.1em" }}>
          •
        </span>
      )}
      <Inline start={p.start} end={p.end} runs={p.runs} mentions={mentions} ctx={ctx} mutedPrefix={p.label ?? 0} />
      {p.end === p.start && <span data-o={p.start}>{"​"}</span>}
    </p>
  );
});

function BlockView({
  block,
  vm,
  mentions,
  ctx,
}: {
  block: DocxBlock;
  vm: DocxViewerModel;
  mentions?: readonly MentionRecord[];
  ctx: RenderCtx;
}) {
  if (block.kind === "p") {
    const p = vm.paragraphs[block.p];
    return p ? <Paragraph p={p} mentions={mentions} ctx={ctx} compact /> : null;
  }
  if (block.kind === "break") return <PageBreak />;
  return <Table block={block} vm={vm} mentions={mentions} ctx={ctx} />;
}

function cellParagraphs(blocks: readonly DocxBlock[], vm: DocxViewerModel, out: DocxParagraph[] = []): DocxParagraph[] {
  for (const b of blocks) {
    if (b.kind === "p" && vm.paragraphs[b.p]) out.push(vm.paragraphs[b.p]);
    else if (b.kind === "table") for (const r of b.rows) for (const c of r) cellParagraphs(c, vm, out);
  }
  return out;
}

function Table({
  block,
  vm,
  mentions,
  ctx,
}: {
  block: Extract<DocxBlock, { kind: "table" }>;
  vm: DocxViewerModel;
  mentions?: readonly MentionRecord[];
  ctx: RenderCtx;
}) {
  return (
    <div className="my-2 overflow-x-auto">
      <table className="w-full border-collapse text-[0.94em]">
        <tbody>
          {block.rows.map((row, ri) => (
            <tr key={ri}>
              {row.map((cell, ci) => {
                const ps = cellParagraphs(cell, vm);
                const cm =
                  mentions?.length && ps.length
                    ? bucketByRanges(mentions, [{ start: ps[0].start, end: ps[ps.length - 1].end }]).get(0)
                    : undefined;
                return (
                  <td key={ci} className="border border-border px-2 py-1 align-top">
                    {cell.map((b, bi) => (
                      <BlockView key={bi} block={b} vm={vm} mentions={cm} ctx={ctx} />
                    ))}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PageBreak() {
  return (
    <div
      className="my-3 flex select-none items-center gap-2 font-sans text-[11px] uppercase tracking-wide text-muted"
      aria-label="Page break"
    >
      <span className="h-px flex-1 border-t border-dashed border-border-strong" /> Page break{" "}
      <span className="h-px flex-1 border-t border-dashed border-border-strong" />
    </div>
  );
}

/** A top-level DOCX block row. */
export const DocxBlockRow = memo(function DocxBlockRow({
  block,
  vm,
  mentions,
  ctx,
  noteStart,
}: {
  block: DocxBlock;
  vm: DocxViewerModel;
  mentions?: readonly MentionRecord[];
  ctx: RenderCtx;
  noteStart?: string;
}) {
  if (block.kind === "p") {
    const p = vm.paragraphs[block.p];
    return p ? <Paragraph p={p} mentions={mentions} ctx={ctx} noteStart={noteStart} /> : null;
  }
  return <BlockView block={block} vm={vm} mentions={mentions} ctx={ctx} />;
});

/**
 * A plain text range (PDF page text / plain text paragraph). Text under an area box is hatched, and black in Preview
 * (never shown as kept: the export removes it).
 */
export const TextBlockRow = memo(function TextBlockRow({
  start,
  end,
  mentions,
  ctx,
}: {
  start: number;
  end: number;
  mentions?: readonly MentionRecord[];
  ctx: RenderCtx;
}) {
  const preview = ctx.mode === "preview";
  const parts = ctx.covered?.length ? splitByRanges(start, end, ctx.covered) : null;
  return (
    <p className="mb-[0.6em] whitespace-pre-wrap break-words">
      {parts ? (
        parts.map((pt) =>
          !pt.covered ? (
            <Inline key={pt.start} start={pt.start} end={pt.end} mentions={mentions} ctx={ctx} />
          ) : preview ? (
            <span key={pt.start} className="pii-area-text" data-preview="" data-o={pt.start}>
              {ctx.text.slice(pt.start, pt.end)}
            </span>
          ) : (
            <span key={pt.start} className="pii-area-text" title="Under a box: removed on export">
              <Inline start={pt.start} end={pt.end} mentions={mentions} ctx={ctx} />
            </span>
          ),
        )
      ) : (
        <Inline start={start} end={end} mentions={mentions} ctx={ctx} />
      )}
      {end === start && <span data-o={start}>{"​"}</span>}
    </p>
  );
});
