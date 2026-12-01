import { Download, PanelLeft, PanelRight, Replace, Search, Settings } from "lucide-react";
import type { ReactNode } from "react";
import { EndSessionButton, IncognitoButton, IncognitoPill, QuickDownloadButton } from "@/app/features/incognito";
import { ProjectSwitcher } from "@/app/features/projects";
import { useReviewTotal } from "@/app/features/review";
import { cn } from "@/app/lib/cn";
import { plural } from "@/app/lib/format";
import { useMediaQuery } from "@/app/lib/hooks";
import { isIncognito } from "@/app/lib/incognito";
import { useUi } from "@/app/state/ui";
import { Button, IconButton, Kbd, Separator, Tooltip } from "@/app/ui";
import productLogo from "@/assets/brand/squadbear-redact.svg?no-inline";
import { BRAND } from "@/config/brand";
import { MobileMenu } from "./MobileMenu";
import { ModelStatus } from "./ModelStatus";
import { MQ_RIGHT_INLINE, showRightPanel, toggleLeftPanel, toggleRightPanel, useSheets } from "./panels";
import { StorageIndicator } from "./StorageIndicator";
import { ThemeToggle } from "./ThemeToggle";

function Logo() {
  return (
    <span role="img" aria-label={BRAND.name} className="flex shrink-0 items-center text-text sm:pr-1">
      <svg aria-hidden="true" width="25" height="27" viewBox="0 0 36 38" className="sm:hidden">
        <use href={`${productLogo}#compact`} />
      </svg>
      <svg aria-hidden="true" width="92" height="24" viewBox="0 0 132 34" className="hidden sm:block">
        <use href={`${productLogo}#full`} />
      </svg>
    </span>
  );
}

interface TopBarProps {
  workspace: ReactNode;
  compact: boolean;
  showPanelToggles?: boolean;
  incognito?: boolean;
  search?: { label: string; key: string; onClick(): void };
  menu?: ReactNode;
  children?: ReactNode;
}

export function TopBar({ workspace, compact, showPanelToggles, incognito, search, menu, children }: TopBarProps) {
  return (
    <header
      data-workspace={incognito ? "incognito" : undefined}
      className={cn(
        "relative flex shrink-0 items-center gap-1 border-b px-2",
        compact ? "h-14" : "h-12",
        // Incognito: a dark violet bar in both themes (dark tokens + .incognito-bar overrides in styles.css).
        incognito ? "dark incognito-bar bg-panel text-text" : "border-border bg-panel",
      )}
    >
      <div className={cn("flex min-w-0 flex-1 items-center gap-1", !compact && (incognito ? "min-w-max" : "min-w-64"))}>
        {showPanelToggles && (
          <IconButton
            label="Toggle documents"
            shortcut={<Kbd>[</Kbd>}
            icon={<PanelLeft />}
            onClick={toggleLeftPanel}
            className={compact ? "size-11" : undefined}
          />
        )}
        <Logo />
        {workspace && (
          <span aria-hidden className="hidden select-none text-border-strong sm:inline">
            /
          </span>
        )}
        {workspace}
      </div>

      {!compact && search && (
        <button
          type="button"
          onClick={search.onClick}
          className="focus-ring group flex h-8 min-w-0 w-[min(380px,30vw)] items-center gap-2 rounded-md border border-border bg-bg px-2.5 text-[13px] text-muted transition-colors hover:border-border-strong hover:text-text"
        >
          <Search className="size-3.5" />
          <span className="min-w-0 flex-1 truncate text-left">{search.label}</span>
          <Kbd keys={["Mod", search.key]} />
        </button>
      )}

      <div className={cn("flex items-center justify-end gap-1", compact ? "shrink-0" : "flex-1")}>
        {children}
        {showPanelToggles && <ReviewPanelToggle compact={compact} />}
        {menu}
      </div>
    </header>
  );
}

export function BrowserTopBar({ showPanelToggles, canExport }: { showPanelToggles: boolean; canExport: boolean }) {
  const openDialog = useUi((s) => s.openDialog);
  const incognito = isIncognito();
  const compact = !useMediaQuery(MQ_RIGHT_INLINE);
  return (
    <TopBar
      compact={compact}
      incognito={incognito}
      showPanelToggles={showPanelToggles}
      workspace={incognito ? <IncognitoPill /> : <ProjectSwitcher compact={compact} />}
      search={{ label: "Search or jump to…", key: "K", onClick: () => openDialog("command") }}
      menu={compact && <MobileMenu incognito={incognito} canExport={canExport} />}
    >
      {!compact && (
        <>
          <ModelStatus />
          {!incognito && <StorageIndicator />}
          {!incognito && <IncognitoButton />}
          <Separator orientation="vertical" className="mx-1 h-5" />
          <Tooltip content="Restore agent reply">
            <Button id="restore-reply-action" variant="secondary" size="sm" onClick={() => openDialog("restoreReply")}>
              <Replace /> <span className="max-xl:sr-only">Restore agent reply</span>
            </Button>
          </Tooltip>
        </>
      )}
      {incognito ? (
        <QuickDownloadButton compact={compact} />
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
            onClick={() => canExport && openDialog("export")}
            aria-label="Export"
            aria-disabled={!canExport || undefined}
            className={cn("aria-disabled:opacity-45", compact && "h-11 min-w-11")}
          >
            <Download /> <span className="hidden sm:inline">Export</span>
          </Button>
        </Tooltip>
      )}
      {!compact && (
        <>
          <IconButton
            label="Settings"
            shortcut={<Kbd keys={["Mod", ","]} />}
            icon={<Settings />}
            onClick={() => useUi.getState().openSettings()}
          />
          <ThemeToggle />
          {incognito && <EndSessionButton />}
        </>
      )}
    </TopBar>
  );
}

/**
 * Right-panel toggle. While the panel is hidden and the review queue has items, it carries their count and opens the
 * panel on the Review tab, so pending decisions stay visible with the panel closed.
 */
function ReviewPanelToggle({ compact }: { compact: boolean }) {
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
      className={cn("relative", compact && "size-11")}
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
