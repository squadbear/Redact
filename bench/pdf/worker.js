// PDF bench worker: one engine (PDFium or pdf.js) per worker, the way the app would run it (module Web Worker).
// Driven by bench/pdf/main.js via postMessage {id, cmd, args}.

import {
  geometryBytes,
  hitTest,
  invertMatrix,
  LINE_STRIDE,
  quadBounds,
  spanToQuads,
  transformQuad,
} from "../../src/core/pdf/geometry.ts";
import { buildPageText } from "../../src/core/pdf/pagetext.ts";
import { loadPdfium } from "../../src/core/pdf/pdfium/browser.ts";
import {
  extractPage,
  openFlattened,
  redactPdfium,
  removalQuads,
  renderPageRgba,
  withDocument,
} from "../../src/core/pdf/pdfium/index.ts";
import { pdfjsImageCoverage, pdfjsPageLines } from "./adapters.js";
import { findInIndex, noWsIndex } from "./match.js";

const now = () => performance.now();

// Track WebAssembly memories (PDFium heap, pdf.js openjpeg/jbig2/qcms) so the bench can report WASM heap size.
const wasmMemories = [];
{
  const OrigMemory = WebAssembly.Memory;
  const Hooked = function (desc) {
    const m = new OrigMemory(desc);
    wasmMemories.push(m);
    return m;
  };
  Hooked.prototype = OrigMemory.prototype;
  WebAssembly.Memory = Hooked;
  for (const fn of ["instantiate", "instantiateStreaming"]) {
    const orig = WebAssembly[fn];
    WebAssembly[fn] = async function (...a) {
      const r = await orig.apply(this, a);
      const inst = r.instance ?? r;
      const mem = inst?.exports && Object.values(inst.exports).find((v) => v instanceof OrigMemory);
      if (mem && !wasmMemories.includes(mem)) wasmMemories.push(mem);
      return r;
    };
  }
}
const wasmHeap = () => wasmMemories.reduce((a, m) => a + m.buffer.byteLength, 0);

let ENGINE = null;
let pdfium = null;
let pdfjs = null;
/** doc id -> { bytes, handle, pages: [{geom, box, rotate, ctm, imageCoverage, needsOcr}] } */
const docs = new Map();

// ------------------------------------------------------------------------------------------- pdf.js plumbing ----
class OffscreenCanvasFactory {
  constructor({ enableHWA = false } = {}) {
    this.hwa = enableHWA;
  }
  create(width, height) {
    if (width <= 0 || height <= 0) throw new Error("Invalid canvas size");
    const canvas = new OffscreenCanvas(width, height);
    return { canvas, context: canvas.getContext("2d", { willReadFrequently: !this.hwa }) };
  }
  reset(cc, width, height) {
    cc.canvas.width = width;
    cc.canvas.height = height;
  }
  destroy(cc) {
    if (cc.canvas) {
      cc.canvas.width = cc.canvas.height = 0;
    }
    cc.canvas = null;
    cc.context = null;
  }
  getNoAlphaContext(canvas) {
    return canvas.getContext("2d", { alpha: false, willReadFrequently: !this.hwa });
  }
}
class NoFilterFactory {
  addFilter() {
    return "none";
  }
  addHCMFilter() {
    return "none";
  }
  addAlphaFilter() {
    return "none";
  }
  addLuminosityFilter() {
    return "none";
  }
  addKnockoutFilter() {
    return "none";
  }
  addHighlightHCMFilter() {
    return "none";
  }
  addSelectionHCMFilter() {
    return "none";
  }
  addSelectionFilter() {
    return "none";
  }
  createSelectionStyle() {
    return null;
  }
  destroy() {}
}
let PDFJS_ASSETS = null;

