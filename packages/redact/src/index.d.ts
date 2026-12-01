export interface PrepareResult {
  requestId: string;
  text: string;
  outputDirectory?: string;
}

export interface PrepareOptions {
  files?: string[];
  question?: string;
  questionFile?: string;
  collection?: string;
  out?: string;
  /** Write the approved files in a new directory, including Reviewed.md for PDFs. Mutually exclusive with out. */
  outDir?: string;
  dataDirectory?: string;
  openBrowser?: boolean;
  /** Keep the browser workspace running after delivery. It ends when the signal is aborted, or about ten minutes after the tab stops contacting the launcher. */
  keepOpen?: boolean;
  signal?: AbortSignal;
  onReady?: (privateReviewUrl: string) => void | Promise<void>;
  /** Called when the approved output is ready, including later reviews made in a kept-open dashboard. */
  onApproved?: (result: PrepareResult, mode: "prepare" | "dashboard") => void | Promise<void>;
  log?: (message: string) => void;
}
export function prepare(options?: PrepareOptions): Promise<PrepareResult>;
export function restore(options: { requestId: string; reply: string; dataDirectory?: string }): Promise<{
  text: string;
  restored: number;
  unmapped: number;
  ambiguous: number;
}>;
