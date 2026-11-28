// Bench worker: runs the production DOCX pipeline (src/core/docx) inside a dedicated Web Worker.
import { openDocx, toViewerModel } from "../../src/core/docx/extract";
import { rewriteDocx } from "../../src/core/docx/rewrite";
import { validateDocxPackage } from "../../src/core/docx/validate";
import { decodeXmlBytes, TOK_EOF, XmlScanner } from "../../src/core/docx/xml";
import { fflateDeflater, fflateInflater, nativeDeflater, nativeInflater, ZipArchive } from "../../src/core/docx/zip";
import { type GtMention, gtReplacements } from "../../tests/unit/docx-gt";

const files = new Map<string, Uint8Array>();
const outputs = new Map<string, Uint8Array>();
/** GT replacements per document, computed once (the naive matching in the GT helper is test tooling, not product code). */
const repsCache = new Map<string, { start: number; end: number; text: string }[]>();
const inflaters = { native: nativeInflater, fflate: fflateInflater };
const deflaters = { native: nativeDeflater, fflate: fflateDeflater };

type Msg = { id: number; op: string; args: Record<string, unknown> };

const ops: Record<string, (a: any) => Promise<unknown> | unknown> = {
  apis: () => ({
    DOMParser: typeof (globalThis as any).DOMParser,
    XMLSerializer: typeof (globalThis as any).XMLSerializer,
    document: typeof (globalThis as any).document,
    TextDecoder: typeof TextDecoder,
    DecompressionStream: typeof DecompressionStream,
    CompressionStream: typeof CompressionStream,
    deflateRaw: (() => {
      try {
        new DecompressionStream("deflate-raw" as CompressionFormat);
        return true;
      } catch {
        return false;
      }
    })(),
    OffscreenCanvas: typeof (globalThis as any).OffscreenCanvas,
    crossOriginIsolated: (globalThis as any).crossOriginIsolated,
    hardwareConcurrency: navigator.hardwareConcurrency,
  }),
  load: ({ name, buf }: { name: string; buf: ArrayBuffer }) => {
    files.set(name, new Uint8Array(buf));
    return { bytes: buf.byteLength };
  },
  drop: ({ name }: { name?: string }) => {
    if (name) {
      files.delete(name);
      outputs.delete(name);
    } else {
      files.clear();
      outputs.clear();
    }
    return true;
  },

  /** Full extraction (unzip + parse + map). */
  extract: async ({ name, inflater = "native" }: { name: string; inflater?: "native" | "fflate" }) => {
    const t0 = performance.now();
    const doc = await openDocx(files.get(name)!, { inflater: inflaters[inflater] });
    const ms = performance.now() - t0;
    const ex = doc.extraction;
    return {
      ms,
      timings: ex.stats.timings,
      chars: ex.text.length,
      segments: ex.segments.length,
      paragraphs: ex.paragraphs.length,
      runs: ex.stats.runs,
      xmlChars: ex.stats.xmlChars,
      warnings: ex.warnings.length,
    };
  },

  /** Tokenizer only: inflate document.xml, decode, scan every tag (lower bound for any parser). */
  scan: async ({ name }: { name: string }) => {
    const t0 = performance.now();
    const z = new ZipArchive(files.get(name)!);
    const main = z.entries.find((e) => /word\/document\.xml$/.test(e.name))!;
    const bytes = await z.read(main.name);
    const t1 = performance.now();
    const { xml } = decodeXmlBytes(bytes);
    const t2 = performance.now();
    const sc = new XmlScanner(xml);
    let tags = 0;
    while (sc.next() !== TOK_EOF) tags++;
    const t3 = performance.now();
    return { inflateMs: t1 - t0, decodeMs: t2 - t1, scanMs: t3 - t2, tags, xmlChars: xml.length };
  },

  prepare: async ({ name, mentions }: { name: string; mentions: GtMention[] }) => {
    const t0 = performance.now();
    const doc = await openDocx(files.get(name)!);
    repsCache.set(name, gtReplacements(doc.extraction.text, mentions));
    return { ms: performance.now() - t0, replacements: repsCache.get(name)!.length };
  },

  /** Rewrite with replacements for every occurrence of every GT mention form. */
  rewrite: async ({
    name,
    mentions,
    inflater = "native",
    deflater = "native",
    keep = false,
  }: {
    name: string;
    mentions: GtMention[];
    inflater?: "native" | "fflate";
    deflater?: "native" | "fflate";
    keep?: boolean;
  }) => {
    const t0 = performance.now();
    const doc = await openDocx(files.get(name)!, { inflater: inflaters[inflater] });
    const t1 = performance.now();
    const reps = repsCache.get(name) ?? gtReplacements(doc.extraction.text, mentions);
    const t2 = performance.now();
    const res = await rewriteDocx(doc, reps, { deflater: deflaters[deflater] });
    const t3 = performance.now();
    if (keep) outputs.set(name, res.bytes);
    return {
      openMs: t1 - t0,
      matchMs: t2 - t1,
      rewriteMs: t3 - t2,
      editMs: res.timings.editMs,
      zipMs: res.timings.zipMs,
      totalMs: t3 - t0,
      replacements: reps.length,
      outBytes: res.bytes.length,
      partsChanged: res.partsChanged.length,
    };
  },

  validateOutput: async ({ name }: { name: string }) => {
    const out = outputs.get(name)!;
    const t0 = performance.now();
    const problems = await validateDocxPackage(out);
    return { ms: performance.now() - t0, problems };
  },

  /** Extraction, then hand the viewer model (no segments/values) to the main thread by structured clone. */
  viewerModel: async ({ name }: { name: string }) => {
    const t0 = performance.now();
    const ex = (await openDocx(files.get(name)!)).extraction;
    const t1 = performance.now();
    return { model: toViewerModel(ex), extractMs: t1 - t0, sentAt: performance.timeOrigin + performance.now() };
  },

  /** DOM-based parse with @xmldom/xmldom (the only DOM available inside a worker). */
  xmldom: async ({ name }: { name: string }) => {
    const { DOMParser } = await import("@xmldom/xmldom");
    const z = new ZipArchive(files.get(name)!);
    const main = z.entries.find((e) => /word\/document\.xml$/.test(e.name))!;
    const { xml } = decodeXmlBytes(await z.read(main.name));
    const t0 = performance.now();
    const dom = new DOMParser().parseFromString(xml, "application/xml");
    const t1 = performance.now();
    const ts = dom.getElementsByTagName("w:t");
    let n = 0;
    for (let i = 0; i < ts.length; i++) n += (ts[i].textContent ?? "").length;
    return { parseMs: t1 - t0, walkMs: performance.now() - t1, chars: n };
  },
};

self.onmessage = async (e: MessageEvent<Msg>) => {
  const { id, op, args } = e.data;
  try {
    const result = await ops[op](args);
    const sentAt = (result as { sentAt?: number })?.sentAt;
    (self as unknown as Worker).postMessage({ id, ok: true, result, sentAt });
  } catch (err) {
    (self as unknown as Worker).postMessage({
      id,
      ok: false,
      error: `${(err as Error).message}\n${(err as Error).stack ?? ""}`,
    });
  }
};
