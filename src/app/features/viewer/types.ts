// Shared viewer types: what the PDF and text views receive and expose to DocumentViewer.
import type { MutableRefObject } from "react";
import type { FocusRequest, ViewerMode } from "@/app/state/ui";
import type { DocContentRecord, DocReplacement, DocumentRecord, MentionRecord } from "@/services";

/** Anything Radix/floating-ui can position against (a DOM element or a computed rect). */
export interface Measurable {
  getBoundingClientRect(): DOMRect;
}

/** A user text selection in document offsets, with an anchor for the floating toolbar. */
export interface ViewerSelection {
  start: number;
  end: number;
  text: string;
  anchor: Measurable;
}

/** Imperative bits DocumentViewer needs from the active view. */
export interface ViewHandle {
  scrollToPage(index: number): void;
  /** Sets the zoom so the widest page fits the viewport (PDF original view only). */
  fitWidth?(): void;
  /** Document offset near the top of the viewport (j/k start point when nothing is selected). */
  topOffset(): number;
}

export interface ViewProps {
  doc: DocumentRecord;
  content: DocContentRecord;
  /** Visible mentions (filtered by group / status), sorted by start. */
  mentions: MentionRecord[];
  replacements?: ReadonlyMap<string, DocReplacement>;
  mode: ViewerMode;
  zoom: number;
  selectedMentionId?: string;
  /** Focus request for this document (scroll + flash). */
  focus?: FocusRequest;
  selection: ViewerSelection | null;
  onSelection(sel: ViewerSelection | null): void;
  onPageChange(index: number): void;
  handleRef: MutableRefObject<ViewHandle | null>;
}

/** Live anchor for an element; falls back to its last known rect once it unmounts (virtualized away). */
export function elementAnchor(el: Element): Measurable {
  let last = el.getBoundingClientRect();
  return {
    getBoundingClientRect() {
      if (el.isConnected) last = el.getBoundingClientRect();
      return last;
    },
  };
}

/** Anchor that re-resolves an element by selector on every measurement (survives re-renders of the target). */
export function selectorAnchor(root: ParentNode, selector: string, fallback: DOMRect): Measurable {
  let last = fallback;
  return {
    getBoundingClientRect() {
      const el = root.querySelector(selector);
      if (el) last = el.getBoundingClientRect();
      return last;
    },
  };
}

/** One click on a [data-mid] element right after a drag-selection must not open the mention popover. */
export const clickGuard = { suppressUntil: 0 };
