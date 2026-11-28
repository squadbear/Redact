import { describe, expect, it } from "vitest";
import { samplePreview } from "@/app/features/settings/output-preview";
import { cn } from "@/app/lib/cn";
import { slugify } from "@/app/lib/download";
import {
  errorMessage,
  formatBytes,
  formatCount,
  formatDuration,
  formatMs,
  formatPageList,
  isNotImplemented,
  plural,
} from "@/app/lib/format";
import {
  GROUP_ORDER,
  LABEL_INFO,
  LABELS_BY_GROUP,
  labelColorClass,
  labelColorVar,
  labelMatches,
} from "@/app/lib/labels";
import { backendLabel, loadFraction, modelStatusText, prefsToInitOptions } from "@/app/lib/model";
import { makeSettings, type PseudoSettings } from "@/core/pseudo/policy";
import { LABEL_GROUP, PII_LABELS } from "@/core/types";

describe("format", () => {
  it("formats bytes with sensible precision", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(200 * 1024 * 1024, 0)).toBe("200 MB");
    expect(formatBytes(3.25 * 1024 ** 3)).toBe("3.3 GB");
    expect(formatBytes(undefined)).toBe("–");
    expect(formatBytes(-1)).toBe("–");
  });

  it("formats durations", () => {
    expect(formatDuration(4.4)).toBe("4s");
    expect(formatDuration(200)).toBe("3m 20s");
    expect(formatDuration(3725)).toBe("1h 02m");
    expect(formatDuration(Number.NaN)).toBe("–");
    expect(formatMs(850)).toBe("850 ms");
    expect(formatMs(7700)).toBe("7.7 s");
  });

  it("keeps small counts exact and compacts large ones", () => {
    expect(formatCount(9999)).toBe("9,999");
    expect(formatCount(18_997)).toBe("19K");
    expect(plural(1, "page")).toBe("1 page");
    expect(plural(3, "entity", "entities")).toBe("3 entities");
  });

  it("collapses page ranges, 1-based", () => {
    expect(formatPageList([0, 1, 2, 5, 7, 8])).toBe("1–3, 6, 8–9");
    expect(formatPageList([4, 4, 1])).toBe("2, 5");
    expect(formatPageList([0, 2, 4, 6], 2)).toBe("1, 3, …");
  });

  it("recognizes not-implemented service stubs", () => {
    expect(isNotImplemented(new Error("services.addFiles not implemented yet"))).toBe(true);
    expect(isNotImplemented(new Error("quota exceeded"))).toBe(false);
    expect(errorMessage("boom")).toBe("boom");
    expect(errorMessage(42)).toBe("Unknown error");
  });
});

describe("labels", () => {
  it("has a name and description for every model label", () => {
    for (const l of PII_LABELS) {
      expect(LABEL_INFO[l]?.name, l).toBeTruthy();
      expect(LABEL_INFO[l]?.description, l).toBeTruthy();
    }
  });

  it("groups every label exactly once, in GROUP_ORDER", () => {
    const flat = LABELS_BY_GROUP.flatMap((g) => g.labels);
    expect(flat.length).toBe(PII_LABELS.length);
    expect(new Set(flat).size).toBe(PII_LABELS.length);
    for (const g of LABELS_BY_GROUP) for (const l of g.labels) expect(LABEL_GROUP[l]).toBe(g.group);
    const order = LABELS_BY_GROUP.map((g) => GROUP_ORDER.indexOf(g.group));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("returns literal Tailwind classes for the label's group", () => {
    expect(labelColorClass("PERSON_NAME").bg).toBe("bg-pii-person/20");
    expect(labelColorClass("ORGANIZATION_NAME").border).toBe("border-pii-org");
    expect(labelColorClass("HEALTH_DATA").dot).toBe("bg-pii-sensitive");
    expect(labelColorVar("IP_ADDRESS")).toBe("var(--color-pii-contact)");
  });

  it("matches labels by id, name, description and group", () => {
    expect(labelMatches("PERSON_NAME", "")).toBe(true);
    expect(labelMatches("PERSON_NAME", "person name")).toBe(true);
    expect(labelMatches("BANK_ACCOUNT_IDENTIFIER", "iban")).toBe(true);
    expect(labelMatches("ORGANIZATION_IDENTIFIER", "nip")).toBe(true);
    expect(labelMatches("EMAIL_ADDRESS", "financial")).toBe(false);
  });
});

describe("model helpers", () => {
  it("labels backends like the top-bar chip", () => {
    expect(backendLabel({ backend: "webgpu", variant: "fp16", threads: 1 })).toBe("WebGPU fp16");
    expect(backendLabel({ backend: "wasm", variant: "q8", threads: 8 })).toBe("WASM q8 ×8");
  });

  it("describes each model status", () => {
    expect(modelStatusText({ status: "idle" })).toBe("Model idle");
    expect(modelStatusText({ status: "loading", progress: { phase: "download", loaded: 42, total: 100 } })).toBe(
      "Loading 42%",
    );
    expect(modelStatusText({ status: "loading", progress: { phase: "warmup", loaded: 0, total: 0 } })).toBe(
      "Warming up…",
    );
    expect(modelStatusText({ status: "error", error: "x" })).toBe("Model error");
    expect(loadFraction({ phase: "download", loaded: 5, total: 0 })).toBeUndefined();
    expect(loadFraction({ phase: "download", loaded: 150, total: 100 })).toBe(1);
  });

  it("maps UI prefs to init options", () => {
    expect(prefsToInitOptions({ backend: "wasm", variant: "q8", batchSize: 2, idleUnloadMinutes: 5 })).toEqual({
      backend: "wasm",
      variant: "q8",
      batchSize: 2,
      idleUnloadMs: 300_000,
    });
    expect(prefsToInitOptions({ backend: "auto", variant: "auto", idleUnloadMinutes: 0 }).idleUnloadMs).toBe(0);
  });
});

describe("misc", () => {
  it("slugifies Polish names for file names", () => {
    expect(slugify("Sprawa Kowalski / Łódź 2025")).toBe("sprawa-kowalski-lodz-2025");
    expect(slugify("!!!")).toBe("project");
  });

  it("merges custom utilities without dropping them", () => {
    expect(cn("focus-ring px-2", "px-3", false && "hidden")).toBe("focus-ring px-3");
    expect(cn("tnum text-xs", "text-sm")).toBe("tnum text-sm");
  });

  it("previews each output mode with the policy functions", () => {
    const s = makeSettings();
    expect(samplePreview("label", s)).toBe("[PERSON_NAME]");
    expect(samplePreview("indexed", s)).toBe("[PERSON_NAME_1]");
    expect(samplePreview("redact", s)).toBe("███ ████████");
    expect(samplePreview("indexed", makeSettings({ indexedTemplate: "<{label}-{n}>" }))).toBe("<PERSON_NAME-1>");
    // Polish label names stored by older builds are ignored.
    const stored = { ...s, labelNames: { PERSON_NAME: "OSOBA" } } as PseudoSettings;
    expect(samplePreview("label", stored)).toBe("[PERSON_NAME]");
    expect(samplePreview("indexed", stored)).toBe("[PERSON_NAME_1]");
  });
});
