// PDFium (EmbedPDF's WebAssembly build, @embedpdf/pdfium, MIT; PDFium itself BSD-3-Clause / Apache-2.0) runtime:
// module creation, heap access and the constants the engine uses. Environment-neutral: the caller supplies the WASM
// bytes (worker: fetched through Vite, see browser.ts; Node: read from node_modules).
//
// Two ways to call PDFium:
//  - `m`: the package's cwrap wrappers. Every call goes through ccall (argument conversion, an assertion wrapper),
//    which costs about a microsecond. Needed for functions that take a JS string (converted to UTF-8 on the stack).
//  - `x`: the raw WASM exports for functions whose arguments are all numbers. No conversion: booleans come back as
//    0 / 1, and a function returning void returns undefined. Used on hot paths (per character, per object).
//
// Memory: the WASM memory grows but never shrinks; growth detaches the old ArrayBuffer, so typed views are re-created
// whenever `memory.buffer` changes. Never keep a view across a PDFium call. Pointers are byte offsets.
import type { Functions, WrappedPdfiumModule } from "@embedpdf/pdfium";
import { type FontFallback, installFontFallback } from "./sysfont.ts";

/** FPDF_GetLastError() codes. */
export const FPDF_ERR = {
  SUCCESS: 0,
  UNKNOWN: 1,
  FILE: 2,
  FORMAT: 3,
  PASSWORD: 4,
  SECURITY: 5,
  PAGE: 6,
} as const;

/** FPDFPageObj_GetType() values. */
export const PAGEOBJ = { UNKNOWN: 0, TEXT: 1, PATH: 2, IMAGE: 3, SHADING: 4, FORM: 5 } as const;

/** FPDF_RenderPageBitmap() flags. */
export const RENDER = {
  ANNOT: 0x01,
  LCD_TEXT: 0x02,
  NO_NATIVETEXT: 0x04,
  GRAYSCALE: 0x08,
  REVERSE_BYTE_ORDER: 0x10,
  NO_CATCH: 0x100,
  LIMITED_IMAGE_CACHE: 0x200,
  FORCE_HALFTONE: 0x400,
  PRINTING: 0x800,
} as const;

/** FPDFBitmap formats. */
export const BITMAP = { GRAY: 1, BGR: 2, BGRX: 3, BGRA: 4 } as const;

/** FPDFAnnot_GetSubtype() values used here. */
export const ANNOT = { TEXT: 1, LINK: 2, FREETEXT: 3, POPUP: 16, WIDGET: 20 } as const;

/** FPDFPage_Flatten() mode and results. */
export const FLATTEN = { NORMAL_DISPLAY: 0, FAIL: 0, SUCCESS: 1, NOTHING_TO_DO: 2 } as const;

export const FPDF_FONT_TRUETYPE = 2;
export const FPDF_FILLMODE_WINDING = 2;
/** FPDF_SetSandBoxPolicy(): reading the clock (CreationDate of new documents). */
export const FPDF_POLICY_MACHINETIME_ACCESS = 0;

export type PdfEngineErrorKind = "password" | "format" | "file" | "security" | "page" | "memory" | "crashed" | "failed";

/**
 * Engine error with a readable message. `kind` lets callers map to their own error types (IngestError, ExportError);
 * messages never contain document content.
 */
export class PdfEngineError extends Error {
  readonly kind: PdfEngineErrorKind;
  constructor(kind: PdfEngineErrorKind, message: string) {
    super(message);
    this.name = "PdfEngineError";
    this.kind = kind;
  }
}

type NumericArgs<A> = A extends readonly []
  ? []
  : A extends readonly [infer H, ...infer R]
    ? H extends "number" | "boolean"
      ? [number, ...NumericArgs<R>]
      : never
    : never;
type IsNumeric<A> = A extends readonly []
  ? true
  : A extends readonly [infer H, ...infer R]
    ? H extends "number" | "boolean"
      ? IsNumeric<R>
      : false
    : false;

