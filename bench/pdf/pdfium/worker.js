// PDFium proof worker: the production loader (src/core/pdf/pdfium/browser.ts: WASM and font through Vite `?url`),
// extraction, true redaction with the clean output, raster output with an OffscreenCanvas JPEG encoder.

import { loadBundledFont, loadPdfium } from "../../../src/core/pdf/pdfium/browser.ts";
import { documentTexts, extractPage, openFlattened, redactPdfium } from "../../../src/core/pdf/pdfium/index.ts";
import { removalQuads } from "../../../src/core/pdf/pdfium/redact.ts";

const now = () => performance.now();
let wasmMemory = null;
{
  // capture the engine's WebAssembly memory to report its size
  const orig = WebAssembly.instantiate;
  WebAssembly.instantiate = async function (...a) {
    const r = await orig.apply(this, a);
    const inst = r.instance ?? r;
    const mem = inst?.exports && Object.values(inst.exports).find((v) => v instanceof WebAssembly.Memory);
    if (mem) wasmMemory = mem;
    return r;
  };
}

/** OffscreenCanvas JPEG encoder (RGBA in, alpha ignored). */
async function canvasJpeg(rgba, width, height, quality) {
  const canvas = new OffscreenCanvas(width, height);
  try {
    canvas.getContext("2d").putImageData(new ImageData(rgba, width, height), 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: quality / 100 });
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    canvas.width = canvas.height = 0;
  }
}

const fetchBytes = async (url) => new Uint8Array(await (await fetch(url)).arrayBuffer());
const stripWs = (s) => s.replace(/\s+/g, "");

/** Spans of every occurrence (whitespace ignored) of each needle in a page text. */
function spansOf(text, needles) {
  const map = [];
  let s = "";
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    s += text[i];
    map.push(i);
  }
  const out = [];
  for (const nd of needles) {
    const n = stripWs(nd);
    if (!n) continue;
    for (let p = s.indexOf(n); p >= 0; p = s.indexOf(n, p + 1)) out.push([map[p], map[p + n.length - 1] + 1]);
  }
  return out;
}

const handlers = {
  async init() {
    const t0 = now();
    const pdfium = await loadPdfium();
    const font = await loadBundledFont();
    return {
      loadMs: now() - t0,
      heapMB: wasmMemory ? wasmMemory.buffer.byteLength / 2 ** 20 : null,
      fontBytes: font.data.length,
      fallback: !!pdfium.fontFallback,
    };
  },
  async extract({ url }) {
    const pdfium = await loadPdfium();
    const bytes = await fetchBytes(url);
    const t0 = now();
    const { doc } = openFlattened(pdfium, bytes);
    try {
      const texts = documentTexts(pdfium, doc);
      return {
        ms: now() - t0,
        pages: texts.length,
        chars: texts.reduce((a, t) => a + t.length, 0),
        texts,
        heapMB: wasmMemory.buffer.byteLength / 2 ** 20,
      };
    } finally {
      doc.close();
    }
  },
  /** Redacts every occurrence of `needles`; output "clean" or "raster" (JPEG via OffscreenCanvas). */
  async redact({ url, needles, output = "clean", style = "label", dpi = 150 }) {
    const pdfium = await loadPdfium();
    const font = await loadBundledFont();
    const bytes = await fetchBytes(url);
    const t0 = now();
    const { doc } = openFlattened(pdfium, bytes);
    const items = [];
    try {
      for (let i = 0; i < doc.pageCount; i++) {
        const g = doc.withPage(i, (p) => extractPage(pdfium, p).geom);
        for (const [s, e] of spansOf(g.text, needles))
          items.push({ page: i, quads: removalQuads(g, s, e), label: "[DANE]", style });
      }
    } finally {
      doc.close();
    }
    const tItems = now();
    const out = await redactPdfium(pdfium, bytes, items, {
      style,
      font,
      output: output === "raster" ? { raster: { dpi, encodeJpeg: canvasJpeg } } : "clean",
    });
    return {
      ms: now() - t0,
      itemsMs: tItems - t0,
      exportMs: now() - tItems,
      items: items.length,
      bytes: out,
      heapMB: wasmMemory.buffer.byteLength / 2 ** 20,
    };
  },
};

self.onmessage = async ({ data: { id, cmd, args } }) => {
  try {
    const result = await handlers[cmd](args ?? {});
    const transfer = result?.bytes ? [result.bytes.buffer] : [];
    self.postMessage({ id, ok: true, result }, transfer);
  } catch (e) {
    self.postMessage({ id, ok: false, error: `${e?.name ?? "Error"}: ${e?.message ?? e}` });
  }
};
