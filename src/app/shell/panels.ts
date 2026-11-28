// Side-column visibility. Wide screens show columns inline (persisted in ui.layout); narrow screens show them as
// sheets (transient state here). Callers don't need to know which: use showRightPanel / toggle*.
import { create } from "zustand";
import { useUi } from "@/app/state/ui";

export const BREAKPOINT_RIGHT_INLINE = 1100;
export const BREAKPOINT_LEFT_INLINE = 800;
export const MQ_RIGHT_INLINE = `(min-width: ${BREAKPOINT_RIGHT_INLINE}px)`;
export const MQ_LEFT_INLINE = `(min-width: ${BREAKPOINT_LEFT_INLINE}px)`;

export const LEFT_MIN = 220,
  LEFT_MAX = 440,
  RIGHT_MIN = 320,
  RIGHT_MAX = 640;

interface SheetState {
  left: boolean;
  right: boolean;
}
export const useSheets = create<SheetState>(() => ({ left: false, right: false }));

function matches(q: string): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.(q).matches;
}

export function setSheet(side: "left" | "right", open: boolean): void {
  useSheets.setState({ [side]: open } as Partial<SheetState>);
}

export function toggleLeftPanel(): void {
  if (matches(MQ_LEFT_INLINE)) {
    const { layout, setLayout } = useUi.getState();
    setLayout({ leftOpen: !layout.leftOpen });
  } else {
    setSheet("left", !useSheets.getState().left);
  }
}

export function toggleRightPanel(): void {
  if (matches(MQ_RIGHT_INLINE)) {
    const { layout, setLayout } = useUi.getState();
    setLayout({ rightOpen: !layout.rightOpen });
  } else {
    setSheet("right", !useSheets.getState().right);
  }
}

/** Make the review/search column visible (inline or as a sheet). */
export function showRightPanel(): void {
  if (matches(MQ_RIGHT_INLINE)) {
    const { layout, setLayout } = useUi.getState();
    if (!layout.rightOpen) setLayout({ rightOpen: true });
  } else {
    setSheet("right", true);
  }
}
