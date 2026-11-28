// Incognito sessions (UI side): the UI store never writes localStorage in incognito (and ignores the main app's
// selection), the quick-download plan / options, and the Mod+S shortcut.
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveShortcut, SHORTCUTS } from "@/app/features/command/keymap";
import {
  quickDownloadPlan,
  quickExportOptions,
  quickFileSuffix,
  quickIssues,
  quickPdfStyle,
  quickResult,
  readyHint,
} from "@/app/features/incognito/quick-export";
import { MODE_ORDER, modeHint } from "@/app/features/settings/output-preview";
import { makeSettings, type PseudoSettings } from "@/core/pseudo/policy";
import type { DocStatus, DocumentRecord } from "@/services/contracts";

const SAVED = {
  projectId: "main-project",
  docId: "main-doc",
  theme: "dark",
  zoom: 1.5,
  inference: { backend: "wasm", variant: "auto", idleUnloadMinutes: 10 },
};

function fakeLocalStorage(initial: Record<string, string>) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: vi.fn((k: string) => data.get(k) ?? null),
    setItem: vi.fn((k: string, v: string) => {
      data.set(k, v);
    }),
    removeItem: vi.fn((k: string) => {
      data.delete(k);
    }),
    clear: vi.fn(() => data.clear()),
    key: vi.fn(() => null),
    get length() {
      return data.size;
    },
  };
}

