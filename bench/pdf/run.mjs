#!/usr/bin/env node
// PDF engine benchmark: pdfjs-dist vs PDFium (@embedpdf/pdfium, the app's engine) in a module Web Worker in headless
// Chromium. Results are merged into research/pdf-bench.json (one key per phase). The app's PDFium raster export and
// its WASM heap in the browser are measured by bench/pdf/pdfium/run.mjs.
//
//   node scripts/with-lock.mjs node bench/pdf/run.mjs --phase=extract      # text extraction: speed, memory, quality
//   node scripts/with-lock.mjs node bench/pdf/run.mjs --phase=render       # page rendering to ImageBitmap, LRU memory
//   node scripts/with-lock.mjs node bench/pdf/run.mjs --phase=redact       # PDFium true redaction 1..500 p + verification
//   node scripts/with-lock.mjs node bench/pdf/run.mjs --phase=raster       # pdf.js raster fallback 1..500 p
//   node scripts/with-lock.mjs node bench/pdf/run.mjs --phase=insecure     # pdf-lib "black box" counter-example
//   node scripts/with-lock.mjs node bench/pdf/run.mjs --phase=limits       # synthetic 1000/2000-page and image-heavy PDFs
//   node bench/pdf/run.mjs --list
// Options: --runs=3, --docs=a,b (ids), --engines=pdfium,pdfjs. Env: PDF_PORT (5302), PDF_TMP (scratch dir).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  CORPUS,
  corpusUrl,
  gtOf,
  launch,
  loadResults,
  MB,
  manifest,
  median,
  ProcSampler,
  ROOT,
  r1,
  r3,
  saveResult,
  startVite,
  TMP,
} from "./lib.mjs";
import { findInIndex, noWsIndex, rankByGtText, stripWs } from "./match.js";

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? true];
  }),
);
const RUNS = Number(args.runs ?? 3);
const log = (...a) => console.log(`[pdf ${new Date().toISOString().slice(11, 19)}]`, ...a);
const OUTDIR = resolve(TMP, "out");
mkdirSync(OUTDIR, { recursive: true });

const M = manifest();
const PDFS = M.documents.filter((d) => d.format === "pdf");
const SCALE = PDFS.filter((d) => d.collection === "scale").sort((a, b) => a.pages - b.pages);
const NON_SCALE = PDFS.filter((d) => d.collection !== "scale");
const ENGINES = typeof args.engines === "string" ? args.engines.split(",") : ["pdfium", "pdfjs"];
const pick = (list) => (typeof args.docs === "string" ? list.filter((d) => args.docs.split(",").includes(d.id)) : list);

/** GT mentions with a text layer (no image-only, no metadata), ranked, 0-based pages, with replacement labels. */
function gtMentions(id) {
  const gt = gtOf(id);
  const ms = gt.mentions.filter((m) => m.part !== "image-only" && m.part !== "metadata");
  return rankByGtText(gt, ms).map((m) => ({
    page: m.page - 1,
    text: m.text,
    k: m.k,
    label: `[${m.label}]`,
    part: m.part,
    core: m.core,
    hyph: !!m.hyphenatedInPdf,
  }));
}

async function session(profile, fn) {
  const dir = resolve(TMP, `profile-${profile}`);
  rmSync(dir, { recursive: true, force: true });
  const B = await launch(dir);
  const S = new ProcSampler(dir, 200).start();
  try {
    return await fn(B, S);
  } finally {
    S.stop();
    const errs = B.consoleLines.filter((l) => /error|http 4|http 5|failed/i.test(l));
    if (errs.length) log("console:", errs.slice(0, 8).join("\n"));
    await B.close();
  }
}

async function initEngine(B, name, engine = name) {
  await B.spawn(name);
  return B.call(name, "init", { engine });
}

// ------------------------------------------------------------------------------------------- text quality -------
const norm = (t) => t.replace(/\s+/g, " ").trim();
const PL = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/g;
const count = (s, re) => (s.match(re) ?? []).length;

