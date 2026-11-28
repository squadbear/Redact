// Loading PDFium and the replacement font inside a module Web Worker built by Vite. The WASM binary and the font are
// emitted as assets (`?url`) and fetched from our own origin: nothing is fetched from a CDN. One lazy instance per
// worker; a failed load is retried on the next call, and an instance that trapped (marked dead) is replaced. The
// document worker is terminated when idle, which is what returns the WASM heap to the browser.
import wasmUrl from "@embedpdf/pdfium/pdfium.wasm?url";
import fontUrl from "../../../assets/fonts/LiberationSans-Regular.ttf?url";
import { loadReplacementFont, type ReplacementFont } from "./redact.ts";
import { createPdfium, type Pdfium } from "./runtime.ts";

let loading: Promise<Pdfium> | null = null;
let current: Pdfium | null = null;
let font: Promise<ReplacementFont> | null = null;

async function fetchBytes(url: string, what: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${what} could not be downloaded (HTTP ${res.status})`);
  return res.arrayBuffer();
}

/** The worker's PDFium instance, created on first use. */
export function loadPdfium(): Promise<Pdfium> {
  if (current?.dead) {
    current = null;
    loading = null;
  }
  loading ??= (async () => {
    // the font is the fallback for non-embedded fonts (sysfont.ts) and the replacement-text font: both load together
    const [wasm, f] = await Promise.all([fetchBytes(wasmUrl, "The PDF engine"), loadBundledFont()]);
    const p = await createPdfium(wasm, { fallbackFont: f.data });
    current = p;
    return p;
  })().catch((e: unknown) => {
    loading = null;
    throw new Error(
      `The PDF engine could not be loaded (${e instanceof Error ? e.message : String(e)}). Reload the page and try again.`,
    );
  });
  return loading;
}

/**
 * The bundled font (Liberation Sans, SIL OFL 1.1): replacement texts, and the fallback for non-embedded fonts, so it
 * is fetched together with the engine (411 KB, cached by the browser).
 */
export function loadBundledFont(): Promise<ReplacementFont> {
  font ??= fetchBytes(fontUrl, "The replacement font")
    .then((b) => loadReplacementFont(new Uint8Array(b)))
    .catch((e: unknown) => {
      font = null;
      throw new Error(
        `The replacement font could not be loaded (${e instanceof Error ? e.message : String(e)}). Reload the page and try again.`,
      );
    });
  return font;
}