async function freshUiStore(incognito: boolean) {
  vi.resetModules();
  const ws = await import("@/services/workspace");
  ws.__setIncognitoForTests(incognito);
  const mod = await import("@/app/state/ui");
  return { useUi: mod.useUi, reset: () => ws.__setIncognitoForTests(undefined) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("UI store persistence", () => {
  it("incognito: reads the main app's preferences, not its selection, and never writes", async () => {
    const ls = fakeLocalStorage({ "pseudoano.ui.v1": JSON.stringify(SAVED) });
    vi.stubGlobal("localStorage", ls);
    const { useUi, reset } = await freshUiStore(true);
    const s = useUi.getState();
    expect(s.projectId).toBeUndefined();
    expect(s.docId).toBeUndefined();
    expect(s.theme).toBe("dark");
    expect(s.zoom).toBe(1.5);
    expect(s.inference.backend).toBe("wasm");
    s.setProject("incognito-project");
    s.setDoc("incognito-doc");
    s.setTheme("light");
    s.setZoom(2);
    s.setPanel("search");
    s.setLayout({ leftWidth: 300 });
    s.setInferencePrefs({ backend: "webgpu" });
    s.setViewerLayout("text");
    expect(useUi.getState().projectId).toBe("incognito-project");
    expect(useUi.getState().theme).toBe("light");
    expect(ls.setItem).not.toHaveBeenCalled();
    expect(ls.removeItem).not.toHaveBeenCalled();
    expect(ls.data.get("pseudoano.ui.v1")).toBe(JSON.stringify(SAVED));
    reset();
  });

  it("normal app: restores the selection and saves changes", async () => {
    const ls = fakeLocalStorage({ "pseudoano.ui.v1": JSON.stringify(SAVED) });
    vi.stubGlobal("localStorage", ls);
    const { useUi, reset } = await freshUiStore(false);
    expect(useUi.getState().projectId).toBe("main-project");
    useUi.getState().setTheme("light");
    expect(ls.setItem).toHaveBeenCalled();
    expect(JSON.parse(ls.data.get("pseudoano.ui.v1")!).theme).toBe("light");
    reset();
  });

  it("restores a saved fp32 variant, which earlier versions offered, as automatic", async () => {
    const saved = { ...SAVED, inference: { ...SAVED.inference, variant: "fp32", batchSize: 4 } };
    vi.stubGlobal("localStorage", fakeLocalStorage({ "pseudoano.ui.v1": JSON.stringify(saved) }));
    const { useUi, reset } = await freshUiStore(false);
    expect(useUi.getState().inference).toEqual({
      backend: "wasm",
      variant: "auto",
      batchSize: 4,
      idleUnloadMinutes: 10,
    });
    reset();
  });
});

// ------------------------------------------------------------------------------------------------ quick download

let n = 0;
/** A processed document with 3 applied mentions (nothing that needs a decision) unless overridden. */
function doc(status: DocStatus, format: "pdf" | "docx" = "pdf", extra: Partial<DocumentRecord> = {}): DocumentRecord {
  n++;
  return {
    id: `d${n}`,
    projectId: "p",
    name: `doc${n}.${format}`,
    format,
    size: 1,
    sha256: `${n}`,
    addedAt: n,
    status,
    stats: { mentions: 3, byLabel: { PERSON_NAME: 3 }, suggested: 0 },
    ...extra,
  };
}

describe("quick download plan", () => {
  it("one document: bare file once it is ready", () => {
    expect(quickDownloadPlan(undefined, "redact")).toMatchObject({
      kind: "single",
      state: "empty",
      label: "Download redacted",
      docIds: [],
    });
    expect(quickDownloadPlan([doc("detecting")], "redact")).toMatchObject({ state: "processing", docIds: [] });
    const ready = doc("ready");
    expect(quickDownloadPlan([ready], "redact")).toMatchObject({
      kind: "single",
      state: "ready",
      docIds: [ready.id],
      label: "Download redacted",
      issues: [],
    });
    expect(quickDownloadPlan([doc("error")], "redact")).toMatchObject({ state: "failed", docIds: [] });
  });

  it("names the result after what the mode does: redacted, anonymized (label), pseudonymized (reversible modes)", () => {
    const ready = doc("ready");
    expect(quickDownloadPlan([ready], "label").label).toBe("Download anonymized");
    expect(quickDownloadPlan([ready], "indexed").label).toBe("Download pseudonymized");
    expect(quickDownloadPlan([ready], "pseudonym").label).toBe("Download pseudonymized");
    expect([
      quickFileSuffix("redact"),
      quickFileSuffix("label"),
      quickFileSuffix("indexed"),
      quickFileSuffix("pseudonym"),
    ]).toEqual(["redacted", "anon", "pseudonymized", "pseudonymized"]);
  });

  it("describes the output per format instead of promising black boxes everywhere", () => {
    const pdf = doc("ready", "pdf"),
      docx = doc("ready", "docx");
    expect(readyHint("redact", [pdf])).toBe("PDF: black boxes, text removed for good · metadata scrubbed");
    expect(readyHint("redact", [docx])).toBe("Word: █ characters, comments and revisions removed · metadata scrubbed");
    expect(readyHint("indexed", [pdf, docx])).toMatch(
      /^PDF: text removed, replacements drawn in · Word: comments and revisions removed/,
    );
    const scan = doc("ready", "pdf", { needsOcrPages: [1], redactFullPages: [1] });
    expect(quickDownloadPlan([scan], "redact")).toMatchObject({
      state: "ready",
      hint: expect.stringContaining("1 scanned page blacked out"),
    });
  });

  it("asks first when a scanned page would be kept, suggestions are pending or nothing was found", () => {
    const scan = doc("ready", "pdf", { needsOcrPages: [1, 3], redactFullPages: [3] });
    const plan = quickDownloadPlan([scan], "redact");
    expect(plan.state).toBe("attention");
    expect(plan.docIds).toEqual([scan.id]);
    expect(plan.issues).toEqual([{ kind: "scanned", docId: scan.id, docName: scan.name, pages: [1] }]);
    expect(plan.hint).toMatch(/^Scanned page 2 not blacked out — you'll be asked/);

    const sensitive = doc("ready", "pdf", { stats: { mentions: 40, byLabel: {}, suggested: 8 } });
    expect(quickDownloadPlan([sensitive], "redact")).toMatchObject({
      state: "attention",
      hint: expect.stringMatching(/^8 sensitive phrases only suggested/),
    });

    const empty = doc("ready", "docx", { stats: { mentions: 0, byLabel: {}, suggested: 0 } });
    expect(quickIssues([empty])).toEqual([{ kind: "nothing", docId: empty.id, docName: empty.name }]);
    // An image-only PDF blacked out entirely is not "nothing".
    const imageOnly = doc("ready", "pdf", {
      needsOcrPages: [0, 1],
      redactFullPages: [0, 1],
      stats: { mentions: 0, byLabel: {}, suggested: 0 },
    });
    expect(quickIssues([imageOnly])).toEqual([]);
    // DOCX has no scanned pages; collections of several documents collect every issue.
    expect(quickDownloadPlan([scan, sensitive, empty], "redact")).toMatchObject({ kind: "all", state: "attention" });
    expect(quickDownloadPlan([scan, sensitive, empty], "redact").issues.map((i) => i.kind)).toEqual([
      "scanned",
      "suggested",
      "nothing",
    ]);
  });

  it("several documents: one .zip of the ready ones once nothing is processing", () => {
    const a = doc("ready"),
      b = doc("queued"),
      c = doc("error");
    expect(quickDownloadPlan([a, b], "redact")).toMatchObject({
      kind: "all",
      state: "processing",
      label: "Download all (.zip)",
    });
    const done = quickDownloadPlan([a, c, { ...b, status: "ready" }], "redact");
    expect(done).toMatchObject({ kind: "all", state: "ready", docIds: [a.id, b.id] });
    expect(done.hint).toMatch(/2 of 3 .*1 failed/);
    expect(quickDownloadPlan([c, { ...c, id: "x" }], "redact").state).toBe("failed");
  });

  it("exports with true redaction, clean DOCX, no key / report / text", () => {
    expect(quickExportOptions(["a"], "redact")).toEqual({
      docIds: ["a"],
      pdfStyle: "box",
      docxAcceptRevisions: true,
      docxRemoveComments: true,
      includeText: false,
      includeKey: false,
      includeReport: false,
      bundle: "auto",
      fileSuffix: "redacted",
    });
    expect(quickExportOptions(["a", "b"], "redact", "all").bundle).toBe("zip");
    expect(quickPdfStyle("pseudonym")).toBe("replacement");
    expect(quickExportOptions(["a"], "indexed").fileSuffix).toBe("pseudonymized");
  });
});

describe("quick download result", () => {
  const ok = (extra: Partial<{ leaked: number; replaced: number; warnings: string[] }> = {}) => ({
    docId: "d",
    name: "a.pdf",
    ok: true,
    leaked: 0,
    warnings: [],
    replaced: 5,
    ...extra,
  });

  it("passes only when nothing was kept, something was replaced and the self-check is clean", () => {
    const r = quickResult({ fileName: "a.redacted.pdf", documents: [ok()] }, []);
    expect(r).toMatchObject({ tone: "success", title: "Downloaded a.redacted.pdf" });
    expect(r.description).toMatch(/^Leak self-check passed/);
    expect(r.alert).toBeUndefined();
    expect(quickResult({ fileName: "a.redacted.pdf", documents: [ok()] }, [], 2).description).toContain(
      "2 scanned pages blacked out.",
    );
  });

  it("warns (toast + strip) about scanned pages or suggestions the user chose to keep", () => {
    const kept = [
      { kind: "scanned" as const, docId: "d", docName: "a.pdf", pages: [1] },
      { kind: "suggested" as const, docId: "d", docName: "a.pdf", count: 8 },
    ];
    const r = quickResult({ fileName: "a.redacted.pdf", documents: [ok()] }, kept);
    expect(r.tone).toBe("warning");
    expect(r.title).toBe("Downloaded a.redacted.pdf — check before sharing");
    expect(r.description).toContain("Scanned page 2 was kept as is");
    expect(r.description).toContain("8 suggested sensitive phrases");
    expect(r.description).not.toMatch(/passed/);
    expect(r.alert?.title).toBe("Not everything in a.redacted.pdf is redacted.");
    // Several documents: the kept page is named with its document.
    const zip = quickResult({ fileName: "redacted.zip", documents: [ok(), { ...ok(), docId: "e", name: "b.pdf" }] }, [
      kept[0],
    ]);
    expect(zip.description).toContain("Scanned page 2 of a.pdf was kept as is");
  });

  it("says when nothing was redacted, shows export warnings, and leaks stay red", () => {
    const none = quickResult({ fileName: "a.redacted.pdf", documents: [ok({ replaced: 0 })] }, []);
    expect(none).toMatchObject({ tone: "warning", title: "Downloaded a.redacted.pdf — nothing redacted" });
    expect(none.description).toContain("Nothing was found to redact");
    const warned = quickResult(
      { fileName: "a.redacted.pdf", documents: [ok({ warnings: ["2 replacement(s) could not be located"] })] },
      [],
    );
    expect(warned.tone).toBe("warning");
    expect(warned.description).toContain("could not be located");
    expect(warned.alert).toBeUndefined();
    // Warnings that only describe what was done don't spoil a clean result.
    const info = quickResult(
      {
        fileName: "a.redacted.pdf",
        documents: [
          ok({ warnings: ["Page(s) 2 were blacked out entirely.", "1 overlapping replacement(s) were merged."] }),
        ],
      },
      [],
      1,
    );
    expect(info.tone).toBe("success");
    expect(info.description).toContain("1 scanned page blacked out.");
    const leaked = quickResult({ fileName: "a.redacted.pdf", documents: [ok({ leaked: 3 })] }, []);
    expect(leaked.tone).toBe("danger");
    expect(leaked.alert?.title).toBe("Self-check found 3 original values in a.redacted.pdf.");
  });
});

describe("output mode choices", () => {
  it("offers Indexed first with a helper per mode from the current templates", () => {
    expect(MODE_ORDER).toEqual(["indexed", "pseudonym", "label", "redact"]);
    const s = makeSettings();
    expect(modeHint("indexed", s)).toBe("[PERSON_NAME_1] — consistent token per person/company across all files");
    expect(modeHint("label", s)).toBe("[PERSON_NAME] — type only");
    // Polish label names stored by older builds are ignored (the settings dialog passes the stored object as is).
    const stored = { ...s, labelNames: { PERSON_NAME: "OSOBA" } } as PseudoSettings;
    expect(modeHint("indexed", stored)).toMatch(/^\[PERSON_NAME_1\] — /);
    expect(modeHint("label", stored)).toBe("[PERSON_NAME] — type only");
    expect(modeHint("redact", s)).toBe("█████ / black boxes — irreversible");
    expect(modeHint("pseudonym", s)).toBe("Realistic stand-ins, grammatically inflected");
  });
});

describe("Mod+S", () => {
  it("resolves to the quick download (the shell only acts on it in incognito)", () => {
    const key = (k: string, extra: Partial<KeyboardEvent> = {}) => ({
      key: k,
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      ...extra,
    });
    expect(resolveShortcut(key("s"), false, true)).toBe("quick-download");
    expect(resolveShortcut(key("s", { shiftKey: true }), false, true)).toBeUndefined();
    expect(SHORTCUTS.find((s) => s.keys.join("+") === "Mod+S")?.incognitoOnly).toBe(true);
  });
});
