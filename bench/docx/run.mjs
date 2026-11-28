#!/usr/bin/env node
// DOCX pipeline benchmark + research harness. Results are merged into research/docx.json.
//
//   node bench/docx/run.mjs --list
//   node bench/docx/run.mjs --phase=apis            # Web Worker API availability (DOMParser etc.)    [no lock]
//   node bench/docx/run.mjs --phase=coverage        # GT coverage per part: ours vs mammoth vs regex vs DOM [no lock]
//   node bench/docx/run.mjs --phase=fuzz            # invariant fuzzing on corpus + 252 Word templates    [no lock]
//   node bench/docx/run.mjs --phase=validators      # rewrite outputs vs python-docx/lxml, pandoc, textutil, mammoth [no lock]
//   node scripts/with-lock.mjs node bench/docx/run.mjs --phase=node-perf     [--variants=lean-0050p,...]
//   node scripts/with-lock.mjs node bench/docx/run.mjs --phase=browser-perf  [--variants=...]
//   node scripts/with-lock.mjs node bench/docx/run.mjs --phase=viewer        [--sizes=0050,0200,0500]
//   node bench/docx/run.mjs                         # everything; timed phases take the lock themselves
//
// Prerequisites: corpus (node scripts/corpus/generate.mjs) and stress variants (node bench/docx/make-variants.mjs).
// Env: DOCX_PORT (5303), DOCX_TMP (scratch dir), DOCX_VENV (python venv with python-docx + lxml).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createJiti } from "jiti";
import { launch, MB, median, ROOT, RssSampler, r1, startVite, TMP, VARIANTS } from "./lib.mjs";

const OUT_JSON = resolve(ROOT, "research/docx.json");
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? true];
  }),
);
const log = (...a) => console.log(`[docx ${new Date().toISOString().slice(11, 19)}]`, ...a);
const jiti = createJiti(import.meta.url);

const PHASES = {
  apis: {
    lock: false,
    fn: phaseApis,
    about: "Web Worker / main thread API availability (DOMParser, DecompressionStream...)",
  },
  coverage: {
    lock: false,
    fn: phaseCoverage,
    about: "GT coverage per part type: ours vs mammoth vs regex strip-tags vs DOM (xmldom)",
  },
  fuzz: {
    lock: false,
    fn: phaseFuzz,
    about: "invariant fuzzing (offset map, identity rewrite, random replacements) on corpus + Word templates",
  },
  validators: {
    lock: false,
    fn: phaseValidators,
    about: "rewrite every corpus DOCX + fixtures, check with python-docx/lxml, pandoc, textutil, mammoth",
  },
  "node-perf": {
    lock: true,
    fn: phaseNodePerf,
    about: "Node: extract/rewrite/mammoth/xmldom times + peak RSS per stress variant (fresh process each)",
  },
  "browser-perf": {
    lock: true,
    fn: phaseBrowserPerf,
    about: "Chromium worker: extract/rewrite/scan/xmldom times, main-thread DOMParser, renderer RSS",
  },
  viewer: { lock: true, fn: phaseViewer, about: "React viewer render: full DOM vs virtualized, 50..2000 pages" },
  "node-rewrite": {
    lock: true,
    fn: phaseNodeRewrite,
    about: "Node: rewrite only (open + edit + zip) with precomputed GT replacements, peak RSS",
  },
};

function loadResults() {
  try {
    return JSON.parse(readFileSync(OUT_JSON, "utf8"));
  } catch {
    return {};
  }
}
function saveResult(key, value) {
  const all = loadResults();
  all[key] = { ...value, measuredAt: new Date().toISOString() };
  mkdirSync(resolve(ROOT, "research"), { recursive: true });
  writeFileSync(OUT_JSON, JSON.stringify(all, null, 1));
}
const variantsMeta = () => JSON.parse(readFileSync(resolve(VARIANTS, "variants.json"), "utf8"));
const manifest = () => JSON.parse(readFileSync(resolve(ROOT, "tests/corpus/out/manifest.json"), "utf8"));

// ---------------------------------------------------------------------------------------------------------------
async function phaseApis() {
  const vite = await startVite();
  try {
    const B = await launch({ profile: "apis" });
    try {
      const res = await B.page.evaluate(() => window.bench.apis());
      res.crossOriginIsolated = await B.page.evaluate(() => window.bench.crossOriginIsolated);
      log(JSON.stringify(res));
      saveResult("apis", res);
    } finally {
      await B.close();
    }
  } finally {
    vite.stop();
  }
}