function quality(id, pages) {
  const gt = gtOf(id);
  const gtPages = gt.plainText.split("\f");
  const imgPages = new Set(gt.mentions.filter((m) => m.part === "image-only").map((m) => m.page - 1));
  const metaTexts = gt.mentions.filter((m) => m.part === "metadata").map((m) => m.text);
  const ms = gt.mentions.filter((m) => m.part !== "image-only" && m.part !== "metadata");
  const pNoWs = pages.map((p) => stripWs(p.text));
  const pWs = pages.map((p) => norm(p.text));
  const docNoWs = pNoWs.join("");
  const res = {
    mentions: ms.length,
    foundWs: 0,
    foundNoWs: 0,
    foundPage: 0,
    hyph: 0,
    hyphFound: 0,
    hf: 0,
    hfFound: 0,
    missingSamples: [],
  };
  for (const m of ms) {
    const p = m.page - 1;
    const nw = stripWs(m.text),
      ws = norm(m.text);
    const fNoWs = docNoWs.includes(nw);
    const fPage = (pNoWs[p] ?? "").includes(nw);
    const fWs = (pWs[p] ?? "").includes(ws);
    res.foundNoWs += fNoWs;
    res.foundPage += fPage;
    res.foundWs += fWs;
    if (m.hyphenatedInPdf) {
      res.hyph++;
      res.hyphFound += fWs;
    }
    if (m.part === "header" || m.part === "footer") {
      res.hf++;
      res.hfFound += fPage;
    }
    if (!fWs && res.missingSamples.length < 8)
      res.missingSamples.push(`p${m.page} ${JSON.stringify(m.text)}${fPage ? " (noWs ok)" : ""}`);
  }
  // reading order: GT lines (>= 20 chars) found in the page text, and share of consecutive found lines in order
  let lines = 0,
    linesFound = 0,
    pairs = 0,
    pairsInOrder = 0;
  const perPageOrder = [];
  gtPages.forEach((gp, p) => {
    if (imgPages.has(p) || !pages[p]) return;
    let prevPos = -1,
      pl = 0,
      pf = 0,
      pp = 0,
      po = 0;
    for (let line of gp.split("\n")) {
      for (const t of metaTexts) line = line.replace(`Author: ${t}`, "");
      const key = stripWs(line);
      if (key.length < 20) continue;
      lines++;
      pl++;
      const pos = pNoWs[p].indexOf(key);
      if (pos < 0) continue;
      linesFound++;
      pf++;
      if (prevPos >= 0) {
        pairs++;
        pp++;
        if (pos > prevPos) {
          pairsInOrder++;
          po++;
        }
      }
      prevPos = pos;
    }
    perPageOrder.push({ page: p + 1, lines: pl, found: pf, inOrder: pp ? r3(po / pp) : null });
  });
  // characters: Polish diacritics vs GT text pages (minus metadata line), ligatures, combining marks
  let gtPl = 0,
    outPl = 0;
  gtPages.forEach((gp, p) => {
    if (imgPages.has(p)) return;
    let g = gp;
    for (const t of metaTexts) g = g.replace(`Author: ${t}`, "");
    gtPl += count(g, PL);
    outPl += count(pages[p]?.text ?? "", PL);
  });
  const all = pages.map((p) => p.text).join("\n");
  const truth = pages.map((_, p) => imgPages.has(p));
  const flagged = pages.map((p) => !!p.needsOcr);
  return {
    covWs: r3(res.foundWs / res.mentions),
    covNoWs: r3(res.foundNoWs / res.mentions),
    covPage: r3(res.foundPage / res.mentions),
    mentions: res.mentions,
    hyphenated: res.hyph ? `${res.hyphFound}/${res.hyph}` : null,
    headerFooter: res.hf ? `${res.hfFound}/${res.hf}` : null,
    orderLinesFound: lines ? r3(linesFound / lines) : null,
    orderInOrder: pairs ? r3(pairsInOrder / pairs) : null,
    perPageOrder: perPageOrder.length <= 6 ? perPageOrder : undefined,
    plDiacritics: { gt: gtPl, out: outPl },
    ligatureChars: count(all, /[ﬀ-ﬆ]/g),
    combiningMarks: count(all, /\p{M}/gu),
    replacementChars: count(all, /�/g),
    ocrPagesTruth: truth.filter(Boolean).length,
    ocrFlagged: flagged.filter(Boolean).length,
    ocrTP: truth.filter((t, i) => t && flagged[i]).length,
    ocrFP: truth.filter((t, i) => !t && flagged[i]).length,
    missingSamples: res.missingSamples,
  };
}