async function init({ engine }) {
  const t0 = now();
  ENGINE = engine;
  if (engine === "pdfium") {
    pdfium = await loadPdfium();
  } else {
    pdfjs = await import("pdfjs-dist");
    const workerUrl = (await import("pdfjs-dist/build/pdf.worker.mjs?url")).default;
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
    // Directory assets (served by Vite dev from node_modules via /@fs; in the app copy them to /pdfjs/*).
    const base = new URL(workerUrl, self.location.href);
    const dir = (rel) => new URL(rel, base).href;
    PDFJS_ASSETS = {
      standardFontDataUrl: dir("../standard_fonts/"),
      cMapUrl: dir("../cmaps/"),
      wasmUrl: dir("../wasm/"),
      iccUrl: dir("../iccs/"),
    };
  }
  return { engine, initMs: now() - t0, wasmHeap: wasmHeap(), crossOriginIsolated: self.crossOriginIsolated };
}

async function fetchBytes(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`fetch ${url}: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

async function openHandle(bytes) {
  if (ENGINE === "pdfium") {
    const { doc } = openFlattened(pdfium, bytes);
    return { doc, n: doc.pageCount };
  }
  const task = pdfjs.getDocument({
    data: bytes.slice(), // pdf.js transfers (detaches) the buffer
    ...PDFJS_ASSETS,
    useWorkerFetch: true,
    useSystemFonts: false,
    disableFontFace: true,
    isEvalSupported: false,
    isOffscreenCanvasSupported: true,
    disableWorkerRendering: true,
    CanvasFactory: OffscreenCanvasFactory,
    FilterFactory: NoFilterFactory,
    verbosity: 0,
  });
  const doc = await task.promise;
  return { doc, n: doc.numPages };
}

async function open({ doc: id, url, bytes }) {
  const t0 = now();
  const b = bytes ?? (await fetchBytes(url));
  const t1 = now();
  const h = await openHandle(b);
  const t2 = now();
  docs.set(id, { bytes: b, handle: h.doc, n: h.n, pages: [] });
  return { pages: h.n, fetchMs: t1 - t0, openMs: t2 - t1, fileBytes: b.byteLength, wasmHeap: wasmHeap() };
}

async function close({ doc: id }) {
  const d = docs.get(id);
  if (!d) return false;
  if (ENGINE === "pdfium") d.handle.close();
  else await d.handle.loadingTask.destroy(); // pdf.js 6: PDFDocumentProxy has no destroy(); the loading task owns it
  docs.delete(id);
  return true;
}

const b64 = (ta) => {
  const u8 = new Uint8Array(ta.buffer, ta.byteOffset, ta.byteLength);
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
};

const OCR_MIN_CHARS = 25;
const OCR_MIN_IMAGE = 0.25;

/** Extracts every page (or `pages`) into PageGeometry; keeps geometry when keep=true. */
async function extract({
  doc: id,
  pages,
  split = "measure",
  wantText = true,
  wantGeom = false,
  keep = true,
  dehyphenate = true,
}) {
  const d = docs.get(id);
  const list = pages ?? [...Array(d.n).keys()];
  const out = [];
  const t0 = now();
  let geomBytes = 0,
    ocrCheckMs = 0,
    chars = 0;
  for (const i of list) {
    const p0 = now();
    let info;
    if (ENGINE === "pdfium") {
      info = d.handle.withPage(i, (page) => extractPage(pdfium, page, { dehyphenate }));
    } else {
      const page = await d.handle.getPage(i + 1);
      const r = await pdfjsPageLines(page, { split });
      const geom = buildPageText(r.lines, { dehyphenate });
      const nonWs = geom.text.replace(/\s+/g, "").length;
      let imageCoverage = null,
        images = null;
      if (nonWs < OCR_MIN_CHARS) {
        const c0 = now();
        const ic = await pdfjsImageCoverage(pdfjs, page);
        ocrCheckMs += now() - c0;
        imageCoverage = ic.imageCoverage;
        images = ic.images;
      }
      info = {
        geom,
        box: page.view,
        rotate: page.rotate,
        imageCoverage,
        images,
        needsOcr: nonWs < OCR_MIN_CHARS && (imageCoverage ?? 0) >= OCR_MIN_IMAGE,
      };
      page.cleanup();
    }
    const ms = now() - p0;
    geomBytes += geometryBytes(info.geom);
    chars += info.geom.text.length;
    if (keep) d.pages[i] = info;
    const rec = {
      page: i,
      ms,
      chars: info.geom.text.length,
      lines: info.geom.lines.length / LINE_STRIDE,
      imageCoverage: info.imageCoverage,
      images: info.images,
      needsOcr: info.needsOcr,
      rotate: info.rotate,
      box: info.box,
    };
    if (wantText) rec.text = info.geom.text;
    if (wantGeom)
      rec.geom = { charLine: b64(info.geom.charLine), charU: b64(info.geom.charU), lines: b64(info.geom.lines) };
    out.push(rec);
  }
  return { totalMs: now() - t0, pages: out, geomBytes, chars, ocrCheckMs, wasmHeap: wasmHeap() };
}

/** Spans of GT mentions in this engine's page text: [{page (0-based), text, k}] -> [{page, start, end} | null]. */
function locateMentions(d, mentions) {
  const idx = new Map();
  return mentions.map((m) => {
    const info = d.pages[m.page];
    if (!info) return null;
    let ix = idx.get(m.page);
    if (!ix) {
      ix = noWsIndex(info.geom.text);
      idx.set(m.page, ix);
    }
    const r = findInIndex(ix, m.text, m.k ?? 0);
    return r ? { page: m.page, start: r.start, end: r.end } : null;
  });
}

/** Mention quads in user space for the given GT mentions, using this engine's kept geometry. */
function mentionQuads({ doc: id, mentions, padU = 0, padV = 0, padVRel = 0 }) {
  const d = docs.get(id);
  const spans = locateMentions(d, mentions);
  return spans.map((s) =>
    s
      ? {
          page: s.page,
          start: s.start,
          end: s.end,
          quads: spanToQuads(d.pages[s.page].geom, s.start, s.end, { padU, padV, padVRel }),
        }
      : null,
  );
}

// ------------------------------------------------------------------------------------------------- render ------
async function render({ doc: id, pages, scale = 1, dpr = 2, returnBitmaps = true }) {
  const d = docs.get(id);
  const res = [];
  const bitmaps = [];
  const transfer = [];
  for (const i of pages) {
    const t0 = now();
    let bitmap, w, h;
    if (ENGINE === "pdfium") {
      const r = renderPageRgba(pdfium, d.handle, i, scale * dpr);
      w = r.width;
      h = r.height;
      const t1 = now();
      bitmap = await createImageBitmap(new ImageData(r.rgba, w, h));
      res.push({ page: i, ms: now() - t0, rasterMs: t1 - t0, w, h });
    } else {
      const page = await d.handle.getPage(i + 1);
      const vp = page.getViewport({ scale: scale * dpr });
      w = Math.ceil(vp.width);
      h = Math.ceil(vp.height);
      const canvas = new OffscreenCanvas(w, h);
      await page.render({ canvas, viewport: vp }).promise;
      const t1 = now();
      bitmap = canvas.transferToImageBitmap();
      page.cleanup();
      res.push({ page: i, ms: now() - t0, rasterMs: t1 - t0, w, h });
    }
    // force completion of (possibly GPU-deferred) rasterization: 1-px readback of the bitmap
    const f0 = now();
    const probe = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
    probe.drawImage(bitmap, 0, 0, 1, 1, 0, 0, 1, 1);
    probe.getImageData(0, 0, 1, 1);
    res[res.length - 1].flushMs = now() - f0;
    res[res.length - 1].ms += now() - f0;
    if (returnBitmaps) {
      bitmaps.push({ key: `${id}:${i}:${scale}`, bitmap });
      transfer.push(bitmap);
    } else bitmap.close();
  }
  return { result: { pages: res, bitmaps: returnBitmaps ? bitmaps : undefined, wasmHeap: wasmHeap() }, transfer };
}

// -------------------------------------------------------------------------------------------- PDFium redact -----
/**
 * PDFium true redaction the way the app exports (src/core/ingest/export.ts): removal quads from removalQuads() on the
 * kept geometry, drawn boxes unpadded, the clean output (scrub) or the edited file saved directly (scrub false).
 * mentions: [{page, text, k, label}] (GT) located in the kept PDFium geometry, or quadsOverride: [{page, quads, label}].
 * style: "box" (black box), "label" (dark box + white label), "pseudonym" (white box + black replacement text).
 */
async function redactDoc({ doc: id, mentions, quadsOverride, style = "label", scrub = true }) {
  const d = docs.get(id);
  const t = { locate: 0, redact: 0 };
  let t0 = now();
  const items = [];
  let located = 0,
    missing = 0;
  if (quadsOverride) {
    for (const q of quadsOverride) {
      if (!q) {
        missing++;
        continue;
      }
      located++;
      items.push({ page: q.page, quads: q.quads, label: q.label || undefined, style });
    }
  } else {
    locateMentions(d, mentions).forEach((s, i) => {
      if (!s) {
        missing++;
        return;
      }
      const g = d.pages[s.page].geom;
      const quads = removalQuads(g, s.start, s.end);
      if (!quads.length) {
        missing++;
        return;
      }
      located++;
      items.push({
        page: s.page,
        quads,
        draw: spanToQuads(g, s.start, s.end),
        label: style !== "box" ? mentions[i].label || undefined : undefined,
        style,
      });
    });
  }
  t.locate = now() - t0;
  t0 = now();
  // a fresh copy of the document: the kept handle stays as it was for re-runs
  const bytes = await redactPdfium(pdfium, d.bytes, items, { style, output: scrub ? "clean" : "direct" });
  t.redact = now() - t0;
  return { bytes, timings: t, totalMs: t.locate + t.redact, located, missing, scrubbed: scrub, wasmHeap: wasmHeap() };
}

/**
 * Image-pixel redaction check: a box (no drawn box) over a rect of an image-only page; mean luminance inside the rect
 * before and after, rendered from the saved output (so the pixels changed in the image data, not on top of it).
 */
async function imageRedactTest({ doc: id, page: pi, rect }) {
  const d = docs.get(id);
  const meanIn = (bytes) =>
    withDocument(pdfium, bytes, (doc) => {
      const { rgba, width } = renderPageRgba(pdfium, doc, pi, 1);
      const top = doc.withPage(pi, (p) => pdfium.x.FPDF_GetPageHeightF(p));
      let s = 0,
        n = 0;
      for (let y = Math.ceil(top - rect[3]) + 1; y < Math.floor(top - rect[1]) - 1; y++)
        for (let x = Math.ceil(rect[0]) + 1; x < Math.floor(rect[2]) - 1; x++) {
          const k = 4 * (y * width + x);
          s += 0.299 * rgba[k] + 0.587 * rgba[k + 1] + 0.114 * rgba[k + 2];
          n++;
        }
      return n ? s / n : null;
    });
  const quad = [rect[0], rect[3], rect[2], rect[3], rect[0], rect[1], rect[2], rect[1]];
  const t0 = now();
  const bytes = await redactPdfium(pdfium, d.bytes, [{ page: pi, quads: [quad], style: "box" }], {
    style: "box",
    drawBoxes: false,
  });
  const ms = now() - t0;
  return {
    meanLumBefore: meanIn(d.bytes),
    meanLumAfterReload: meanIn(bytes),
    applyMs: ms,
    outBytes: bytes.length,
    bytes,
  };
}

// --------------------------------------------------------------------------------------------- raster (pdf.js) --
let pdfLib = null,
  fontkit = null,
  fontBytes = null;
async function loadPdfLib() {
  if (!pdfLib) {
    pdfLib = await import("pdf-lib");
    fontkit = (await import("@pdf-lib/fontkit")).default;
  }
}

/**
 * Raster fallback (license-free): render each page with pdf.js at `dpi`, paint boxes (+ labels), encode, assemble
 * with pdf-lib. Optional invisible text layer with the anonymized page text (searchable output).
 */
async function rasterRedact({
  doc: id,
  mentions,
  dpi = 150,
  format = "jpeg",
  quality = 0.85,
  style = "label",
  textLayer = false,
  padU = 0.5,
  padV = 0.5,
  padVRel = 0.05,
  snap = true,
  returnRects = false,
  encode = true,
  auditBoxes = null,
}) {
  await loadPdfLib();
  const d = docs.get(id);
  const t = { locate: 0, render: 0, paint: 0, encode: 0, embed: 0, text: 0, save: 0 };
  let t0 = now();
  const qs = mentionQuads({ doc: id, mentions, padU, padV, padVRel });
  const perPage = new Map();
  let located = 0,
    missing = 0;
  qs.forEach((q, i) => {
    if (!q || !q.quads.length) {
      missing++;
      return;
    }
    located++;
    if (!perPage.has(q.page)) perPage.set(q.page, []);
    perPage.get(q.page).push({ ...q, idx: i, label: mentions[i].label ?? "" });
  });
  t.locate = now() - t0;
  const rectsOut = returnRects ? new Array(mentions.length).fill(null) : null;
  const inkAudit = { glyphs: 0, leaked: 0, leakedPixels: 0, samples: [] };
  const out = await pdfLib.PDFDocument.create();
  let font = null;
  if (textLayer) {
    out.registerFontkit(fontkit);
    if (!fontBytes) fontBytes = await fetchBytes(PDFJS_ASSETS.standardFontDataUrl + "LiberationSans-Regular.ttf");
    font = await out.embedFont(fontBytes, { subset: true });
  }
  let imageBytes = 0,
    peakCanvasPx = 0;
  for (let i = 0; i < d.n; i++) {
    t0 = now();
    const page = await d.handle.getPage(i + 1);
    const scale = dpi / 72;
    const vp = page.getViewport({ scale });
    const W = Math.ceil(vp.width),
      H = Math.ceil(vp.height);
    peakCanvasPx = Math.max(peakCanvasPx, W * H);
    const canvas = new OffscreenCanvas(W, H);
    await page.render({ canvas, viewport: vp }).promise;
    t.render += now() - t0;
    t0 = now();
    const ctx2 = canvas.getContext("2d");
    const items = perPage.get(i) ?? [];
    const M = vp.transform;
    // snap every box to the ink first (all boxes measured on the clean render, then painted)
    for (const it of items)
      it.px = it.quads.map((q) => {
        const vq = transformQuad(M, q);
        const r = quadBounds(vq);
        // baseline direction in canvas px (ul -> ur): snap along it (rotated pages have vertical lines)
        const vertical = Math.abs(vq[3] - vq[1]) > Math.abs(vq[2] - vq[0]);
        return snap ? inkSnap(ctx2, r, W, H, vertical) : r;
      });
    if (returnRects) {
      const Minv = invertMatrix(M);
      for (const it of items)
        rectsOut[it.idx] = it.px.map((r) =>
          quadBounds(transformQuad(Minv, [r[0], r[1], r[2], r[1], r[0], r[3], r[2], r[3]])),
        );
    }
    // ink audit (bench): target glyph boxes (user space, from PDFium) -> dark pixels before and after painting
    const pageAudit = auditBoxes
      ? auditBoxes
          .filter((b) => b.page === i)
          .map((b) => {
            const r = quadBounds(
              transformQuad(M, [
                b.rect[0],
                b.rect[3],
                b.rect[2],
                b.rect[3],
                b.rect[0],
                b.rect[1],
                b.rect[2],
                b.rect[1],
              ]),
            );
            const px = [
              Math.max(0, Math.ceil(r[0] + 0.5)),
              Math.max(0, Math.ceil(r[1] + 0.5)),
              Math.min(W, Math.floor(r[2] - 0.5)),
              Math.min(H, Math.floor(r[3] - 0.5)),
            ];
            return { ...b, px, before: darkPixels(ctx2, px) };
          })
      : null;
    for (const it of items) {
      it.px.forEach((r, qi) => {
        ctx2.fillStyle = style === "pseudonym" || style === "white" ? "#fff" : "#1f1f1f";
        ctx2.fillRect(r[0], r[1], r[2] - r[0], r[3] - r[1]);
        if (style !== "box" && style !== "white" && qi === 0 && it.label) {
          const h = r[3] - r[1],
            w = r[2] - r[0];
          let size = h * 0.78;
          ctx2.font = `${size}px sans-serif`;
          const tw = ctx2.measureText(it.label).width;
          if (tw > w * 0.96) size = Math.max(4 * scale, (size * (w * 0.96)) / tw);
          ctx2.font = `${size}px sans-serif`;
          ctx2.fillStyle = style === "pseudonym" ? "#000" : "#fff";
          ctx2.textBaseline = "middle";
          ctx2.fillText(it.label, r[0] + w * 0.02, (r[1] + r[3]) / 2, w * 0.96);
        }
      });
    }
    t.paint += now() - t0;
    if (pageAudit) {
      for (const b of pageAudit) {
        if (b.before < 3) continue;
        inkAudit.glyphs++;
        const after = darkPixels(ctx2, b.px);
        if (after >= 3) {
          inkAudit.leaked++;
          inkAudit.leakedPixels += after;
          if (inkAudit.samples.length < 8) inkAudit.samples.push(`${b.label} p${i} ${after}/${b.before}px`);
        }
      }
    }
    if (!encode) {
      canvas.width = canvas.height = 0;
      page.cleanup();
      continue;
    }
    t0 = now();
    const blob = await canvas.convertToBlob({ type: format === "png" ? "image/png" : "image/jpeg", quality });
    const img = new Uint8Array(await blob.arrayBuffer());
    canvas.width = canvas.height = 0;
    imageBytes += img.byteLength;
    t.encode += now() - t0;
    t0 = now();
    const wPt = W / scale,
      hPt = H / scale;
    const op = out.addPage([wPt, hPt]);
    const emb = format === "png" ? await out.embedPng(img) : await out.embedJpg(img);
    op.drawImage(emb, { x: 0, y: 0, width: wPt, height: hPt });
    t.embed += now() - t0;
    if (textLayer && d.pages[i]) {
      t0 = now();
      drawInvisibleText(op, font, d.pages[i], items, vp, scale);
      t.text += now() - t0;
    }
    page.cleanup();
  }
  t0 = now();
  const bytes = encode ? await out.save({ useObjectStreams: true }) : null;
  t.save = now() - t0;
  const total = Object.values(t).reduce((a, b) => a + b, 0);
  return {
    bytes,
    timings: t,
    totalMs: total,
    located,
    missing,
    imageBytes,
    peakCanvasPx,
    rects: rectsOut,
    inkAudit: auditBoxes ? inkAudit : undefined,
    wasmHeap: wasmHeap(),
  };
}

function darkPixels(ctx, px) {
  const w = px[2] - px[0],
    h = px[3] - px[1];
  if (w <= 0 || h <= 0) return 0;
  const d = ctx.getImageData(px[0], px[1], w, h).data;
  let n = 0;
  for (let j = 0; j < d.length; j += 4) if ((d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8 < 128) n++;
  return n;
}

/**
 * Snaps a box (canvas px) outward to the ink of the words it cuts: from each vertical edge, walk outward while ink
 * continues with gaps narrower than a word gap (0.15 × box height); never shrinks. Fixes estimated (pdf.js) char
 * boxes that end inside a glyph. Background = 90th percentile luminance of the band; ink = 50 levels darker.
 */
function inkSnap(ctx, r, W, H, vertical = false) {
  // work in a frame where the text runs along "a" (x, or y for vertical lines) and the band spans "b"
  const a0 = vertical ? r[1] : r[0],
    a1 = vertical ? r[3] : r[2];
  const b0 = vertical ? r[0] : r[1],
    b1 = vertical ? r[2] : r[3];
  const A = vertical ? H : W,
    Bmax = vertical ? W : H;
  const h = b1 - b0;
  const maxExt = Math.ceil(h * 0.8);
  const lo = Math.max(0, Math.floor(a0) - maxExt),
    hi = Math.min(A, Math.ceil(a1) + maxExt);
  const blo = Math.max(0, Math.floor(b0)),
    bhi = Math.min(Bmax, Math.ceil(b1));
  const n = hi - lo,
    m = bhi - blo;
  if (n <= 0 || m <= 0) return r;
  const data = vertical ? ctx.getImageData(blo, lo, m, n).data : ctx.getImageData(lo, blo, n, m).data;
  const rowLen = vertical ? m : n;
  const lum = new Uint8Array(n * m);
  for (let k = 0, j = 0; k < lum.length; k++, j += 4)
    lum[k] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
  const hist = new Uint32Array(256);
  for (const v of lum) hist[v]++;
  let acc = 0,
    bg = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= 0.9 * lum.length) {
      bg = v;
      break;
    }
  }
  const thr = bg - 50;
  // ink[i] for i along "a"
  const ink = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < m; k++) {
      const v = vertical ? lum[i * rowLen + k] : lum[k * rowLen + i];
      if (v < thr) {
        ink[i] = 1;
        break;
      }
    }
  }
  const gap = Math.max(2, Math.round(0.15 * h));
  const walk = (start, dir) => {
    let last = -1,
      blank = 0;
    for (let c = start; c >= 0 && c < n; c += dir) {
      if (ink[c]) {
        last = c;
        blank = 0;
      } else if (++blank >= gap) break;
    }
    return last;
  };
  let na0 = a0,
    na1 = a1;
  const E = Math.ceil(a1) - lo; // first index after the box
  if (E >= 0 && E < n) {
    const l = walk(E, 1);
    if (l >= 0) na1 = Math.max(na1, lo + l + 1);
  }
  const S0 = Math.floor(a0) - lo - 1; // first index before the box
  if (S0 >= 0 && S0 < n) {
    const l = walk(S0, -1);
    if (l >= 0) na0 = Math.min(na0, lo + l);
  }
  return vertical ? [r[0], na0, r[2], na1] : [na0, r[1], na1, r[3]];
}

/** Invisible (Tr 3) text, one run per line, with redacted spans replaced by their label. */
function drawInvisibleText(op, font, info, items, vp, scale) {
  const { setTextRenderingMode, TextRenderingMode, pushGraphicsState, popGraphicsState, setCharacterSqueeze, degrees } =
    pdfLib;
  const g = info.geom;
  const masked = new Int32Array(g.text.length).fill(-1);
  items.forEach((it, k) => {
    for (let i = it.start; i < it.end; i++) masked[i] = k;
  });
  const L = g.lines.length / LINE_STRIDE;
  const lineText = Array.from({ length: L }, () => ({ s: "", u0: Infinity, u1: -Infinity, lastMask: -1 }));
  for (let i = 0; i < g.text.length; i++) {
    const l = g.charLine[i];
    if (l < 0) continue;
    const lt = lineText[l];
    lt.u0 = Math.min(lt.u0, g.charU[2 * i]);
    lt.u1 = Math.max(lt.u1, g.charU[2 * i + 1]);
    if (masked[i] >= 0) {
      if (lt.lastMask !== masked[i]) lt.s += `[${items[masked[i]].label || "X"}]`;
      lt.lastMask = masked[i];
    } else {
      lt.s += g.text[i];
      lt.lastMask = -1;
    }
  }
  const M = vp.transform;
  const H = vp.height / scale;
  op.pushOperators(pushGraphicsState(), setTextRenderingMode(TextRenderingMode.Invisible));
  for (let l = 0; l < L; l++) {
    const lt = lineText[l];
    const s = lt.s.replace(/[^\u0020-\u024F\u2010-\u2027\u2030-\u203A\u20AC\u2116]/g, "?").trim();
    if (!s) continue;
    const o = l * LINE_STRIDE;
    const ox = g.lines[o],
      oy = g.lines[o + 1],
      dx = g.lines[o + 2],
      dy = g.lines[o + 3];
    const h = g.lines[o + 5] - g.lines[o + 4];
    // baseline start in viewport px -> output points (y up)
    const sx = ox + lt.u0 * dx,
      sy = oy + lt.u0 * dy;
    const px = M[0] * sx + M[2] * sy + M[4],
      py = M[1] * sx + M[3] * sy + M[5];
    const vx = M[0] * dx + M[2] * dy,
      vy = M[1] * dx + M[3] * dy;
    const angle = (Math.atan2(-vy, vx) * 180) / Math.PI;
    const size = Math.max(1, h * 0.8);
    const tw = font.widthOfTextAtSize(s, size);
    const squeeze = tw > 0 ? Math.max(10, Math.min(500, (100 * (lt.u1 - lt.u0)) / tw)) : 100;
    op.pushOperators(setCharacterSqueeze(squeeze));
    op.drawText(s, { x: px / scale, y: H - py / scale, size, font, rotate: degrees(angle) });
  }
  op.pushOperators(setCharacterSqueeze(100), popGraphicsState());
}

/** Insecure "redaction": pdf-lib draws black rectangles over the text; the text stays in the content stream. */
async function insecureBoxes({ doc: id, mentions }) {
  await loadPdfLib();
  const d = docs.get(id);
  const t0 = now();
  const out = await pdfLib.PDFDocument.load(d.bytes);
  const pages = out.getPages();
  const qs = mentionQuads({ doc: id, mentions, padU: 0.5, padV: 0.5 });
  let n = 0;
  for (const q of qs) {
    if (!q) continue;
    for (const quad of q.quads) {
      const r = quadBounds(quad);
      pages[q.page].drawRectangle({
        x: r[0],
        y: r[1],
        width: r[2] - r[0],
        height: r[3] - r[1],
        color: pdfLib.rgb(0, 0, 0),
      });
      n++;
    }
  }
  const bytes = await out.save();
  return { bytes, boxes: n, ms: now() - t0 };
}

/** Cost of hit-testing (pointer -> char) on a kept page geometry: our own selection layer instead of a DOM text layer. */
function hitTestBench({ doc: id, page = 0, n = 2000 }) {
  const g = docs.get(id).pages[page].geom;
  const [x0, y0, x1, y1] = docs.get(id).pages[page].box;
  let hits = 0;
  const t0 = now();
  for (let k = 0; k < n; k++) {
    const x = x0 + (((k * 7919) % 1000) / 1000) * (x1 - x0),
      y = y0 + (((k * 104729) % 1000) / 1000) * (y1 - y0);
    if (hitTest(g, x, y) >= 0) hits++;
  }
  const ms = now() - t0;
  return { chars: g.text.length, n, usPerHit: (ms * 1000) / n, hits };
}

function stats() {
  return { wasmHeap: wasmHeap(), docs: docs.size };
}

const handlers = {
  init,
  open,
  close,
  extract,
  mentionQuads,
  render,
  redactDoc,
  imageRedactTest,
  rasterRedact,
  insecureBoxes,
  hitTestBench,
  stats,
};

self.onmessage = async ({ data: { id, cmd, args } }) => {
  try {
    const h = handlers[cmd];
    if (!h) throw new Error(`unknown cmd ${cmd}`);
    let result = await h(args ?? {});
    let transfer = [];
    if (result && result.transfer && result.result) {
      transfer = result.transfer;
      result = result.result;
    }
    if (result && result.bytes instanceof Uint8Array) transfer.push(result.bytes.buffer);
    self.postMessage({ id, ok: true, result }, transfer);
  } catch (e) {
    self.postMessage({ id, ok: false, error: `${e?.message ?? e}\n${e?.stack ?? ""}`.slice(0, 2000) });
  }
};
