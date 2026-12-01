import { type ReactNode, useEffect } from "react";
import { ReviewCounter, ReviewPanel } from "@/app/features/review";
import { ViewerPane } from "@/app/features/viewer";
import { useMediaQuery } from "@/app/lib/hooks";
import { DEFAULT_LAYOUT, useUi } from "@/app/state/ui";
import { Sheet } from "@/app/ui";
import type { DocumentRecord } from "@/services";
import { DocumentsSidebar, type DocumentsSidebarProps } from "./documents/DocumentsSidebar";
import {
  LEFT_MAX,
  LEFT_MIN,
  MQ_LEFT_INLINE,
  MQ_RIGHT_INLINE,
  RIGHT_MAX,
  RIGHT_MIN,
  setSheet,
  showRightPanel,
  useSheets,
} from "./panels";
import { ResizeHandle } from "./ResizeHandle";

interface Props {
  toolbar: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  docs?: DocumentRecord[];
  emptyState: ReactNode;
  sidebar?: DocumentsSidebarProps;
}

/** File list, original viewer and review tools shared by the hosted and local workspaces. */
export function AppShell({ docs, toolbar, emptyState, sidebar, children, footer }: Props) {
  const docId = useUi((s) => s.docId);
  const layout = useUi((s) => s.layout);
  const setLayout = useUi((s) => s.setLayout);
  const leftInline = useMediaQuery(MQ_LEFT_INLINE);
  const rightInline = useMediaQuery(MQ_RIGHT_INLINE);
  const sheets = useSheets();
  const empty = docs !== undefined && docs.length === 0;

  // A restored / removed selection that no longer exists in this collection is dropped.
  useEffect(() => {
    if (docs && docId && !docs.some((d) => d.id === docId)) useUi.getState().setDoc(undefined);
  }, [docs, docId]);
  // Picking a document from the sheet closes it.
  useEffect(() => {
    setSheet("left", false);
  }, [docId]);
  // Closing stale sheets when the viewport grows past a breakpoint.
  useEffect(() => {
    if (leftInline) setSheet("left", false);
  }, [leftInline]);
  useEffect(() => {
    if (rightInline) setSheet("right", false);
  }, [rightInline]);
  // When something asks for a side panel tab (search prefill, Cmd+F...), make the column visible.
  useEffect(
    () =>
      useUi.subscribe((s, prev) => {
        if (s.panel !== prev.panel || s.searchPrefill !== prev.searchPrefill) showRightPanel();
      }),
    [],
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {toolbar}
      {children}
      <main className="flex min-h-0 flex-1 flex-col">
        <ReviewCounter />
        <div className="flex min-h-0 flex-1">
          {empty ? (
            <section aria-label="Get started" className="min-w-0 flex-1">
              {emptyState}
            </section>
          ) : (
            <>
              {leftInline && layout.leftOpen && (
                <>
                  <div className="min-h-0 shrink-0" style={{ width: layout.leftWidth }}>
                    <DocumentsSidebar {...sidebar} onCollapse={() => setLayout({ leftOpen: false })} />
                  </div>
                  <ResizeHandle
                    side="left"
                    label="Resize documents panel"
                    width={layout.leftWidth}
                    min={LEFT_MIN}
                    max={LEFT_MAX}
                    defaultWidth={DEFAULT_LAYOUT.leftWidth}
                    onResize={(w) => setLayout({ leftWidth: w })}
                  />
                </>
              )}
              <section aria-label="Document viewer" className="min-h-0 min-w-0 flex-1 bg-bg">
                <ViewerPane />
              </section>
              {rightInline && layout.rightOpen && (
                <>
                  <ResizeHandle
                    side="right"
                    label="Resize review panel"
                    width={layout.rightWidth}
                    min={RIGHT_MIN}
                    max={RIGHT_MAX}
                    defaultWidth={DEFAULT_LAYOUT.rightWidth}
                    onResize={(w) => setLayout({ rightWidth: w })}
                  />
                  <div className="min-h-0 shrink-0 bg-panel" style={{ width: layout.rightWidth }}>
                    <ReviewPanel />
                  </div>
                </>
              )}
            </>
          )}
        </div>
        {!leftInline && !empty && (
          <Sheet side="left" title="Documents" open={sheets.left} onOpenChange={(o) => setSheet("left", o)}>
            <DocumentsSidebar {...sidebar} />
          </Sheet>
        )}
        {!rightInline && !empty && (
          <Sheet
            side="right"
            title="Review"
            open={sheets.right}
            onOpenChange={(o) => setSheet("right", o)}
            className="w-[min(92vw,420px)]"
          >
            <ReviewPanel />
          </Sheet>
        )}
      </main>
      {footer}
    </div>
  );
}