// ---------------------------------------------------------------------------------------------------------------
async function phaseCoverage() {
  const { openDocx } = await jiti.import(resolve(ROOT, "src/core/docx/extract.ts"));
  const H = await jiti.import(resolve(ROOT, "tests/unit/docx-gt.ts"));
  const mammoth = (await import("mammoth")).default;
  const { DOMParser } = await import("@xmldom/xmldom");
  const { unzipSync, strFromU8 } = await import("fflate");
  const decode = (s) =>
    s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_m, e) =>
      e === "amp"
        ? "&"
        : e === "lt"
          ? "<"
          : e === "gt"
            ? ">"
            : e === "quot"
              ? '"'
              : e === "apos"
                ? "'"
                : String.fromCodePoint(
                    e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10),
                  ),
    );
  const storyParts = (files) =>
    Object.keys(files)
      .filter((n) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/.test(n))
      .sort();
  const approaches = {
    ours: async (bytes) => (await openDocx(bytes)).extraction.text,
    mammoth: async (bytes) => (await mammoth.extractRawText({ buffer: Buffer.from(bytes) })).value,
    "regex-body": async (bytes) => {
      const f = unzipSync(bytes, { filter: (x) => x.name === "word/document.xml" });
      return decode(
        strFromU8(f["word/document.xml"])
          .replace(/<\/w:p>/g, "\n")
          .replace(/<w:tab\/>/g, "\t")
          .replace(/<[^>]+>/g, ""),
      );
    },
    "regex-all-parts": async (bytes) => {
      const f = unzipSync(bytes);
      const parts = [...storyParts(f), "docProps/core.xml"].filter((n) => f[n]);
      return parts
        .map((n) =>
          decode(
            strFromU8(f[n])
              .replace(/<\/w:p>/g, "\n")
              .replace(/<\/[a-z]+:[A-Za-z]+>/g, (m) => (n.startsWith("docProps") ? "\n" : m))
              .replace(/<w:tab\/>/g, "\t")
              .replace(/<[^>]+>/g, ""),
          ),
        )
        .join("\n\n");
    },
    "dom-all-parts": async (bytes) => {
      // what a DOMParser-based extractor typically does: w:t + w:delText per paragraph, all story parts
      const f = unzipSync(bytes);
      const out = [];
      for (const n of storyParts(f)) {
        const dom = new DOMParser().parseFromString(strFromU8(f[n]), "application/xml");
        const ps = dom.getElementsByTagName("w:p");
        for (let i = 0; i < ps.length; i++) {
          const ts = ps[i].getElementsByTagName("*");
          let line = "";
          for (let k = 0; k < ts.length; k++)
            if (ts[k].nodeName === "w:t" || ts[k].nodeName === "w:delText") line += ts[k].textContent;
          out.push(line);
        }
      }
      return out.join("\n");
    },
  };
  const docs = manifest().documents.filter((d) => d.format === "docx");
  const agg = {};
  const perDoc = [];
  const dups = {};
  for (const d of docs) {
    const bytes = new Uint8Array(readFileSync(resolve(ROOT, "tests/corpus/out", d.file)));
    const gt = JSON.parse(readFileSync(resolve(ROOT, "tests/corpus/out", d.gt), "utf8"));
    const row = { id: d.id };
    for (const [name, fn] of Object.entries(approaches)) {
      const text = await fn(bytes);
      const { rows, duplicated } = H.coverageByPart(text, gt);
      let present = 0,
        all = 0,
        n = 0;
      for (const r of rows) {
        const a = ((agg[name] ??= {})[r.part] ??= { mentions: 0, present: 0, allOccurrences: 0 });
        a.mentions += r.mentions;
        a.present += r.present;
        a.allOccurrences += r.allOccurrences;
        present += r.present;
        all += r.allOccurrences;
        n += r.mentions;
      }
      dups[name] = (dups[name] ?? 0) + duplicated.length;
      row[name] = { present: r1((100 * present) / n), all: r1((100 * all) / n) };
    }
    perDoc.push(row);
  }
  const summary = {};
  for (const [name, parts] of Object.entries(agg)) {
    let m = 0,
      p = 0,
      a = 0;
    summary[name] = { parts: {} };
    for (const [part, x] of Object.entries(parts)) {
      summary[name].parts[part] = {
        mentions: x.mentions,
        presentPct: r1((100 * x.present) / x.mentions),
        allOccurrencesPct: r1((100 * x.allOccurrences) / x.mentions),
      };
      m += x.mentions;
      p += x.present;
      a += x.allOccurrences;
    }
    summary[name].total = {
      mentions: m,
      presentPct: r1((100 * p) / m),
      allOccurrencesPct: r1((100 * a) / m),
      duplicatedForms: dups[name],
    };
  }
  for (const [name, s] of Object.entries(summary))
    log(
      name.padEnd(16),
      JSON.stringify(s.total),
      Object.entries(s.parts)
        .map(([k, v]) => `${k}:${v.presentPct}/${v.allOccurrencesPct}`)
        .join(" "),
    );
  saveResult("coverage", {
    docs: docs.length,
    summary,
    perDoc,
    note: "presentPct = mention form occurs at least once; allOccurrencesPct = extracted text has >= as many occurrences of the form as GT mentions (stricter). Metadata lines are deduplicated by our extractor, so 'all' undercounts metadata for 'ours' by design.",
  });
}