// -------------------------------------------------------------------------------------------- phases -----------
async function extract() {
  const out = {};
  for (const engine of ENGINES) {
    out[engine] = await session(`extract-${engine}`, async (B, S) => {
      const init = await initEngine(B, engine);
      const docs = {};
      const order = [...pick(NON_SCALE), ...pick(SCALE)];
      for (const d of order) {
        const isScale = d.collection === "scale";
        const runs = isScale ? RUNS : 1;
        const rs = [];
        let q = null,
          memAfter = null,
          seg = null;
        for (let r = 0; r < runs; r++) {
          seg = S.segment();
          const op = await B.call(engine, "open", { doc: d.id, url: corpusUrl(d.file) });
          const ex = await B.call(engine, "extract", { doc: d.id, wantText: r === 0, keep: true });
          if (r === 0) {
            q = quality(d.id, ex.pages);
            memAfter = await B.mem();
            if (d.collection === "edge")
              writeFileSync(resolve(OUTDIR, `text-${engine}-${d.id}.txt`), ex.pages.map((p) => p.text).join("\n\f\n"));
          }
          await B.call(engine, "close", { doc: d.id });
          const mem = seg.end();
          const perPage = ex.pages.map((p) => p.ms);
          rs.push({
            openMs: op.openMs,
            extractMs: ex.totalMs,
            msPerPage: median(perPage),
            maxPageMs: Math.max(...perPage),
            chars: ex.chars,
            geomBytes: ex.geomBytes,
            ocrCheckMs: ex.ocrCheckMs,
            wasmHeap: ex.wasmHeap,
            ...mem,
          });
        }
        docs[d.id] = {
          pages: d.pages,
          fileMB: MB(d.bytes),
          runs: rs.length,
          openMs: r1(median(rs.map((x) => x.openMs))),
          extractMs: r1(median(rs.map((x) => x.extractMs))),
          totalMs: r1(median(rs.map((x) => x.openMs + x.extractMs))),
          msPerPage: r3(median(rs.map((x) => x.msPerPage))),
          maxPageMs: r1(median(rs.map((x) => x.maxPageMs))),
          allTotalMs: rs.map((x) => r1(x.openMs + x.extractMs)),
          chars: rs[0].chars,
          geomMB: MB(rs[0].geomBytes),
          ocrCheckMs: r1(rs[0].ocrCheckMs),
          peakRendererMB: Math.max(...rs.map((x) => x.peakRendererMB ?? 0)),
          baseRendererMB: rs[0].baseRendererMB,
          wasmHeapMB: MB(Math.max(...rs.map((x) => x.wasmHeap ?? 0))),
          uasmMB: MB(memAfter?.uasmTotal),
          uasmWorkersMB: MB(memAfter?.uasmWorkers),
          quality: q,
        };
        log(
          engine,
          d.id,
          `${docs[d.id].totalMs} ms`,
          `cov ${q.covWs}/${q.covNoWs}`,
          `order ${q.orderInOrder}`,
          `peak ${docs[d.id].peakRendererMB} MB`,
        );
      }
      // control: the same edge document without de-hyphenation
      const e1 = PDFS.find((x) => x.id === "edge-01-uklad-dwukolumnowy-pl");
      await B.call(engine, "open", { doc: "nodehyph", url: corpusUrl(e1.file) });
      const nd = await B.call(engine, "extract", { doc: "nodehyph", dehyphenate: false });
      await B.call(engine, "close", { doc: "nodehyph" });
      const qn = quality(e1.id, nd.pages);
      return {
        init,
        docs,
        noDehyphenation: { doc: e1.id, covWs: qn.covWs, hyphenated: qn.hyphenated, missingSamples: qn.missingSamples },
      };
    });
  }
  saveResult("extract", { ...out, _meta: { runs: RUNS, at: new Date().toISOString() } });
}

/** Per-mention union rect (user space) from quads. */
const unionRect = (quads) =>
  quads
    .map(quadBounds)
    .reduce((a, r) => [Math.min(a[0], r[0]), Math.min(a[1], r[1]), Math.max(a[2], r[2]), Math.max(a[3], r[3])]);

