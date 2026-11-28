// Search tab state, kept outside the component so results survive switching tabs.
import { create } from "zustand";
import type { PiiLabel } from "@/core/types";
import type { SearchHit, SearchMode } from "@/services";

export interface SearchState {
  query: string;
  mode: SearchMode;
  caseSensitive: boolean;
  wholeWord: boolean;
  scope: "doc" | "project";
  label: PiiLabel;
  /** Link marked hits to this entity (undefined = let the resolver decide). */
  entityId?: string;
  hits: SearchHit[] | null;
  truncated: boolean;
  loading: boolean;
  error?: string;
  selected: Set<string>;
  /** Bumps to force a re-run (after marking). */
  rerun: number;
  /** Nonce of the last applied ui.searchPrefill (survives the tab unmounting). */
  prefillNonce?: number;
  set(p: Partial<Omit<SearchState, "set">>): void;
}

export const SEARCH_LIMIT = 2000;

export const useSearch = create<SearchState>((set) => ({
  query: "",
  mode: "literal",
  caseSensitive: false,
  wholeWord: false,
  scope: "project",
  label: "PERSON_NAME",
  entityId: undefined,
  hits: null,
  truncated: false,
  loading: false,
  error: undefined,
  selected: new Set(),
  rerun: 0,
  set: (p) => set(p),
}));