// ---------------------------------------------------------------------------------------------------------------
async function phaseFuzz() {
  const out = {};
  for (const [name, flag] of [
    ["corpus", "--corpus"],
    ["wordTemplates", "--word-templates"],
  ]) {
    const json = resolve(TMP, `fuzz-${name}.json`);
    const t0 = Date.now();
    const r = spawnSync("node", [resolve(ROOT, "bench/docx/fuzz.mjs"), flag, `--json=${json}`], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 64 << 20,
    });
    const res = JSON.parse(readFileSync(json, "utf8"));
    out[name] = {
      ...res.summary,
      wallMs: Date.now() - t0,
      failed: res.results.filter((x) => !x.ok).map((x) => ({ file: x.file, problems: x.problems })),
    };
    log(name, JSON.stringify(out[name]).slice(0, 400));
    if (r.status !== 0) log("fuzz exit", r.status, r.stdout.slice(-2000));
  }
  saveResult("fuzz", out);
}

// ---------------------------------------------------------------------------------------------------------------
async function phaseValidators() {
  const { openDocx } = await jiti.import(resolve(ROOT, "src/core/docx/extract.ts"));
  const { rewriteDocx } = await jiti.import(resolve(ROOT, "src/core/docx/rewrite.ts"));
  const { validateDocxPackage } = await jiti.import(resolve(ROOT, "src/core/docx/validate.ts"));
  const { buildTortureDocx } = await jiti.import(resolve(ROOT, "tests/unit/docx-fixtures.ts"));
  const H = await jiti.import(resolve(ROOT, "tests/unit/docx-gt.ts"));
  const mammoth = (await import("mammoth")).default;
  const dir = resolve(TMP, "validated");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const venvPy = process.env.DOCX_VENV ? resolve(process.env.DOCX_VENV, "bin/python") : resolve(TMP, "venv/bin/python");
  const cases = [];
  for (const d of manifest().documents.filter((x) => x.format === "docx")) {
    const gt = JSON.parse(readFileSync(resolve(ROOT, "tests/corpus/out", d.gt), "utf8"));
    cases.push({
      id: d.id,
      bytes: new Uint8Array(readFileSync(resolve(ROOT, "tests/corpus/out", d.file))),
      mentions: gt.mentions,
      core: gt.mentions.filter((m) => m.core).map((m) => m.text),
    });
  }
  const fx = buildTortureDocx();
  const fxm = fx.pii.map((p, i) => ({
    entityId: `X${i}`,
    label: p.label,
    text: p.text,
    part: p.story,
    start: 0,
    end: 0,
    core: true,
  }));
  cases.push({ id: "fixture-torture", bytes: fx.bytes, mentions: fxm, core: fx.mustVanish });
  const variantsOpts = [
    ["default", {}],
    ["accept+nocomments", { acceptRevisions: true, removeComments: true }],
  ];
  const rows = [];
  for (const c of cases) {
    for (const [vname, opts] of variantsOpts) {
      if (vname !== "default" && !/edge|fixture|ck-04/.test(c.id)) continue;
      const doc = await openDocx(c.bytes);
      const reps = H.gtReplacements(doc.extraction.text, c.mentions);
      const res = await rewriteDocx(doc, reps, opts);
      const file = resolve(dir, `${c.id}.${vname}.docx`);
      writeFileSync(file, res.bytes);
      const doc2 = await openDocx(res.bytes);
      const { raw, stripped } = H.residueTexts(doc2.parts);
      const residue = [...new Set(c.core)].filter(
        (s) =>
          H.countForms(doc2.extraction.text, [s]).size ||
          (c.id === "fixture-torture"
            ? raw.includes(s) || stripped.includes(s)
            : H.countForms(raw, [s]).size || H.countForms(stripped, [s]).size),
      );
      const mt = (await mammoth.extractRawText({ buffer: Buffer.from(res.bytes) })).value;
      const mammothResidue = [...new Set(c.core)].filter((s) => H.countForms(mt, [s]).size);
      rows.push({
        id: c.id,
        variant: vname,
        file,
        replacements: reps.length,
        skipped: res.skipped.length,
        packageProblems: await validateDocxPackage(res.bytes),
        residue,
        mammothResidue,
        partsChanged: res.partsChanged.length,
        partsRemoved: res.partsRemoved,
      });
    }
  }
  // external validators (one process each for the whole set)
  const py = spawnSync(
    venvPy,
    [
      "-I",
      "-c",
      `
import sys, json, zipfile, docx
from lxml import etree
out = {}
for f in sys.argv[1:]:
    r = {"lxml": True, "docx": True, "err": None}
    try:
        z = zipfile.ZipFile(f)
        bad = z.testzip()
        if bad: raise Exception("bad crc " + bad)
        for n in z.namelist():
            if n.endswith(".xml") or n.endswith(".rels"): etree.fromstring(z.read(n))
    except Exception as e:
        r["lxml"] = False; r["err"] = str(e)[:200]
    try:
        d = docx.Document(f)
        _ = [p.text for p in d.paragraphs]; _ = [c.text for t in d.tables for row in t.rows for c in row.cells]
        for s in d.sections: _ = [p.text for p in s.header.paragraphs] + [p.text for p in s.footer.paragraphs]
        _ = d.core_properties.author
    except Exception as e:
        r["docx"] = False; r["err"] = str(e)[:200]
    out[f] = r
print(json.dumps(out))
`,
      ...rows.map((r) => r.file),
    ],
    { encoding: "utf8", maxBuffer: 64 << 20 },
  );
  const pyRes = py.status === 0 ? JSON.parse(py.stdout) : {};
  if (py.status !== 0) log("python failed", py.stderr.slice(0, 500));
  for (const r of rows) {
    r.lxmlAndCrc = pyRes[r.file]?.lxml ?? null;
    r.pythonDocx = pyRes[r.file]?.docx ?? null;
    if (pyRes[r.file]?.err) r.pythonError = pyRes[r.file].err;
    const pd = spawnSync("pandoc", ["-f", "docx", "-t", "plain", r.file], { encoding: "utf8" });
    r.pandoc = pd.status === 0;
    const tu = spawnSync("textutil", ["-convert", "txt", "-stdout", r.file], { encoding: "utf8" });
    r.textutil = tu.status === 0 && tu.stdout.length > 0;
    r.file = r.file.replace(TMP, "$TMP");
  }
  const ok = rows.filter(
    (r) =>
      !r.packageProblems.length &&
      !r.residue.length &&
      !r.mammothResidue.length &&
      r.lxmlAndCrc &&
      r.pythonDocx &&
      r.pandoc &&
      r.textutil,
  ).length;
  log(`validators: ${ok}/${rows.length} outputs pass every check`);
  for (const r of rows.filter(
    (r) =>
      !(
        r.packageProblems.length === 0 &&
        !r.residue.length &&
        !r.mammothResidue.length &&
        r.lxmlAndCrc &&
        r.pythonDocx &&
        r.pandoc &&
        r.textutil
      ),
  ))
    log("FAIL", JSON.stringify(r));
  saveResult("validators", { outputs: rows.length, passAll: ok, rows });
}