/** Raw WASM exports of every wrapped function whose arguments are all numbers or booleans. */
export type RawExports = {
  [K in keyof Functions as IsNumeric<Functions[K][0]> extends true ? K : never]: (
    ...args: NumericArgs<Functions[K][0]>
  ) => Functions[K][1] extends null ? undefined : number;
};

interface WasmRuntime {
  wasmExports: Record<string, unknown> & {
    memory: WebAssembly.Memory;
    malloc(n: number): number;
    free(p: number): void;
  };
}

/** Typed views over the current WASM memory. Re-fetch after any call that can allocate. */
export interface Heap {
  u8: Uint8Array;
  u16: Uint16Array;
  i32: Int32Array;
  u32: Uint32Array;
  f32: Float32Array;
  f64: Float64Array;
}

/** Allocations that are all freed together (scope.release() in `finally`). */
export class Scope {
  readonly #pdfium: Pdfium;
  readonly #ptrs: number[] = [];
  constructor(pdfium: Pdfium) {
    this.#pdfium = pdfium;
  }
  /** `n` bytes, 8-byte aligned (malloc guarantees it), not zeroed. */
  alloc(n: number): number {
    const p = this.#pdfium.malloc(n);
    this.#ptrs.push(p);
    return p;
  }
  /** A copy of `data` in the heap. */
  bytes(data: Uint8Array): number {
    const p = this.alloc(Math.max(1, data.length));
    this.#pdfium.heap().u8.set(data, p);
    return p;
  }
  /** NUL-terminated UTF-16LE copy of `s` (FPDF_WIDESTRING). */
  wide(s: string): number {
    const p = this.alloc(2 * (s.length + 1));
    const u16 = this.#pdfium.heap().u16;
    const o = p >> 1;
    for (let i = 0; i < s.length; i++) u16[o + i] = s.charCodeAt(i);
    u16[o + s.length] = 0;
    return p;
  }
  /** Float32 array copy (FS_QUADPOINTSF[], FS_MATRIX). */
  f32(values: ArrayLike<number>): number {
    const p = this.alloc(4 * Math.max(1, values.length));
    this.#pdfium.heap().f32.set(values, p >> 2);
    return p;
  }
  release(): void {
    for (let i = this.#ptrs.length - 1; i >= 0; i--) this.#pdfium.free(this.#ptrs[i]);
    this.#ptrs.length = 0;
  }
}

/**
 * One initialised PDFium instance. Not thread-safe and not re-entrant: callers process one document at a time.
 * After a WebAssembly trap (out of memory, abort) the instance is marked `dead` and must be replaced.
 */
export class Pdfium {
  /** cwrap wrappers (any function; strings converted). */
  readonly m: WrappedPdfiumModule;
  /** Raw exports (numeric arguments only). */
  readonly x: RawExports;
  #rt: WasmRuntime;
  #buffer: ArrayBufferLike | null = null;
  #heap: Heap | null = null;
  /** 64 bytes for out-parameters of single calls (rects, matrices, points). Never hold across calls that recurse. */
  readonly out: number;
  dead = false;
  /** The installed fallback for non-embedded fonts, if any (sysfont.ts). */
  fontFallback: FontFallback | null = null;
  /** The fallback font's bytes (the bundled Liberation Sans), also the default replacement-text font. */
  fontBytes: Uint8Array | null = null;

  constructor(m: WrappedPdfiumModule) {
    this.m = m;
    this.#rt = m.pdfium as unknown as WasmRuntime;
    this.x = this.#rt.wasmExports as unknown as RawExports;
    this.out = this.malloc(64);
  }

  heap(): Heap {
    const b = this.#rt.wasmExports.memory.buffer;
    if (b !== this.#buffer || !this.#heap) {
      this.#buffer = b;
      this.#heap = {
        u8: new Uint8Array(b),
        u16: new Uint16Array(b),
        i32: new Int32Array(b),
        u32: new Uint32Array(b),
        f32: new Float32Array(b),
        f64: new Float64Array(b),
      };
    }
    return this.#heap;
  }

  /** Current size of the WASM memory in bytes (it only grows). */
  heapBytes(): number {
    return this.#rt.wasmExports.memory.buffer.byteLength;
  }