async function render() {
  const targets = [
    { id: "scale-100p-pdf", pages: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] },
    { id: "inv25-04-termex-mazbud", pages: [0, 1] },
    { id: "edge-03-pdf-tylko-obraz-pl", pages: [0, 1] },
    { id: "edge-01-uklad-dwukolumnowy-pl", pages: [1, 2, 4] },
  ];
  const out = {};
  for (const engine of ENGINES) {
    out[engine] = await session(`render-${engine}`, async (B, S) => {
      await initEngine(B, engine);
      const r = { timing: {}, memory: {} };
      for (const t of targets) {
        const file = PDFS.find((d) => d.id === t.id).file;
        await B.call(engine, "open", { doc: t.id, url: corpusUrl(file) });
        await B.call(engine, "render", { doc: t.id, pages: [t.pages[0]], scale: 1, dpr: 2, keep: 0 }); // warm-up (fonts)
        for (const scale of [1, 1.5, 2]) {
          const runs = [];
          for (let k = 0; k < RUNS; k++) {
            const x = await B.call(engine, "render", { doc: t.id, pages: t.pages, scale, dpr: 2, keep: 0 });
            runs.push(x.pages);
          }
          const per = runs.map((ps) => median(ps.map((p) => p.ms)));
          const px = runs[0][0];
          (r.timing[t.id] ??= {})[`scale${scale}`] = {
            msPerPageMedian: r1(median(per)),
            runs: per.map(r1),
            maxPageMs: r1(Math.max(...runs.flat().map((p) => p.ms))),
            w: px.w,
            h: px.h,
            bitmapMB: MB(px.w * px.h * 4),
          };
        }
        await B.call(engine, "close", { doc: t.id });
        log(engine, t.id, JSON.stringify(r.timing[t.id]));
      }
      // memory: render 40 pages of scale-100p at scale 1.5 (dpr 2), viewer keeps ALL bitmaps vs LRU of 3 (visible +-1)
      const doc = "scale-100p-pdf";
      await B.call(engine, "open", { doc, url: corpusUrl(PDFS.find((d) => d.id === doc).file) });
      for (const [name, keep] of [
        ["lru3", 3],
        ["keepAll", -1],
      ]) {
        await B.page.evaluate(() => window.bench.dropBitmaps());
        await new Promise((res) => setTimeout(res, 1500));
        const seg = S.segment();
        const t0 = Date.now();
        for (let i = 0; i < 40; i++) await B.call(engine, "render", { doc, pages: [i], scale: 1.5, dpr: 2, keep });
        const ms = Date.now() - t0;
        const m = await B.mem();
        const mem = seg.end();
        r.memory[name] = { pages: 40, ms, ...mem, uasmMB: MB(m.uasmTotal), retained: keep < 0 ? 40 : keep };
        log(engine, "memory", name, JSON.stringify(r.memory[name]));
      }
      await B.page.evaluate(() => window.bench.dropBitmaps());
      // own selection layer: hit-test cost on a dense page (kept geometry)
      await B.call(engine, "extract", { doc, pages: [1], wantText: false });
      r.hitTest = await B.call(engine, "hitTestBench", { doc, page: 1, n: 2000 });
      await B.call(engine, "close", { doc });
      if (engine === "pdfjs") {
        // pdf.js TextLayer (DOM) on the main thread, 3 runs on page 2 of the 100-page judgment
        const runs = [];
        for (let k = 0; k < RUNS; k++)
          runs.push(
            await B.page.evaluate(
              (u) => window.bench.textLayerTest(u, 2, 1.5),
              corpusUrl(PDFS.find((d) => d.id === doc).file),
            ),
          );
        r.textLayer = {
          msMedian: r1(median(runs.map((x) => x.ms))),
          spans: runs[0].spans,
          chars: runs[0].chars,
          runs: runs.map((x) => r1(x.ms)),
        };
        log("textLayer", JSON.stringify(r.textLayer), "hitTest", JSON.stringify(r.hitTest));
      }
      return r;
    });
  }
  saveResult("render", { ...out, _meta: { runs: RUNS, dpr: 2, at: new Date().toISOString() } });
}

// ------------------------------------------------------------------------------------------ verification -------
let pdfjsNode = null;
async function pdfjsText(file) {
  pdfjsNode ??= await import("pdfjs-dist/legacy/build/pdf.mjs");
  const data = new Uint8Array(readFileSync(file));
  const doc = await pdfjsNode.getDocument({
    data,
    verbosity: 0,
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
  }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    let s = "";
    for (const it of tc.items) {
      if (!("str" in it)) continue;
      s += it.str + (it.hasEOL ? "\n" : "");
    }
    pages.push(s);
    page.cleanup();
  }
  const info = await doc.getMetadata().catch(() => null);
  await doc.loadingTask.destroy();
  return { text: pages.join("\f"), pages: pages.length, info: info?.info ?? null, xmp: !!info?.metadata };
}
function popplerText(file) {
  return execFileSync("pdftotext", ["-enc", "UTF-8", file, "-"], { encoding: "utf8", maxBuffer: 1 << 30 });
}
function popplerInfo(file) {
  const run = (a) => {
    try {
      return execFileSync("pdfinfo", a, { encoding: "utf8" });
    } catch (e) {
      return String(e.stdout ?? e);
    }
  };
  return run([file]) + "\n" + run(["-meta", file]);
}

/**
 * Leak / preservation check of a redacted file against GT: every mention text (noWs) must not occur more often than
 * it occurs outside mentions in the original; text between mentions (chunks >= 8 chars) must remain.
 */
