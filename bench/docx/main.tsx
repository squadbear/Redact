// DOCX bench page: worker pipeline calls, main-thread DOMParser comparison and the React viewer render benchmark.

import { useVirtualizer } from "@tanstack/react-virtual";
import { unzipSync } from "fflate";
import { memo, useRef } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import {
  type DocxBlock,
  type DocxParagraph,
  type DocxStory,
  F_BOLD,
  F_DEL,
  F_HIDDEN,
  F_INS,
  F_ITALIC,
  F_STRIKE,
  F_SUB,
  F_SUPER,
  F_UNDERLINE,
  openDocx,
} from "../../src/core/docx/extract";
import { findOccurrences } from "../../tests/unit/docx-gt";

// ---------------------------------------------------------------------------------------------------------------
// worker RPC
// ---------------------------------------------------------------------------------------------------------------
let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (e) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id);
    if (e.data.ok) p.resolve({ ...e.data.result, receivedAt: performance.timeOrigin + performance.now() });
    else p.reject(new Error(e.data.error));
  };
  return worker;
}
function call(op: string, args: Record<string, unknown> = {}, transfer: Transferable[] = []): Promise<any> {
  const w = ensureWorker();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, op, args }, transfer);
  });
}
async function fetchBytes(name: string): Promise<ArrayBuffer> {
  const r = await fetch(`/data/${name}`);
  if (!r.ok) throw new Error(`fetch ${name}: ${r.status}`);
  return r.arrayBuffer();
}
const gc = () => (globalThis as any).gc?.();
const heap = () => (performance as any).memory?.usedJSHeapSize ?? null;
const frames = (n = 2) =>
  new Promise<void>((r) => {
    const step = (k: number) => requestAnimationFrame(() => (k <= 1 ? r() : step(k - 1)));
    step(n);
  });

// ---------------------------------------------------------------------------------------------------------------
// viewer (option a: our own HTML from the parsed model)
// ---------------------------------------------------------------------------------------------------------------
interface Mark {
  start: number;
  end: number;
  label: string;
}
interface Model {
  text: string;
  paragraphs: DocxParagraph[];
  stories: DocxStory[];
}

const STORY_LABEL: Record<string, string> = {
  header: "Nagłówek",
  footer: "Stopka",
  footnotes: "Przypisy",
  endnotes: "Przypisy końcowe",
  comments: "Komentarze",
  fields: "Pola",
  links: "Łącza",
  alt: "Tekst alternatywny",
  metadata: "Właściwości",
};

function runClass(f: number): string {
  let c = "";
  if (f & F_BOLD) c += " b";
  if (f & F_ITALIC) c += " i";
  if (f & F_UNDERLINE) c += " u";
  if (f & F_STRIKE) c += " s";
  if (f & F_DEL) c += " del";
  if (f & F_INS) c += " ins";
  if (f & F_SUPER) c += " sup";
  if (f & F_SUB) c += " sub";
  if (f & F_HIDDEN) c += " hid";
  return c;
}

/** First mark with end > pos (marks sorted, non-overlapping). */
function firstMark(marks: Mark[], pos: number): number {
  let lo = 0,
    hi = marks.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (marks[m].end <= pos) lo = m + 1;
    else hi = m;
  }
  return lo;
}

const Para = memo(function Para({ p, text, marks }: { p: DocxParagraph; text: string; marks: Mark[] }) {
  const out: React.ReactNode[] = [];
  let mi = firstMark(marks, p.start);
  for (let ri = 0; ri < p.runs.length; ri++) {
    const r = p.runs[ri];
    const cls = runClass(r.f);
    let pos = r.start;
    const parts: React.ReactNode[] = [];
    while (pos < r.end) {
      while (mi < marks.length && marks[mi].end <= pos) mi++;
      const m = marks[mi];
      if (m && m.start <= pos) {
        const e = Math.min(m.end, r.end);
        parts.push(
          <mark key={pos} className={`pii l-${m.label}`} data-s={m.start}>
            {text.slice(pos, e)}
          </mark>,
        );
        pos = e;
      } else {
        const e = Math.min(m ? m.start : r.end, r.end);
        parts.push(text.slice(pos, e));
        pos = e;
      }
    }
    out.push(
      cls ? (
        <span key={ri} className={cls}>
          {parts}
        </span>
      ) : (
        <span key={ri}>{parts}</span>
      ),
    );
  }
  const H = p.heading !== undefined && p.heading <= 3 ? (`h${Math.max(1, p.heading + 1)}` as "h1") : "p";
  return (
    <H
      className={`para${p.align ? ` a-${p.align}` : ""}${p.list ? " li" : ""}${p.textbox ? " tbx" : ""}`}
      data-s={p.start}
    >
      {out.length ? out : " "}
    </H>
  );
});

