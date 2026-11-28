// Page side of the inference bench: spawns workers, relays commands from Playwright, keeps captured logits
// (they never leave the page) and computes agreement metrics.
const workers = new Map();
const pending = new Map();
let seq = 0;
const logEl = document.getElementById("log");
const log = (s) => {
  logEl.textContent += "\n" + s;
};

/** name -> { key: Float32Array } captured logits (real rows of each window). */
const store = new Map();
/** Memory samples taken on worker ticks. */
const ticks = [];

function spawn(name, kind = "bench") {
  kill(name);
  const w =
    kind === "ref"
      ? new Worker(new URL("./ref-worker.js", import.meta.url), { type: "module" })
      : new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  w.onmessage = async ({ data }) => {
    if (data.type === "tick") {
      // Node samples process RSS / footprint synchronously with the tick (exposed function), then we ack.
      const extra = window.__nodeSample
        ? await window.__nodeSample({ worker: name, i: data.i, wasmHeapBytes: data.wasmHeapBytes })
        : null;
      ticks.push({
        worker: name,
        i: data.i,
        t: performance.now(),
        wasmHeapBytes: data.wasmHeapBytes,
        ...(extra ?? {}),
      });
      w.postMessage({ type: "ack" });
      return;
    }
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

function call(name, cmd, args, { storeAs } = {}) {
  const w = workers.get(name);
  if (!w) return Promise.reject(new Error(`no worker ${name}`));
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, cmd, args });
  }).then((res) => {
    if (res && res.logits) {
      if (storeAs) store.set(storeAs, res.logits);
      res = { ...res, logits: undefined, logitWindows: Object.keys(res.logits).length };
    }
    return res;
  });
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

/** Logit agreement between two captured stores over common window keys. */
function compareLogits(a, b, numLabels = 75) {
  const A = store.get(a),
    B = store.get(b);
  if (!A || !B) throw new Error(`missing store ${a} or ${b}`);
  let n = 0,
    sum = 0,
    max = 0,
    rows = 0,
    argAgree = 0,
    windows = 0,
    missing = 0;
  for (const [k, x] of Object.entries(A)) {
    const y = B[k];
    if (!y) {
      missing++;
      continue;
    }
    if (y.length !== x.length) throw new Error(`length mismatch ${k}: ${x.length} vs ${y.length}`);
    windows++;
    for (let r = 0; r < x.length; r += numLabels) {
      let ax = 0,
        ay = 0;
      for (let c = 0; c < numLabels; c++) {
        const d = Math.abs(x[r + c] - y[r + c]);
        sum += d;
        n++;
        if (d > max) max = d;
        if (x[r + c] > x[r + ax]) ax = c;
        if (y[r + c] > y[r + ay]) ay = c;
      }
      rows++;
      if (ax === ay) argAgree++;
    }
  }
  return {
    windows,
    missing,
    rows,
    maxAbs: max,
    meanAbs: n ? sum / n : 0,
    tokenArgmaxAgree: rows ? argAgree / rows : 0,
  };
}

/** Span agreement: exact (start, end, label) matches. spansX: [{id, spans: [[s,e,label,score?]]}] */
function compareSpans(ref, cmp, maxDiffs = 12) {
  const R = new Map(ref.map((d) => [d.id, d.spans]));
  let nRef = 0,
    nCmp = 0,
    matched = 0,
    docs = 0,
    identical = 0,
    boundaryOnly = 0;
  const diffs = [];
  for (const d of cmp) {
    const rs = R.get(d.id);
    if (!rs) continue;
    docs++;
    const key = (s) => `${s[0]}:${s[1]}:${s[2]}`;
    const rset = new Set(rs.map(key)),
      cset = new Set(d.spans.map(key));
    let m = 0;
    for (const k of cset) if (rset.has(k)) m++;
    nRef += rset.size;
    nCmp += cset.size;
    matched += m;
    if (m === rset.size && m === cset.size) identical++;
    else {
      // overlap-with-same-label counts as a boundary-only difference
      const onlyR = rs.filter((s) => !cset.has(key(s))),
        onlyC = d.spans.filter((s) => !rset.has(key(s)));
      for (const s of onlyC) if (onlyR.some((r) => r[2] === s[2] && r[0] < s[1] && s[0] < r[1])) boundaryOnly++;
      if (diffs.length < maxDiffs) diffs.push({ id: d.id, onlyRef: onlyR.slice(0, 4), onlyCmp: onlyC.slice(0, 4) });
    }
  }
  return {
    docs,
    identicalDocs: identical,
    refSpans: nRef,
    cmpSpans: nCmp,
    matched,
    spanF1: nRef + nCmp ? (2 * matched) / (nRef + nCmp) : 1,
    recallOfRef: nRef ? matched / nRef : 1,
    boundaryOnly,
    diffs,
  };
}

/** Store <-> base64 (to persist captured logits between locked runs). */
function exportStore(name) {
  const S = store.get(name);
  if (!S) return null;
  const out = {};
  for (const [k, v] of Object.entries(S)) {
    const u8 = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    let bin = "";
    for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    out[k] = btoa(bin);
  }
  return out;
}
function importStore(name, obj) {
  const S = {};
  for (const [k, b64] of Object.entries(obj)) {
    const bin = atob(b64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    S[k] = new Float32Array(u8.buffer);
  }
  store.set(name, S);
  return Object.keys(S).length;
}

function clearStore(name) {
  name ? store.delete(name) : store.clear();
  return true;
}
function takeTicks() {
  return ticks.splice(0);
}

window.bench = {
  spawn,
  kill,
  call,
  mem,
  compareLogits,
  compareSpans,
  clearStore,
  takeTicks,
  log,
  exportStore,
  importStore,
  storeKeys: () => [...store.keys()],
  ready: true,
};
log(`ready; crossOriginIsolated=${self.crossOriginIsolated}`);
