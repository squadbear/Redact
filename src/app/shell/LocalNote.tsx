import { ArrowUpRight, ShieldCheck } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { cn } from "@/app/lib/cn";
import { BUILD, PRIVACY_CLAIM } from "@/config/brand";

/** CSS variable holding the bar's height, so toasts sit above it (see ui/toaster.tsx). */
const HEIGHT_VAR = "--local-note-h";

/**
 * The privacy statement, pinned to the bottom of the app on every screen: large on the start screens, one line
 * while documents are open.
 */
export function LocalNote({ size }: { size: "lg" | "sm" }) {
  const lg = size === "lg";
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const sync = () => root.style.setProperty(HEIGHT_VAR, `${el.offsetHeight}px`);
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty(HEIGHT_VAR);
    };
  }, []);

  return (
    <footer
      ref={ref}
      className={cn(
        "flex shrink-0 items-center border-t border-border bg-panel",
        lg ? "gap-3 px-4 py-3" : "h-8 gap-2 px-3",
      )}
    >
      <span className={cn("grid shrink-0 place-items-center text-ok", lg && "size-9 rounded-lg bg-ok/10")}>
        <ShieldCheck className={lg ? "size-5" : "size-4"} />
      </span>
      {lg ? (
        <p className="min-w-0 flex-1 text-[13px] leading-snug text-muted">
          <span className="block text-[15px] font-semibold text-text">{PRIVACY_CLAIM.title}</span>
          {PRIVACY_CLAIM.detail} <SourceLink />
        </p>
      ) : (
        <>
          <p className="min-w-0 truncate text-xs text-muted">
            <span className="font-semibold text-text">{PRIVACY_CLAIM.title}</span>
            <span className="max-sm:hidden"> · {PRIVACY_CLAIM.detail}</span>
          </p>
          <span className="shrink-0 text-xs">
            <SourceLink />
          </span>
        </>
      )}
    </footer>
  );
}

/** The proof behind the statement: the code is public. Shown as plain text when a build names no source. */
function SourceLink() {
  const label = BUILD.sourceUrl.startsWith("https://github.com/") ? "Open source on GitHub" : "Open source";
  if (!BUILD.sourceUrl) return <span>{label}</span>;
  return (
    <a
      href={BUILD.sourceUrl}
      target="_blank"
      rel="noreferrer noopener"
      className="focus-ring inline-flex items-center gap-1 rounded font-medium text-accent underline-offset-2 hover:underline"
    >
      {label} <ArrowUpRight className="size-3.5" />
    </a>
  );
}