// ---------------------------------------------------------------------------------------------------------------
function child(file, op, gt, runs, env = {}) {
  const r = spawnSync(
    "node",
    [
      "--expose-gc",
      "--max-old-space-size=8192",
      resolve(ROOT, "bench/docx/node-child.mjs"),
      file,
      op,
      gt ?? "",
      String(runs),
    ],
    { cwd: ROOT, encoding: "utf8", env: { ...process.env, ...env }, maxBuffer: 64 << 20, timeout: 600000 },
  );
  const line = r.stdout.trim().split("\n").pop();
  try {
    return JSON.parse(line);
  } catch {
    return { op, error: (r.stderr || r.stdout).slice(-600) };
  }
}

async function phaseNodePerf() {
  const meta = variantsMeta();
  const want = typeof args.variants === "string" ? args.variants.split(",") : meta.map((m) => m.id);
  const prev = loadResults()["node-perf"]?.rows ?? [];
  const rows = prev.filter((r) => !want.includes(r.id));
  for (const v of meta.filter((m) => want.includes(m.id))) {
    const file = resolve(VARIANTS, `${v.id}.docx`);
    const gt = resolve(ROOT, "tests/corpus/out/gt", `${v.gt}.json`);
    const big = v.pages >= 1000 || (v.kind === "word" && v.pages >= 500);
    const row = { id: v.id, pages: v.pages, kind: v.kind, zipMB: MB(v.bytes), xmlMB: MB(v.xmlBytes) };
    const ex = child(file, "extract", null, big ? 3 : 5);
    row.extract = ex.error
      ? { error: ex.error }
      : {
          medianMs: r1(median(ex.runs)),
          runs: ex.runs.map(r1),
          peakDeltaMB: ex.peakDeltaMB,
          retainedHeapMB: ex.retainedHeapMB,
          chars: ex.info.chars,
          segments: ex.info.segments,
          paragraphs: ex.info.paragraphs,
        };
    const exF = child(file, "extract", null, 3, { INFLATER: "fflate" });
    row.extractFflate = exF.error ? { error: exF.error } : { medianMs: r1(median(exF.runs)) };
    const rw = child(file, "rewrite", gt, 3);
    row.rewrite = rw.error
      ? { error: rw.error }
      : {
          medianMs: r1(median(rw.runs)),
          runs: rw.runs.map(r1),
          peakDeltaMB: rw.peakDeltaMB,
          replacements: rw.info.replacements,
          outMB: MB(rw.info.outBytes),
          lastBreakdown: {
            openMs: r1(rw.info.openMs),
            matchMs: r1(rw.info.matchMs),
            editMs: r1(rw.info.editMs),
            zipMs: r1(rw.info.zipMs),
          },
        };
    if (v.pages <= 500) {
      const mm = child(file, "mammoth", null, 3);
      row.mammoth = mm.error
        ? { error: mm.error.slice(-200) }
        : { medianMs: r1(median(mm.runs)), peakDeltaMB: mm.peakDeltaMB, chars: mm.info.chars };
      const xd = child(file, "xmldom", null, 3);
      row.xmldom = xd.error
        ? { error: xd.error.slice(-200) }
        : { medianMs: r1(median(xd.runs)), peakDeltaMB: xd.peakDeltaMB, retainedHeapMB: xd.retainedHeapMB };
    }
    log(v.id, JSON.stringify(row));
    rows.push(row);
    saveResult("node-perf", { rows, node: process.version });
  }
}

