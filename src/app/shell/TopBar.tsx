import { Download, PanelLeft, PanelRight, Search, Settings } from "lucide-react";
import { EndSessionButton, IncognitoButton, IncognitoPill, QuickDownloadButton } from "@/app/features/incognito";
import { ProjectSwitcher } from "@/app/features/projects";
import { useReviewTotal } from "@/app/features/review";
import { cn } from "@/app/lib/cn";
import { plural } from "@/app/lib/format";
import { useMediaQuery } from "@/app/lib/hooks";
import { isIncognito } from "@/app/lib/incognito";
import { useUi } from "@/app/state/ui";
import { Button, IconButton, Kbd, Separator, Tooltip } from "@/app/ui";
import { BRAND } from "@/config/brand";
import { ModelStatus } from "./ModelStatus";
import { MQ_RIGHT_INLINE, showRightPanel, toggleLeftPanel, toggleRightPanel, useSheets } from "./panels";
import { StorageIndicator } from "./StorageIndicator";
import { ThemeToggle } from "./ThemeToggle";

export function Logo() {
  return (
    <span className="flex items-center gap-2 pr-1">
      <svg viewBox="0 0 32 32" className="size-6 shrink-0" aria-hidden>
        <rect width="32" height="32" rx="8" className="fill-accent" />
        <rect x="7" y="10" width="10" height="4" rx="1.5" fill="white" />
        <rect x="7" y="18" width="18" height="4" rx="1.5" fill="white" fillOpacity=".55" />
      </svg>
      <span className="hidden text-[14px] font-semibold tracking-[-0.01em] sm:inline">
        {BRAND.owner} <span className="font-medium text-muted">{BRAND.product}</span>
      </span>
    </span>
  );
}

export function TopBar({ showPanelToggles, canExport }: { showPanelToggles: boolean; canExport: boolean }) {
  const openDialog = useUi((s) => s.openDialog);
  const incognito = isIncognito();
  return (
    <header
      data-workspace={incognito ? "incognito" : undefined}
      className={cn(
        "relative flex h-12 shrink-0 items-center gap-1 border-b px-2",
        // Incognito: a dark violet bar in both themes (dark tokens + .incognito-bar overrides in styles.css).
        incognito ? "dark incognito-bar bg-panel text-text" : "border-border bg-panel",
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1">
        {showPanelToggles && (
          <IconButton label="Toggle documents" shortcut={<Kbd>[</Kbd>} icon={<PanelLeft />} onClick={toggleLeftPanel} />
        )}
        <Logo />
        <span aria-hidden className="select-none text-border-strong">
          /
        </span>
        {incognito ? <IncognitoPill /> : <ProjectSwitcher />}
      </div>

      <button
        type="button"
        onClick={() => openDialog("command")}
        className="focus-ring group hidden h-8 w-[min(380px,30vw)] shrink-0 items-center gap-2 rounded-md border border-border bg-bg px-2.5 text-[13px] text-muted transition-colors hover:border-border-strong hover:text-text lg:flex"
      >
        <Search className="size-3.5" />
        <span className="flex-1 truncate text-left">Search or jump to…</span>
        <Kbd keys={["Mod", "K"]} />
      </button>

      <div className="flex flex-1 items-center justify-end gap-1">
        <IconButton
          label="Search or jump to"
          icon={<Search />}
          className="lg:hidden"
          onClick={() => openDialog("command")}
        />
        <ModelStatus />
        {!incognito && <StorageIndicator />}
        {!incognito && <IncognitoButton />}
        <Separator orientation="vertical" className="mx-1 h-5" />
        {incognito ? (
          <QuickDownloadButton />
        ) : (
          <Tooltip
            content={
              canExport ? (
                <span className="flex items-center gap-2">
                  Export documents <Kbd keys={["Mod", "E"]} />
                </span>
              ) : (
                "Add documents to export"
              )
            }
          >
            <Button
              variant="primary"
              size="sm"
              onClick={() => openDialog("export")}
              aria-disabled={!canExport || undefined}
              className="h-7 aria-disabled:opacity-45"
            >
              <Download /> <span className="hidden sm:inline">Export</span>
            </Button>
          </Tooltip>
        )}
        <IconButton
          label="Settings"
          shortcut={<Kbd keys={["Mod", ","]} />}
          icon={<Settings />}
          onClick={() => useUi.getState().openSettings()}
        />
        <ThemeToggle />
        {incognito && <EndSessionButton />}
        {showPanelToggles && <ReviewPanelToggle />}
      </div>
    </header>
  );
}

/**
 * Right-panel toggle. While the panel is hidden and the review queue has items, it carries their count and opens the
 * panel on the Review tab, so pending decisions stay visible with the panel closed.
 */
function ReviewPanelToggle() {
  const projectId = useUi((s) => s.projectId);
  const count = useReviewTotal((s) => (projectId ? (s.totals[projectId] ?? 0) : 0));
  const rightInline = useMediaQuery(MQ_RIGHT_INLINE);
  const inlineOpen = useUi((s) => s.layout.rightOpen);
  const sheetOpen = useSheets((s) => s.right);
  const pending = (rightInline ? !inlineOpen : !sheetOpen) && count > 0;
  return (
    <IconButton
      label={pending ? `Show review panel: ${plural(count, "item")} to review` : "Toggle review panel"}
      shortcut={<Kbd>]</Kbd>}
      data-testid="review-panel-toggle"
      className="relative"
      icon={
        <>
          <PanelRight />
          {pending && (
            <span
              aria-hidden
              data-testid="review-pending-count"
              className="tnum pointer-events-none absolute right-0 top-0 grid h-4 min-w-4 place-items-center rounded-full bg-warn px-1 text-[10px] font-semibold leading-none text-black ring-2 ring-panel"
            >
              {count > 99 ? "99+" : count}
            </span>
          )}
        </>
      }
      onClick={() => {
        if (!pending) return toggleRightPanel();
        useUi.getState().setPanel("review");
        showRightPanel();
      }}
    />
  );
}
