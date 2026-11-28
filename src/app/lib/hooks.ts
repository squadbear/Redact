// Generic React hooks used by the shell and features.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (cb: () => void) => {
      if (typeof window === "undefined" || !window.matchMedia) return () => {};
      const mq = window.matchMedia(query);
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => !!window.matchMedia?.(query).matches,
    () => true,
  );
}

/** Re-runs `fn` every `ms` and whenever `deps` change; returns the last resolved value (undefined on error). */
export function usePolled<T>(
  fn: () => Promise<T>,
  ms: number,
  deps: readonly unknown[] = [],
): { value: T | undefined; error: unknown; refresh(): void } {
  const [value, setValue] = useState<T>();
  const [error, setError] = useState<unknown>();
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    const run = () =>
      fnRef.current().then(
        (v) => {
          if (alive) {
            setValue(v);
            setError(undefined);
          }
        },
        (e: unknown) => {
          if (alive) setError(e);
        },
      );
    void run();
    const t = ms > 0 ? setInterval(run, ms) : undefined;
    return () => {
      alive = false;
      if (t) clearInterval(t);
    };
  }, [ms, tick, ...deps]);
  return { value, error, refresh: useCallback(() => setTick((t) => t + 1), []) };
}

/** Value of `value` from the previous render. */
export function usePrevious<T>(value: T): T | undefined {
  const ref = useRef<T | undefined>(undefined);
  useEffect(() => {
    ref.current = value;
  }, [value]);
  return ref.current;
}
