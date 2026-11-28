import { describe, expect, it } from "vitest";
import { resolveShortcut, SHORTCUTS } from "@/app/features/command/keymap";
import { passphraseStrength } from "@/app/features/export/passphrase";
import { collectionWarning, ingestWarningsFor } from "@/app/features/upload/warnings";
import { docProgress, isProcessing, summarize } from "@/app/shell/documents/doc-status";
import { LIMITS } from "@/config/limits";
import type { DocumentRecord, JobProgress } from "@/services/contracts";

const key = (
  k: string,
  o: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {},
) => ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...o });

describe("passphrase strength", () => {
  it("rejects short passphrases", () => {
    expect(passphraseStrength("abc", 8).score).toBe(0);
  });
  it("ranks mixed / long passphrases higher", () => {
    const weak = passphraseStrength("aaaaaaaa", 8).score;
    const common = passphraseStrength("password123", 8).score;
    const mixed = passphraseStrength("T7#kq!Vz9@Lm", 8).score;
    const words = passphraseStrength("correct horse battery staple", 8).score;
    expect(weak).toBe(1);
    expect(common).toBeLessThan(mixed);
    expect(mixed).toBeGreaterThanOrEqual(3);
    expect(words).toBeGreaterThanOrEqual(3);
  });
});

describe("ingest warnings", () => {
  it("warns about long documents relative to the backend", () => {
    const doc = { name: "a.pdf", pageCount: LIMITS.warnPagesWasm + 1, needsOcrPages: [] };
    expect(ingestWarningsFor(doc, "wasm").map((w) => w.kind)).toEqual(["long"]);
    expect(ingestWarningsFor(doc, "webgpu")).toEqual([]);
    expect(ingestWarningsFor({ ...doc, pageCount: LIMITS.warnPagesWebGpu + 1 }, "webgpu")[0].kind).toBe("long");
  });
  it("warns once a collection gets very large", () => {
    expect(collectionWarning(LIMITS.warnProjectPages)).toBeUndefined();
    expect(collectionWarning(LIMITS.warnProjectPages + 1)?.title).toContain("pages");
  });
  it("lists scanned pages 1-based", () => {
    const [w] = ingestWarningsFor({ name: "scan.pdf", pageCount: 3, needsOcrPages: [1, 2] }, "webgpu");
    expect(w.kind).toBe("ocr");
    expect(w.description).toContain("2–3");
  });
});

describe("shortcuts", () => {
  it("resolves modifier shortcuts", () => {
    expect(resolveShortcut(key("k"), false, true)).toBe("command");
    expect(resolveShortcut(key("K", { shiftKey: true }), true, true)).toBe("command");
    expect(resolveShortcut(key("f"), true, true)).toBe("search");
    expect(resolveShortcut(key("e"), false, true)).toBe("export");
    expect(resolveShortcut(key(","), false, true)).toBe("settings");
    expect(resolveShortcut(key("o"), false, true)).toBe("upload");
    expect(resolveShortcut(key("f", { altKey: true }), false, true)).toBeUndefined();
  });
  it("ignores single-key shortcuts while typing", () => {
    expect(resolveShortcut(key("?", { shiftKey: true }), false, false)).toBe("shortcuts");
    expect(resolveShortcut(key("?", { shiftKey: true }), true, false)).toBeUndefined();
    expect(resolveShortcut(key("["), false, false)).toBe("toggle-left");
    expect(resolveShortcut(key("]"), true, false)).toBeUndefined();
    expect(resolveShortcut(key("x"), false, false)).toBeUndefined();
  });
  it("documents every shortcut once", () => {
    expect(new Set(SHORTCUTS.map((s) => s.description)).size).toBe(SHORTCUTS.length);
  });
});

describe("document status", () => {
  const doc = (id: string, status: DocumentRecord["status"], extra: Partial<DocumentRecord> = {}): DocumentRecord => ({
    id,
    projectId: "p",
    name: `${id}.pdf`,
    format: "pdf",
    size: 1,
    sha256: "",
    addedAt: 0,
    status,
    ...extra,
  });

  it("prefers live job progress", () => {
    const d = doc("a", "detecting", { progress: { done: 1, total: 4 } });
    expect(docProgress(d)).toBe(0.25);
    const job: JobProgress = { docId: "a", status: "detecting", done: 3, total: 4 };
    expect(docProgress(d, job)).toBe(0.75);
    expect(docProgress(doc("b", "queued"))).toBeUndefined();
  });

  it("summarizes a collection", () => {
    const docs = [
      doc("a", "ready", { pageCount: 2, stats: { mentions: 10, byLabel: {} } }),
      doc("b", "detecting", { pageCount: 4, progress: { done: 1, total: 4 } }),
      doc("c", "queued", { pageCount: 1 }),
      doc("d", "error"),
    ];
    const s = summarize(docs, { b: { docId: "b", status: "detecting", done: 2, total: 4, etaSeconds: 12 } });
    expect(s).toMatchObject({ documents: 4, pages: 7, mentions: 10, processing: 2, failed: 1, etaSeconds: 12 });
    expect(s.progress).toBeCloseTo(0.25);
    expect(isProcessing("resolving")).toBe(true);
    expect(isProcessing("cancelled")).toBe(false);
    expect(summarize([], {}).progress).toBeUndefined();
  });
});