function verifyText(id, outText, origText, { labels = [] } = {}) {
  const gt = gtOf(id);
  const all = gt.mentions.filter((m) => m.part !== "metadata");
  const ms = all.filter((m) => m.part !== "image-only");
  // GT text with mention spans blanked (expected residual occurrences)
  const pt = gt.plainText;
  let blanked = "";
  let last = 0;
  const spans = [...all].sort((a, b) => a.start - b.start);
  const chunks = [];
  for (const m of spans) {
    blanked += pt.slice(last, m.start) + "\u0001";
    chunks.push(pt.slice(last, m.start));
    last = m.end;
  }
  blanked += pt.slice(last);
  chunks.push(pt.slice(last));
  const B0 = stripWs(blanked);
  const O = stripWs(outText);
  const ORIG = stripWs(origText);
  const occ = (hay, nd) => {
    let n = 0;
    for (let p = hay.indexOf(nd); p >= 0; p = hay.indexOf(nd, p + 1)) n++;
    return n;
  };
  const distinct = [...new Set(ms.map((m) => stripWs(m.text)).filter((t) => t.length >= 3))];
  let leakedTexts = 0,
    leakedOcc = 0;
  const samples = [];
  for (const t of distinct) {
    const expected = occ(B0, t);
    const got = occ(O, t);
    if (got > expected) {
      leakedTexts++;
      leakedOcc += got - expected;
      if (samples.length < 10) samples.push(`${t} (${got}>${expected})`);
    }
  }
  // context: chunks (split further at newlines/tabs) of >= 8 non-ws chars, present in the original extraction
  let cOrig = 0,
    cKept = 0;
  const lost = [];
  for (const c of chunks) {
    for (const piece of c.split(/[\n\t\f]/)) {
      const k = stripWs(piece);
      if (k.length < 8) continue;
      if (!ORIG.includes(k)) continue;
      cOrig++;
      if (O.includes(k)) cKept++;
      else if (lost.length < 6) lost.push(piece.trim().slice(0, 60));
    }
  }
  const labelHits = labels.length ? labels.reduce((s, l) => s + occ(O, stripWs(l)), 0) : null;
  return {
    mentionTexts: distinct.length,
    leakedTexts,
    leakedOcc,
    leakSamples: samples,
    contextChunks: cOrig,
    contextKept: cKept,
    contextKeptRate: cOrig ? r3(cKept / cOrig) : null,
    lostSamples: lost,
    labelHits,
  };
}

async function verifyFile(id, file, origFile, opts) {
  const pj = await pdfjsText(file);
  const pjOrig = await pdfjsText(origFile);
  const pop = popplerText(file);
  const popOrig = popplerText(origFile);
  const info = popplerInfo(file);
  return {
    pdfjs: verifyText(id, pj.text, pjOrig.text, opts),
    poppler: verifyText(id, pop, popOrig, opts),
    metadata: {
      pdfjsInfo: pj.info
        ? Object.fromEntries(
            Object.entries(pj.info).filter(([k]) => !/^(PDFFormatVersion|Is|Language|EncryptFilterName)/.test(k)),
          )
        : null,
      xmp: pj.xmp,
      pdfinfoHasAuthor: /Author:/.test(info),
      pdfinfoMeta: /<x:xmpmeta|<rdf:RDF/.test(info),
    },
    pages: pj.pages,
  };
}