async function phaseNodeRewrite() {
  const { openDocx } = await jiti.import(resolve(ROOT, "src/core/docx/extract.ts"));
  const H = await jiti.import(resolve(ROOT, "tests/unit/docx-gt.ts"));
  const meta = variantsMeta();
  const want = typeof args.variants === "string" ? args.variants.split(",") : meta.map((m) => m.id);
  const prev = loadResults()["node-rewrite"]?.rows ?? [];
  const rows = prev.filter((r) => !want.includes(r.id));
  for (const v of meta.filter((m) => want.includes(m.id))) {
    const file = resolve(VARIANTS, `${v.id}.docx`);
    const repsFile = resolve(TMP, `reps-${v.id}.json`);
    if (!existsSync(repsFile)) {
      const gt = JSON.parse(readFileSync(resolve(ROOT, "tests/corpus/out/gt", `${v.gt}.json`), "utf8"));
      const doc = await openDocx(new Uint8Array(readFileSync(file)));
      writeFileSync(repsFile, JSON.stringify(H.gtReplacements(doc.extraction.text, gt.mentions)));
    }
    const big = v.pages >= 1000 || (v.kind === "word" && v.pages >= 500);
    const r = child(file, "rewrite-only", repsFile, big ? 3 : 5);
    const f = child(file, "rewrite-only", repsFile, 3, { INFLATER: "fflate", DEFLATER: "fflate" });
    const row = r.error
      ? { id: v.id, error: r.error }
      : {
          id: v.id,
          pages: v.pages,
          kind: v.kind,
          zipMB: MB(v.bytes),
          xmlMB: MB(v.xmlBytes),
          replacements: r.info.replacements,
          medianMs: r1(median(r.runs)),
          runs: r.runs.map(r1),
          openMs: r1(median(r.info.open)),
          editMs: r1(median(r.info.edit)),
          zipMs: r1(median(r.info.zip)),
          peakDeltaMB: r.peakDeltaMB,
          outMB: MB(r.info.outBytes),
          fflateMedianMs: f.error ? null : r1(median(f.runs)),
          fflateZipMs: f.error ? null : r1(median(f.info.zip)),
          fflateOutMB: f.error ? null : MB(f.info.outBytes),
        };
    log(v.id, JSON.stringify(row));
    rows.push(row);
    saveResult("node-rewrite", {
      rows,
      note: "openDocx + rewriteDocx with precomputed GT replacements (every occurrence of every GT mention form); fresh process per measurement; peakDeltaMB = maxRSS growth",
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------
async function phaseBrowserPerf() {
  const meta = variantsMeta();
  const want = typeof args.variants === "string" ? args.variants.split(",") : meta.map((m) => m.id);
  const prev = loadResults()["browser-perf"]?.rows ?? [];
  const rows = prev.filter((r) => !want.includes(r.id));
  const vite = await startVite();
  try {
    for (const v of meta.filter((m) => want.includes(m.id))) {
      const B = await launch({ profile: "perf" });
      const S = new RssSampler(B.dir, 100);
      try {
        const name = `${v.id}.docx`;
        const gt = await B.page.evaluate((n) => window.bench.gt(n), `${v.gt}.json`);
        const mentions = gt.mentions.map(({ entityId, label, text, part, core }) => ({
          entityId,
          label,
          text,
          part,
          core,
          start: 0,
          end: 0,
        }));
        const base = (S.start(), S.snapshot());
        await B.page.evaluate((n) => window.bench.load(n), name);
        const row = { id: v.id, pages: v.pages, kind: v.kind, zipMB: MB(v.bytes), xmlMB: MB(v.xmlBytes) };
        const big = v.pages >= 1000 || (v.kind === "word" && v.pages >= 500);
        // GT replacements computed once and cached in the worker (excluded from rewrite timings)
        await B.page.evaluate(([n, m]) => window.bench.call("prepare", { name: n, mentions: m }), [name, mentions]);
        // warm-up (JIT, module imports), not counted
        await B.page.evaluate((n) => window.bench.call("extract", { name: n }), name);
        await B.page.evaluate(([n, m]) => window.bench.call("rewrite", { name: n, mentions: m }), [name, mentions]);
        const ext = [];
        for (let i = 0; i < (big ? 3 : 5); i++)
          ext.push(await B.page.evaluate((n) => window.bench.call("extract", { name: n }), name));
        const extractPeak = S.peak.renderer;
        row.extract = {
          medianMs: r1(median(ext.map((x) => x.ms))),
          runs: ext.map((x) => r1(x.ms)),
          unzipMs: r1(median(ext.map((x) => x.timings.unzipMs))),
          parseMs: r1(median(ext.map((x) => x.timings.parseMs))),
          chars: ext[0].chars,
          segments: ext[0].segments,
          paragraphs: ext[0].paragraphs,
        };
        if (v.kind !== "img" || true) {
          const ff = [];
          for (let i = 0; i < 3; i++)
            ff.push(await B.page.evaluate((n) => window.bench.call("extract", { name: n, inflater: "fflate" }), name));
          row.extractFflate = {
            medianMs: r1(median(ff.map((x) => x.ms))),
            unzipMs: r1(median(ff.map((x) => x.timings.unzipMs))),
          };
        }
        const scans = [];
        for (let i = 0; i < 3; i++)
          scans.push(await B.page.evaluate((n) => window.bench.call("scan", { name: n }), name));
        row.scanOnly = {
          inflateMs: r1(median(scans.map((x) => x.inflateMs))),
          decodeMs: r1(median(scans.map((x) => x.decodeMs))),
          scanMs: r1(median(scans.map((x) => x.scanMs))),
          tags: scans[0].tags,
        };
        const rws = [];
        for (let i = 0; i < 3; i++)
          rws.push(
            await B.page.evaluate(
              ([n, m, k]) => window.bench.call("rewrite", { name: n, mentions: m, keep: k }),
              [name, mentions, i === 2],
            ),
          );
        row.rewrite = {
          medianMs: r1(median(rws.map((x) => x.totalMs))),
          runs: rws.map((x) => r1(x.totalMs)),
          openMs: r1(median(rws.map((x) => x.openMs))),
          matchMs: r1(median(rws.map((x) => x.matchMs))),
          editMs: r1(median(rws.map((x) => x.editMs))),
          zipMs: r1(median(rws.map((x) => x.zipMs))),
          replacements: rws[0].replacements,
          outMB: MB(rws[0].outBytes),
        };
        const rwF = [];
        for (let i = 0; i < 3; i++)
          rwF.push(
            await B.page.evaluate(
              ([n, m]) =>
                window.bench.call("rewrite", { name: n, mentions: m, inflater: "fflate", deflater: "fflate" }),
              [name, mentions],
            ),
          );
        row.rewriteFflate = {
          medianMs: r1(median(rwF.map((x) => x.totalMs))),
          zipMs: r1(median(rwF.map((x) => x.zipMs))),
          outMB: MB(rwF[0].outBytes),
        };
        row.validate = await B.page.evaluate((n) => window.bench.call("validateOutput", { name: n }), name);
        row.validate = { ms: r1(row.validate.ms), problems: row.validate.problems.length };
        row.memAfter = await B.page.evaluate(() => window.bench.mem());
        if (v.pages <= 500) {
          const xd = [];
          for (let i = 0; i < 3; i++)
            xd.push(await B.page.evaluate((n) => window.bench.call("xmldom", { name: n }), name));
          row.xmldomWorker = {
            parseMs: r1(median(xd.map((x) => x.parseMs))),
            walkMs: r1(median(xd.map((x) => x.walkMs))),
          };
          const dp = [];
          for (let i = 0; i < 3; i++) dp.push(await B.page.evaluate((n) => window.bench.domParserMain(n), name));
          row.domParserMain = {
            unzipMs: r1(median(dp.map((x) => x.unzipMs))),
            decodeMs: r1(median(dp.map((x) => x.decodeMs))),
            domParseMs: r1(median(dp.map((x) => x.domParseMs))),
            walkMs: r1(median(dp.map((x) => x.walkMs))),
            domTotalMs: r1(median(dp.map((x) => x.domTotalMs))),
            domHeapDeltaMB: MB(median(dp.map((x) => x.domHeapDelta))),
            scannerOnMainMs: r1(median(dp.map((x) => x.scannerTotalMs))),
            parserErrors: dp[0].parserErrors,
          };
        }
        const peak = S.stop();
        row.rss = {
          baseRendererMB: MB(base?.renderer),
          peakRendererMB: MB(peak.renderer),
          peakDuringExtractMB: MB(extractPeak),
          peakTotalMB: MB(peak.total),
        };
        log(v.id, JSON.stringify(row));
        rows.push(row);
        saveResult("browser-perf", { rows, browser: await B.page.evaluate(() => navigator.userAgent) });
      } catch (e) {
        S.stop();
        log(v.id, "ERROR", e.message.slice(0, 500), B.logs.slice(-5));
        rows.push({ id: v.id, pages: v.pages, kind: v.kind, error: e.message.slice(0, 500) });
        saveResult("browser-perf", { rows });
      } finally {
        await B.close();
      }
    }
  } finally {
    vite.stop();
  }
}

// ---------------------------------------------------------------------------------------------------------------
async function phaseViewer() {
  const sizes = typeof args.sizes === "string" ? args.sizes.split(",") : ["0050", "0200", "0500", "1000", "2000"];
  const modes = typeof args.modes === "string" ? args.modes.split(",") : ["full", "virtual"];
  const reps = Number(args.reps ?? 3);
  const meta = variantsMeta();
  const prev = loadResults().viewer?.rows ?? [];
  const rows = prev.filter((r) => !(sizes.includes(String(r.pages).padStart(4, "0")) && modes.includes(r.mode)));
  const vite = await startVite();
  try {
    for (const size of sizes) {
      const v = meta.find((m) => m.id === `lean-${size}p`);
      for (const mode of modes) {
        if (mode === "full" && v.pages > 1000) {
          rows.push({
            pages: v.pages,
            mode,
            skipped: "full DOM render above 1000 pages not attempted (see 1000p numbers)",
          });
          continue;
        }
        const runs = [];
        for (let i = 0; i < reps; i++) {
          const B = await launch({ profile: "viewer" });
          const S = new RssSampler(B.dir, 100).start();
          try {
            await B.page.evaluate((n) => window.bench.load(n), `${v.id}.docx`);
            const r = await B.page.evaluate(
              ([n, g, virt]) => window.bench.viewer(n, g, virt),
              [`${v.id}.docx`, `${v.gt}.json`, mode === "virtual"],
            );
            r.peakRendererMB = MB(S.stop().renderer);
            runs.push(r);
          } catch (e) {
            S.stop();
            runs.push({ error: e.message.slice(0, 300) });
          } finally {
            await B.close();
          }
        }
        const ok = runs.filter((r) => !r.error);
        const med = (k) => r1(median(ok.map((r) => r[k])));
        const row = ok.length
          ? {
              pages: v.pages,
              mode,
              runs: ok.length,
              paragraphs: ok[0].paragraphs,
              items: ok[0].items,
              marks: ok[0].marks,
              marksAfterSearch: ok[0].marksAfterSearch,
              extractMs: med("extractMs"),
              cloneMs: med("cloneMs"),
              renderMs: med("renderMs"),
              layoutMs: med("layoutMs"),
              firstPaintMs: med("firstPaintMs"),
              nodes: ok[0].nodes,
              heapMB: med("heapMB"),
              peakRendererMB: med("peakRendererMB"),
              scrollMsMedian: r1(median(ok.flatMap((r) => r.scrollMs))),
              scrollMsMax: r1(Math.max(...ok.flatMap((r) => r.scrollMs))),
              highlightUpdateMs: med("highlightUpdateMs"),
            }
          : { pages: v.pages, mode, error: runs[0]?.error };
        log(JSON.stringify(row));
        rows.push(row);
        saveResult("viewer", {
          rows,
          note: "lean variants (same text as corpus scale docs); GT mentions highlighted; times in ms; heapMB = main-thread JS heap growth after render (gc'd)",
        });
      }
    }
  } finally {
    vite.stop();
  }
}

// ---------------------------------------------------------------------------------------------------------------
if (args.list) {
  for (const [k, v] of Object.entries(PHASES))
    console.log(`${k.padEnd(14)} ${v.lock ? "[lock]" : "      "} ${v.about}`);
  process.exit(0);
}
const phases = typeof args.phase === "string" ? args.phase.split(",") : Object.keys(PHASES);
for (const p of phases) {
  const ph = PHASES[p];
  if (!ph) throw new Error(`unknown phase ${p}`);
  const locked =
    existsSync(resolve(ROOT, ".benchlock")) &&
    readFileSync(resolve(ROOT, ".benchlock/owner"), "utf8").startsWith(String(process.ppid));
  if (ph.lock && !args.phase && !locked) {
    // run timed phases under the shared lock, each in its own lock window
    log(`phase ${p} (taking the bench lock)`);
    const r = spawnSync(
      "node",
      [resolve(ROOT, "scripts/with-lock.mjs"), "node", resolve(ROOT, "bench/docx/run.mjs"), `--phase=${p}`],
      { stdio: "inherit" },
    );
    if (r.status !== 0) log(`phase ${p} exited ${r.status}`);
    continue;
  }
  log(`phase ${p}`);
  await ph.fn();
}
void readdirSync;
