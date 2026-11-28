// Page side of the PDFium proof: one module worker, commands relayed from Playwright, binary outputs kept here until
// Node pulls them (base64 chunks).
const log = (s) => {
  document.getElementById("log").textContent += `\n${s}`;
};
let worker = null;
let seq = 0;
const pending = new Map();
const blobs = new Map();

function spawn() {
  worker?.terminate();
  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module", name: "pdfium" });
  worker.onmessage = ({ data }) => {
    const p = pending.get(data.id);
    pending.delete(data.id);
    data.ok ? p?.resolve(data.result) : p?.reject(new Error(data.error));
  };
  worker.onerror = (e) => log(`worker error: ${e.message}`);
  return true;
}

function call(cmd, args = {}) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, cmd, args });
  }).then((res) => {
    if (res?.bytes) {
      const key = `${cmd}:${id}`;
      blobs.set(key, res.bytes);
      return { ...res, bytes: undefined, blobKey: key, byteLength: res.bytes.byteLength };
    }
    return res;
  });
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
  return blobs.delete(k);
}

window.bench = {
  ready: true,
  crossOriginIsolated: self.crossOriginIsolated,
  spawn,
  call,
  blobSize,
  blobChunk,
  blobDrop,
};
log(`ready; crossOriginIsolated=${self.crossOriginIsolated}`);