async function redact() {
  const docs = pick([...NON_SCALE, ...SCALE]);
  const res = await session("redact-pdfium", async (B, S) => {
    await initEngine(B, "pdfium");
    const per = {};
    for (const d of docs) {
      const mentions = gtMentions(d.id);
      const isScale = d.collection === "scale";
      const runs = isScale ? RUNS : 1;
      const rs = [];
      let verify = null,
        outBytes = null;
      for (let r = 0; r < runs; r++) {
        const seg = S.segment();
        const op = await B.call("pdfium", "open", { doc: d.id, url: corpusUrl(d.file) });
        const ex = await B.call("pdfium", "extract", { doc: d.id, wantText: false });
        const red = await B.call("pdfium", "redactDoc", {
          doc: d.id,
          mentions,
          style: "label",
          blobKey: `red-${d.id}`,
        });
        const mem = seg.end();
        if (r === 0) {
          const buf = await B.pull(red.blobKey);
          outBytes = buf.length;
          const f = resolve(OUTDIR, `pdfium-${d.id}.pdf`);
          writeFileSync(f, buf);
          if (d.pages <= 200 || args.verifyAll)
            verify = await verifyFile(d.id, f, resolve(CORPUS, d.file), {
              labels: [...new Set(mentions.map((m) => m.label))],
            });
        } else await B.page.evaluate((k) => window.bench.blobDrop(k), red.blobKey);
        await B.call("pdfium", "close", { doc: d.id });
        rs.push({
          openMs: op.openMs,
          extractMs: ex.totalMs,
          redactMs: red.totalMs,
          timings: red.timings,
          located: red.located,
          missing: red.missing,
          scrubbed: red.scrubbed,
          wasmHeap: red.wasmHeap,
          ...mem,
        });
      }
      const t = (k) => r1(median(rs.map((x) => x.timings[k])));
      per[d.id] = {
        pages: d.pages,
        fileMB: MB(d.bytes),
        mentions: mentions.length,
        located: rs[0].located,
        missing: rs[0].missing,
        redactMs: r1(median(rs.map((x) => x.redactMs))),
        allRedactMs: rs.map((x) => r1(x.redactMs)),
        openExtractRedactMs: r1(median(rs.map((x) => x.openMs + x.extractMs + x.redactMs))),
        breakdownMs: { locate: t("locate"), redact: t("redact") },
        outMB: MB(outBytes),
        inMB: MB(d.bytes),
        peakRendererMB: Math.max(...rs.map((x) => x.peakRendererMB ?? 0)),
        wasmHeapMB: MB(Math.max(...rs.map((x) => x.wasmHeap))),
        scrubbed: rs[0].scrubbed,
        verify,
      };
      log(
        "pdfium redact",
        d.id,
        `${per[d.id].redactMs} ms`,
        `out ${per[d.id].outMB} MB`,
        verify
          ? `leak pdfjs ${verify.pdfjs.leakedTexts}/${verify.pdfjs.mentionTexts} poppler ${verify.poppler.leakedTexts} ctx ${verify.poppler.contextKeptRate}`
          : "",
      );
    }
    // style variants on one judgment: black box only, Polish pseudonyms (Unicode replacement text)
    const v = {};
    const d = PDFS.find((x) => x.id === "ck-08-wyrok-z-uzasadnieniem");
    const mentions = gtMentions(d.id);
    const pseudo = ["Żaneta Łęcka", "Grzegorz Ślązak", "Zdzisław Kuźma", "Ewelina Wąsik"];
    const pm = mentions.map((m, i) => ({
      ...m,
      label: m.label === "[PERSON_NAME]" ? pseudo[stripWs(m.text).length % pseudo.length] : m.label,
    }));
    await B.call("pdfium", "open", { doc: d.id, url: corpusUrl(d.file) });
    await B.call("pdfium", "extract", { doc: d.id, wantText: false });
    for (const [name, opt, ms] of [
      ["box", { style: "box" }, mentions],
      ["pseudonym", { style: "pseudonym" }, pm],
      ["label-noscrub", { style: "label", scrub: false }, mentions],
    ]) {
      const red = await B.call("pdfium", "redactDoc", { doc: d.id, mentions: ms, ...opt });
      const buf = await B.pull(red.blobKey);
      const f = resolve(OUTDIR, `pdfium-${d.id}-${name}.pdf`);
      writeFileSync(f, buf);
      const vf = await verifyFile(d.id, f, resolve(CORPUS, d.file), { labels: name === "pseudonym" ? pseudo : [] });
      v[name] = {
        ms: r1(red.totalMs),
        outKB: Math.round(buf.length / 1024),
        leakedTexts: vf.poppler.leakedTexts,
        contextKeptRate: vf.poppler.contextKeptRate,
        replacementHits: vf.poppler.labelHits,
        metadata: vf.metadata,
      };
      log("variant", name, JSON.stringify(v[name]));
    }
    await B.call("pdfium", "close", { doc: d.id });
    // image pixel redaction on the fully image-only PDF (no box drawn: the pixels themselves must change)
    const img = PDFS.find((x) => x.id === "edge-03-pdf-tylko-obraz-pl");
    await B.call("pdfium", "open", { doc: img.id, url: corpusUrl(img.file) });
    const r = await B.call("pdfium", "imageRedactTest", { doc: img.id, page: 0, rect: [100, 500, 300, 560] });
    const buf = await B.pull(r.blobKey);
    writeFileSync(resolve(OUTDIR, "pdfium-imgredact.pdf"), buf);
    const ir = {
      meanLumBefore: r1(r.meanLumBefore),
      meanLumAfterReload: r1(r.meanLumAfterReload),
      applyMs: r1(r.applyMs),
      outKB: Math.round(r.outBytes / 1024),
    };
    await B.call("pdfium", "close", { doc: img.id });
    return { docs: per, variants: v, imageRedaction: ir };
  });
  saveResult("redact", { ...res, _meta: { runs: RUNS, at: new Date().toISOString() } });
}