function Block({ b, model, marks }: { b: DocxBlock; model: Model; marks: Mark[] }) {
  if (b.kind === "p") return <Para p={model.paragraphs[b.p]} text={model.text} marks={marks} />;
  if (b.kind === "break") return <hr className="pb" />;
  return (
    <table className="tbl">
      <tbody>
        {b.rows.map((row, i) => (
          <tr key={i}>
            {row.map((cell, j) => (
              <td key={j}>
                {cell.map((x, k) => (
                  <Block key={k} b={x} model={model} marks={marks} />
                ))}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

interface Item {
  story: number;
  block: DocxBlock;
  first: boolean;
}
function flatten(model: Model): Item[] {
  const items: Item[] = [];
  model.stories.forEach((s, si) => s.blocks.forEach((b, bi) => items.push({ story: si, block: b, first: bi === 0 })));
  return items;
}

function ItemView({ it, model, marks }: { it: Item; model: Model; marks: Mark[] }) {
  const st = model.stories[it.story];
  return (
    <>
      {it.first && st.kind !== "body" && <div className="story-h">{STORY_LABEL[st.kind] ?? st.kind}</div>}
      <Block b={it.block} model={model} marks={marks} />
    </>
  );
}

function FullView({ model, marks, items }: { model: Model; marks: Mark[]; items: Item[] }) {
  return (
    <div className="scroller">
      <div className="page">
        {items.map((it, i) => (
          <ItemView key={i} it={it} model={model} marks={marks} />
        ))}
      </div>
    </div>
  );
}

function VirtualView({ model, marks, items }: { model: Model; marks: Mark[]; items: Item[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    count: items.length,
    getScrollElement: () => ref.current,
    estimateSize: () => 30,
    overscan: 12,
  });
  return (
    <div className="scroller" ref={ref}>
      <div className="page" style={{ height: v.getTotalSize(), position: "relative" }}>
        {v.getVirtualItems().map((vi) => (
          <div
            key={vi.key}
            data-index={vi.index}
            ref={v.measureElement}
            style={{ position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${vi.start}px)` }}
          >
            <ItemView it={items[vi.index]} model={model} marks={marks} />
          </div>
        ))}
      </div>
    </div>
  );
}

function DocView({ model, marks, virtual, items }: { model: Model; marks: Mark[]; virtual: boolean; items: Item[] }) {
  return virtual ? (
    <VirtualView model={model} marks={marks} items={items} />
  ) : (
    <FullView model={model} marks={marks} items={items} />
  );
}

let root: Root | null = null;
let lastModel: Model | null = null;

// ---------------------------------------------------------------------------------------------------------------
// bench API
// ---------------------------------------------------------------------------------------------------------------
(window as any).bench = {
  ready: true,
  crossOriginIsolated: self.crossOriginIsolated,

  async apis() {
    const main = {
      DOMParser: typeof DOMParser,
      XMLSerializer: typeof XMLSerializer,
      DecompressionStream: typeof DecompressionStream,
    };
    return { main, worker: await call("apis") };
  },

  async load(name: string) {
    const buf = await fetchBytes(name);
    return call("load", { name, buf }, [buf]);
  },
  drop: (name?: string) => call("drop", { name }),
  call: (op: string, args: Record<string, unknown>) => call(op, args),
  async gt(name: string) {
    return (await fetch(`/data/${name}`)).json();
  },

  /** Main thread: fflate unzip of document.xml + DOMParser, vs. our scanner-based extraction on the main thread. */
  async domParserMain(name: string) {
    const bytes = new Uint8Array(await fetchBytes(name));
    gc();
    const h0 = heap();
    const t0 = performance.now();
    const files = unzipSync(bytes, { filter: (f) => f.name === "word/document.xml" });
    const t1 = performance.now();
    const xml = new TextDecoder().decode(files["word/document.xml"]);
    const t2 = performance.now();
    const dom = new DOMParser().parseFromString(xml, "application/xml");
    const t3 = performance.now();
    const h1 = heap();
    const ts = dom.getElementsByTagNameNS("http://schemas.openxmlformats.org/wordprocessingml/2006/main", "t");
    let chars = 0;
    for (let i = 0; i < ts.length; i++) chars += ts[i].textContent?.length ?? 0;
    const t4 = performance.now();
    const err = dom.getElementsByTagName("parsererror").length;
    // our pipeline on the main thread, for comparison (same bytes)
    gc();
    const s0 = performance.now();
    const doc = await openDocx(bytes);
    const s1 = performance.now();
    return {
      unzipMs: t1 - t0,
      decodeMs: t2 - t1,
      domParseMs: t3 - t2,
      walkMs: t4 - t3,
      domTotalMs: t4 - t0,
      domHeapDelta: h0 && h1 ? h1 - h0 : null,
      chars,
      parserErrors: err,
      scannerTotalMs: s1 - s0,
      scannerChars: doc.extraction.text.length,
    };
  },

  /** Main-thread memory of the page (JS heap) and of page + workers (measureUserAgentSpecificMemory). */
  async mem() {
    gc();
    let uasm: number | null = null;
    try {
      uasm = (await (performance as any).measureUserAgentSpecificMemory()).bytes;
    } catch {}
    return { heap: heap(), uasm, nodes: document.getElementsByTagName("*").length };
  },

  /** Viewer render benchmark: worker extraction -> clone to main -> React render (full or virtualized). */
  async viewer(name: string, gtName: string | null, virtual: boolean) {
    const host = document.getElementById("viewer")!;
    if (root) {
      root.unmount();
      root = null;
    }
    host.innerHTML = "";
    lastModel = null;
    gc();
    const heap0 = heap();
    const r = await call("viewerModel", { name });
    const cloneMs = r.receivedAt - r.sentAt;
    const model: Model = r.model;
    lastModel = model;
    let marks: Mark[] = [];
    if (gtName) {
      const gt = await (await fetch(`/data/${gtName}`)).json();
      const forms = new Map<string, string>();
      for (const m of gt.mentions) if (!forms.has(m.text)) forms.set(m.text, m.label);
      marks = findOccurrences(model.text, forms.keys()).map((o) => ({
        start: o.start,
        end: o.end,
        label: forms.get(o.form)!,
      }));
    }
    const items = flatten(model);
    root = createRoot(host);
    const t0 = performance.now();
    flushSync(() => root!.render(<DocView model={model} marks={marks} virtual={virtual} items={items} />));
    const t1 = performance.now();
    void host.getBoundingClientRect().height;
    void document.body.offsetHeight;
    const t2 = performance.now();
    await frames(2);
    const t3 = performance.now();
    const nodes = document.getElementsByTagName("*").length;
    gc();
    const heap1 = heap();
    // scroll: time until two frames after jumping to 25/50/75/100 %
    const sc = host.querySelector(".scroller") as HTMLDivElement;
    const scroll: number[] = [];
    for (const f of [0.25, 0.5, 0.75, 1]) {
      const s = performance.now();
      sc.scrollTop = f * (sc.scrollHeight - sc.clientHeight);
      await frames(2);
      scroll.push(performance.now() - s);
    }
    // "search for more": highlight every occurrence of the 20 most frequent capitalised words (new marks) -> re-render
    const freq = new Map<string, number>();
    for (const m of model.text.matchAll(/\p{Lu}\p{Ll}{3,}/gu)) freq.set(m[0], (freq.get(m[0]) ?? 0) + 1);
    const top = [...freq]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20)
      .map(([w]) => w);
    const extra = findOccurrences(model.text, [
      ...new Set([...marks.map((m) => model.text.slice(m.start, m.end)), ...top]),
    ]).map((o) => ({ start: o.start, end: o.end, label: "PERSON_NAME" }));
    const u0 = performance.now();
    flushSync(() => root!.render(<DocView model={model} marks={extra} virtual={virtual} items={items} />));
    void document.body.offsetHeight;
    await frames(2);
    const u1 = performance.now();
    return {
      paragraphs: model.paragraphs.length,
      items: items.length,
      chars: model.text.length,
      marks: marks.length,
      marksAfterSearch: extra.length,
      extractMs: r.extractMs,
      cloneMs,
      renderMs: t1 - t0,
      layoutMs: t2 - t1,
      firstPaintMs: t3 - t0,
      nodes,
      heapMB: heap1 !== null && heap0 !== null ? (heap1 - heap0) / 1048576 : null,
      scrollMs: scroll,
      highlightUpdateMs: u1 - u0,
      scrollHeight: sc.scrollHeight,
    };
  },
  unmountViewer() {
    if (root) {
      root.unmount();
      root = null;
    }
    lastModel = null;
    document.getElementById("viewer")!.innerHTML = "";
    return true;
  },
};
