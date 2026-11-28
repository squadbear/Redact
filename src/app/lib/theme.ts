// Theme resolution: ui.theme ("system" | "light" | "dark") -> "light" | "dark", applied as `class="dark"` on <html>.
import { useEffect, useSyncExternalStore } from "react";
import { useUi } from "@/app/state/ui";

const QUERY = "(prefers-color-scheme: dark)";

function subscribeSystem(cb: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const mq = window.matchMedia(QUERY);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}

function systemPrefersDark(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.(QUERY).matches;
}

export function useSystemDark(): boolean {
  return useSyncExternalStore(subscribeSystem, systemPrefersDark, () => false);
}

export function useResolvedTheme(): "light" | "dark" {
  const theme = useUi((s) => s.theme);
  const systemDark = useSystemDark();
  return theme === "system" ? (systemDark ? "dark" : "light") : theme;
}

/** Keeps <html class="dark"> and color-scheme in sync with the store. Mount once (App). */
export function useApplyTheme(): void {
  const resolved = useResolvedTheme();
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", resolved === "dark");
    root.style.colorScheme = resolved;
  }, [resolved]);
}