  malloc(n: number): number {
    const p = this.#rt.wasmExports.malloc(n);
    if (!p) throw new PdfEngineError("memory", "The PDF engine ran out of memory. Try a smaller file.");
    return p;
  }

  free(p: number): void {
    if (p) this.#rt.wasmExports.free(p);
  }

  /** Runs `fn` with a scope whose allocations are freed afterwards, also on error. */
  scoped<T>(fn: (s: Scope) => T): T {
    const s = new Scope(this);
    try {
      return fn(s);
    } finally {
      s.release();
    }
  }

  /**
   * Calls a PDFium "fill a buffer, return the needed size in bytes" function twice (size, then data) and decodes
   * UTF-16LE without the terminating NUL. Returns "" when the value is absent.
   */
  readWide(call: (buf: number, len: number) => number): string {
    const n = call(0, 0);
    if (!(n > 2)) return "";
    return this.scoped((s) => {
      const p = s.alloc(n);
      const got = Math.min(n, call(p, n));
      return decodeUtf16(this.heap().u8, p, got);
    });
  }

  /** Same as readWide for functions that return UTF-8 (key names). */
  readUtf8(call: (buf: number, len: number) => number): string {
    const n = call(0, 0);
    if (!(n > 1)) return "";
    return this.scoped((s) => {
      const p = s.alloc(n);
      const got = Math.min(n, call(p, n));
      const u8 = this.heap().u8;
      let end = p + got;
      while (end > p && u8[end - 1] === 0) end--;
      return new TextDecoder().decode(u8.subarray(p, end));
    });
  }

  /** Copies `n` bytes out of the heap. */
  copyOut(p: number, n: number): Uint8Array {
    return this.heap().u8.slice(p, p + n);
  }

  /** Marks the instance dead when `e` is a WebAssembly trap; returns the error to throw. */
  crashed(e: unknown): unknown {
    if (e instanceof WebAssembly.RuntimeError || (e instanceof Error && /^Aborted\(/.test(e.message))) {
      this.dead = true;
      return new PdfEngineError(
        "crashed",
        `The PDF engine stopped on this file (${e.message.slice(0, 80)}). Reload the page and try again; if it keeps happening, the file may be damaged.`,
      );
    }
    return e;
  }
}

/** UTF-16LE bytes [p, p + n) without a trailing NUL. */
export function decodeUtf16(u8: Uint8Array, p: number, n: number): string {
  let end = p + (n & ~1);
  if (end - p >= 2 && u8[end - 2] === 0 && u8[end - 1] === 0) end -= 2;
  return new TextDecoder("utf-16le").decode(u8.subarray(p, end));
}

export interface CreateOptions {
  /**
   * TrueType bytes answering every request for a non-embedded, non-symbolic font (sysfont.ts). Without it, raster
   * output loses letters such as ą, ę, ś of non-embedded fonts. Pass the same font to every instance used for one
   * document's ingest and export: the substitute changes glyph boxes, which redaction uses.
   */
  fallbackFont?: Uint8Array;
}

/**
 * Creates and initialises a PDFium instance from the WASM bytes. The JS glue is imported lazily so that bundles that
 * only need the engine's types do not include it. The package would fetch the WASM from a CDN when no binary is
 * given; always passing `wasmBinary` keeps every byte local.
 */
export async function createPdfium(wasmBinary: ArrayBuffer | Uint8Array, opts: CreateOptions = {}): Promise<Pdfium> {
  const { init } = await import("@embedpdf/pdfium");
  const binary = wasmBinary instanceof Uint8Array ? wasmBinary : new Uint8Array(wasmBinary);
  const m = await init({ wasmBinary: binary as unknown as ArrayBuffer });
  m.PDFiumExt_Init();
  const pdfium = new Pdfium(m);
  // New documents get no CreationDate (the export time is not needed in a redacted copy).
  m.FPDF_SetSandBoxPolicy(FPDF_POLICY_MACHINETIME_ACCESS, false);
  if (opts.fallbackFont) {
    pdfium.fontFallback = installFontFallback(pdfium, opts.fallbackFont);
    pdfium.fontBytes = opts.fallbackFont;
  }
  return pdfium;
}
