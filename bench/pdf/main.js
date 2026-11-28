// Page side of the PDF bench: spawns engine workers, relays commands from Playwright, keeps binary outputs and
// rendered ImageBitmaps (to measure what a viewer would retain) and reports memory.
const workers = new Map();
const pending = new Map();
let seq = 0;
const logEl = document.getElementById("log");
const log = (s) => {
  logEl.textContent += "\n" + s;
};
/** key -> Uint8Array (outputs waiting to be pulled by Node). */
const blobs = new Map();
/** Rendered bitmaps kept by the "viewer" (LRU test). */
const bitmaps = new Map();

function spawn(name) {
  kill(name);
  const w = new Worker(new URL("./worker.js", import.meta.url), { type: "module", name });
  w.onmessage = ({ data }) => {
    const p = pending.get(data.id);
    if (!p) return;
    pending.delete(data.id);
    data.ok ? p.resolve(data.result) : p.reject(new Error(data.error));
  };
  w.onerror = (e) => log(`worker ${name} error: ${e.message}`);
  workers.set(name, w);
  return true;
}

function kill(name) {
  const w = workers.get(name);
  if (w) {
    w.terminate();
    workers.delete(name);
  }
  return true;
}

/** Calls a worker command. Binary results ({bytes}) are stored page-side under result.blobKey. Bitmaps are kept per policy. */
function call(name, cmd, args = {}) {
  const w = workers.get(name);
  if (!w) return Promise.reject(new Error(`no worker ${name}`));
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, cmd, args });
  }).then((res) => {
    if (res && res.bytes) {
      const key = args.blobKey ?? `${name}:${cmd}:${id}`;
      blobs.set(key, res.bytes);
      res = { ...res, bytes: undefined, blobKey: key, byteLength: res.bytes.byteLength };
    }
    if (res && res.bitmaps) {
      const keep = args.keep ?? 0; // how many most-recent bitmaps the "viewer" retains (LRU); -1 = all
      for (const b of res.bitmaps) {
        bitmaps.set(`${name}:${b.key}`, b.bitmap);
        if (keep >= 0) {
          while (bitmaps.size > keep) {
            const [k, bm] = bitmaps.entries().next().value;
            bm.close();
            bitmaps.delete(k);
          }
        }
      }
      res = { ...res, bitmaps: res.bitmaps.length, retainedBitmaps: bitmaps.size };
    }
    return res;
  });
}

function dropBitmaps() {
  for (const b of bitmaps.values()) b.close();
  const n = bitmaps.size;
  bitmaps.clear();
  return n;
}

async function mem() {
  const out = {};
  try {
    const m = await performance.measureUserAgentSpecificMemory();
    out.uasmTotal = m.bytes;
    out.uasmWorkers = 0;
    for (const b of m.breakdown) {
      if (b.attribution.some((a) => a.scope === "DedicatedWorkerGlobalScope")) out.uasmWorkers += b.bytes;
    }
  } catch (e) {
    out.uasmError = String(e);
  }
  if (performance.memory) out.mainHeapUsed = performance.memory.usedJSHeapSize;
  return out;
}

function blobSize(k) {
  return blobs.get(k)?.byteLength ?? 0;
}
function blobChunk(k, off, len) {
  const b = blobs.get(k).subarray(off, off + len);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}
function blobDrop(k) {
  blobs.delete(k);
  return true;
}

/** pdf.js TextLayer (DOM spans) feasibility on the main thread: time + node count for one page. */
async function textLayerTest(url, pageNo = 1, scale = 1.5) {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/build/pdf.worker.mjs?url")).default;
  const data = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const doc = await pdfjs.getDocument({ data, verbosity: 0 }).promise;
  const page = await doc.getPage(pageNo);
  const viewport = page.getViewport({ scale });
  const div = document.createElement("div");
  div.className = "textLayer";
  div.style.cssText = `position:absolute;left:0;top:0;width:${viewport.width}px;height:${viewport.height}px;--total-scale-factor:${scale};--scale-round-x:1px;--scale-round-y:1px`;
  document.body.appendChild(div);
  const t0 = performance.now();
  const tl = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: div, viewport });
  await tl.render();
  const ms = performance.now() - t0;
  const spans = div.querySelectorAll("span").length;
  const chars = div.textContent.length;
  div.remove();
  await doc.loadingTask.destroy();
  return { ms, spans, chars };
}

window.bench = {
  textLayerTest,
  ready: true,
  crossOriginIsolated: self.crossOriginIsolated,
  spawn,
  kill,
  call,
  mem,
  blobSize,
  blobChunk,
  blobDrop,
  dropBitmaps,
};
log(`ready; crossOriginIsolated=${self.crossOriginIsolated}`);