async function raster() {
  const scaleDocs = pick(SCALE);
  const res = await session("raster", async (B, S) => {
    await initEngine(B, "pdfjs");
    const per = {};
    const configs = [
      { name: "jpeg150", dpi: 150, format: "jpeg", quality: 0.85 },
      { name: "jpeg150q70", dpi: 150, format: "jpeg", quality: 0.7, maxPages: 100 },
      { name: "jpeg200", dpi: 200, format: "jpeg", quality: 0.85, maxPages: 100 },
      { name: "png150", dpi: 150, format: "png", maxPages: 50 },
      { name: "jpeg150+text", dpi: 150, format: "jpeg", quality: 0.85, textLayer: true, maxPages: 100 },
    ];
    for (const d of scaleDocs) {
      const mentions = gtMentions(d.id);
      for (const c of configs) {
        if (c.maxPages && d.pages > c.maxPages) continue;
        const runs = d.pages >= 200 ? 1 : RUNS;
        const rs = [];
        let verify = null,
          outBytes = 0;
        for (let r = 0; r < runs; r++) {
          const seg = S.segment();
          await B.call("pdfjs", "open", { doc: d.id, url: corpusUrl(d.file) });
          const ex = await B.call("pdfjs", "extract", { doc: d.id, wantText: false });
          const red = await B.call("pdfjs", "rasterRedact", { doc: d.id, mentions, ...c });
          const mem = seg.end();
          if (r === 0) {
            const buf = await B.pull(red.blobKey);
            outBytes = buf.length;
            if (d.pages <= 25 || c.textLayer) {
              const f = resolve(OUTDIR, `raster-${c.name}-${d.id}.pdf`);
              writeFileSync(f, buf);
              if (d.pages <= 50)
                verify = await verifyFile(d.id, f, resolve(CORPUS, d.file), {
                  labels: [...new Set(mentions.map((m) => m.label))],
                });
            }
          } else await B.page.evaluate((k) => window.bench.blobDrop(k), red.blobKey);
          await B.call("pdfjs", "close", { doc: d.id });
          rs.push({ extractMs: ex.totalMs, ms: red.totalMs, timings: red.timings, ...mem });
        }
        const t = (k) => r1(median(rs.map((x) => x.timings[k])));
        (per[d.id] ??= { pages: d.pages })[c.name] = {
          ms: r1(median(rs.map((x) => x.ms))),
          all: rs.map((x) => r1(x.ms)),
          msPerPage: r1(median(rs.map((x) => x.ms)) / d.pages),
          breakdownMs: {
            render: t("render"),
            paint: t("paint"),
            encode: t("encode"),
            embed: t("embed"),
            text: t("text"),
            save: t("save"),
          },
          outMB: MB(outBytes),
          kbPerPage: Math.round(outBytes / 1024 / d.pages),
          peakRendererMB: Math.max(...rs.map((x) => x.peakRendererMB ?? 0)),
          verify: verify
            ? {
                pdfjsLeaked: verify.pdfjs.leakedTexts,
                popplerLeaked: verify.poppler.leakedTexts,
                contextKeptRate: verify.poppler.contextKeptRate,
                labelHits: verify.poppler.labelHits,
                mentionTexts: verify.poppler.mentionTexts,
              }
            : null,
        };
        log("raster", d.id, c.name, JSON.stringify(per[d.id][c.name]).slice(0, 300));
      }
    }
    return per;
  });
  // merge with earlier (subset) runs so the phase can be split across several locked runs
  const prev = loadResults().raster?.docs ?? {};
  saveResult("raster", { docs: { ...prev, ...res }, _meta: { runs: RUNS, at: new Date().toISOString() } });
}

async function insecure() {
  const ids = ["ck-08-wyrok-z-uzasadnieniem", "inv25-04-termex-mazbud", "edge-04-service-agreement-pdfkit-en"];
  const res = await session("insecure", async (B) => {
    await initEngine(B, "pdfjs");
    const per = {};
    for (const id of ids) {
      const d = PDFS.find((x) => x.id === id);
      const mentions = gtMentions(id);
      await B.call("pdfjs", "open", { doc: id, url: corpusUrl(d.file) });
      await B.call("pdfjs", "extract", { doc: id, wantText: false });
      const r = await B.call("pdfjs", "insecureBoxes", { doc: id, mentions });
      const buf = await B.pull(r.blobKey);
      const f = resolve(OUTDIR, `insecure-${id}.pdf`);
      writeFileSync(f, buf);
      const vf = await verifyFile(id, f, resolve(CORPUS, d.file));
      per[id] = {
        boxes: r.boxes,
        ms: r1(r.ms),
        mentionTexts: vf.poppler.mentionTexts,
        popplerLeakedTexts: vf.poppler.leakedTexts,
        pdfjsLeakedTexts: vf.pdfjs.leakedTexts,
        metadata: vf.metadata,
      };
      log("insecure", id, JSON.stringify(per[id]));
      await B.call("pdfjs", "close", { doc: id });
    }
    return per;
  });
  saveResult("insecure", { ...res, _meta: { at: new Date().toISOString() } });
}

/**
 * Builds synthetic big inputs with PDFium in Node (test inputs only): N×500 pages, and an image-heavy scan. The scan
 * pages are stored losslessly (Node has no JPEG encoder).
 */
