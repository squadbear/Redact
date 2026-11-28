// Runs a service call and surfaces failures as a readable toast (never throws to the caller).

import { errorMessage, isNotImplemented } from "@/app/lib/format";
import { toast } from "@/app/ui";

export type RunResult<T> = { ok: true; value: T } | { ok: false; error: string };

export async function run<T>(
  fn: () => Promise<T>,
  opts: { success?: string | ((v: T) => string | undefined); error?: string } = {},
): Promise<RunResult<T>> {
  try {
    const value = await fn();
    const msg = typeof opts.success === "function" ? opts.success(value) : opts.success;
    if (msg) toast.success(msg);
    return { ok: true, value };
  } catch (e) {
    const detail = isNotImplemented(e) ? "This action is not available yet." : errorMessage(e);
    toast.error(opts.error ?? "Action failed", { description: detail });
    return { ok: false, error: detail };
  }
}