async function buildLimitInputs() {
  const E = await import("../../src/core/pdf/pdfium/index.ts");
  const pdfium = await E.createPdfium(readFileSync(resolve(ROOT, "node_modules/@embedpdf/pdfium/dist/pdfium.wasm")), {
    fallbackFont: new Uint8Array(readFileSync(resolve(ROOT, "src/assets/fonts/LiberationSans-Regular.ttf"))),
  });
  const dir = resolve(TMP, "limits");
  mkdirSync(dir, { recursive: true });
  const srcBytes = new Uint8Array(readFileSync(resolve(CORPUS, "pdf/scale-500p-pdf.pdf")));
  const files = {};
  for (const n of [1000, 2000]) {
    const f = resolve(dir, `text-${n}p.pdf`);
    if (!existsSync(f)) {
      E.withDocument(pdfium, srcBytes, (src) => {
        const out = E.PdfDoc.create(pdfium);
        try {
          for (let k = 0; k < n / 500; k++) pdfium.m.FPDF_ImportPages(out.handle, src.handle, "", k * 500);
          writeFileSync(f, out.save());
        } finally {
          out.close();
        }
      });
    }
    files[`text-${n}p`] = f;
  }
  // image-heavy: 100 pages, each a 150-dpi colour image of a rendered text page (like a phone/scanner capture)
  const f = resolve(dir, "scan-100p.pdf");
  if (!existsSync(f)) {
    const first = E.withDocument(pdfium, srcBytes, (src) => {
      const out = E.PdfDoc.create(pdfium);
      try {
        pdfium.m.FPDF_ImportPages(out.handle, src.handle, "1-100", 0);
        return out.save();
      } finally {
        out.close();
      }
    });
    const doc = E.PdfDoc.open(pdfium, first);
    try {
      writeFileSync(f, await E.buildRasterDocument(pdfium, doc, { dpi: 150 }));
    } finally {
      doc.close();
    }
  }
  files["scan-100p"] = f;
  return files;
}

async function limits() {
  const files = await buildLimitInputs();
  for (const [k, f] of Object.entries(files)) log("limit input", k, `${MB(statSync(f).size)} MB`);
  // serve the synthetic inputs through Vite /@fs
  const url = (f) => `/@fs${f}`;
  const out = {};
  for (const engine of ENGINES) {
    out[engine] = await session(`limits-${engine}`, async (B, S) => {
      await initEngine(B, engine);
      const r = {};
      for (const [k, f] of Object.entries(files)) {
        const seg = S.segment();
        const op = await B.call(engine, "open", { doc: k, url: url(f) });
        const ex = await B.call(engine, "extract", { doc: k, wantText: false });
        const rd = await B.call(engine, "render", { doc: k, pages: [0, 1, 2], scale: 1.5, dpr: 2, keep: 0 });
        const m = await B.mem();
        let red = null;
        if (engine === "pdfium" && k.startsWith("text")) {
          // redaction cost at this size: the 500p GT mentions repeated (page i -> GT page i % 500)
          const base = gtMentions("scale-500p-pdf");
          const n = op.pages;
          const mentions = [];
          for (let p0 = 0; p0 < n; p0 += 500)
            for (const mm of base) if (mm.page + p0 < n) mentions.push({ ...mm, page: mm.page + p0 });
          const x = await B.call(engine, "redactDoc", { doc: k, mentions, style: "label" });
          await B.page.evaluate((kk) => window.bench.blobDrop(kk), x.blobKey);
          red = {
            ms: r1(x.totalMs),
            breakdownMs: Object.fromEntries(Object.entries(x.timings).map(([a, b]) => [a, r1(b)])),
            outMB: MB(x.byteLength),
            located: x.located,
            missing: x.missing,
          };
        }
        if (engine === "pdfjs" && k === "scan-100p") {
          const x = await B.call(engine, "rasterRedact", {
            doc: k,
            mentions: [],
            dpi: 150,
            format: "jpeg",
            quality: 0.85,
          });
          await B.page.evaluate((kk) => window.bench.blobDrop(kk), x.blobKey);
          red = { rasterMs: r1(x.totalMs), outMB: MB(x.byteLength) };
        }
        await B.call(engine, "close", { doc: k });
        const mem = seg.end();
        r[k] = {
          fileMB: MB(statSync(f).size),
          pages: op.pages,
          openMs: r1(op.openMs),
          extractMs: r1(ex.totalMs),
          msPerPage: r3(ex.totalMs / op.pages),
          ocrFlagged: ex.pages.filter((p) => p.needsOcr).length,
          ocrCheckMs: r1(ex.ocrCheckMs),
          geomMB: MB(ex.geomBytes),
          renderMsPerPage: r1(median(rd.pages.map((p) => p.ms))),
          wasmHeapMB: MB(ex.wasmHeap),
          uasmMB: MB(m.uasmTotal),
          ...mem,
          redact: red,
        };
        log(engine, k, JSON.stringify(r[k]));
      }
      return r;
    });
  }
  saveResult("limits", { ...out, _meta: { at: new Date().toISOString() } });
}

const PHASES = { extract, render, redact, raster, insecure, limits };
if (args.list) {
  console.log(Object.keys(PHASES).join("\n"));
  process.exit(0);
}
const phases = typeof args.phase === "string" ? args.phase.split(",") : Object.keys(PHASES);
const vite = await startVite();
try {
  for (const p of phases) {
    log(`=== phase ${p}`);
    const t0 = Date.now();
    await PHASES[p]();
    log(`=== phase ${p} done in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
} finally {
  vite.stop();
}
