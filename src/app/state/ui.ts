// UI-only state shared by all UI features (owner: UI shell; viewer/review features may ADD fields, never rename).
// Persisted bits (project, theme, layout prefs) go to localStorage defensively (it may throw or be empty).
// Incognito session (added for incognito): the store only READS the main app's preferences (theme, layout, model
// prefs; never the project / document selection) and never writes anything back.
import { create } from "zustand";
import type { LabelGroup, PiiLabel } from "../../core/types";
import { isIncognito } from "../../services/workspace";

export type ViewerMode = "highlight" | "preview";
export type ViewerLayout = "original" | "text";
/** What a drag on a PDF page does: select text, or draw an area box (added for area redaction). */
export type ViewerTool = "select" | "area";
export type SidePanel = "entities" | "review" | "search";
export type Theme = "system" | "light" | "dark";

/** Prefill for the Search tab ("Mark all occurrences"); `nonce` makes repeated requests distinct. (added by viewer/review UI) */
export interface SearchPrefill {
  query: string;
  mode: "literal" | "regex" | "inflected";
  label?: PiiLabel;
  entityId?: string;
  scope?: "doc" | "project";
  nonce: number;
}

// ---- added by UI shell ----
export type SettingsTab = "detection" | "output" | "performance" | "storage" | "about";
/** Side column visibility + widths (px). Narrow viewports render the columns as sheets instead. */
export interface LayoutPrefs {
  leftOpen: boolean;
  rightOpen: boolean;
  leftWidth: number;
  rightWidth: number;
}
/** App-level model preferences (passed to services.loadModel). */
export interface InferencePrefs {
  backend: "auto" | "webgpu" | "wasm";
  variant: "auto" | "fp16" | "q4f16" | "q8";
  /** Windows per forward pass; undefined = backend default. */
  batchSize?: number;
  /** Unload the model after this many idle minutes (0 = never). */
  idleUnloadMinutes: number;
}
export const DEFAULT_LAYOUT: LayoutPrefs = { leftOpen: true, rightOpen: true, leftWidth: 288, rightWidth: 384 };
export const DEFAULT_INFERENCE_PREFS: InferencePrefs = { backend: "auto", variant: "auto", idleUnloadMinutes: 10 };
/** Saved model preferences over the defaults. A saved fp32 (a variant earlier versions offered) becomes automatic. */
export function restoreInferencePrefs(saved?: Partial<InferencePrefs>): InferencePrefs {
  const prefs = { ...DEFAULT_INFERENCE_PREFS, ...saved };
  return (prefs.variant as string) === "fp32" ? { ...prefs, variant: "auto" } : prefs;
}
// ---- end added ----

/** A request for the viewer to scroll to (and flash) a text range. `nonce` makes repeated requests distinct. */
export interface FocusRequest {
  docId: string;
  start: number;
  end: number;
  mentionId?: string;
  nonce: number;
}

export interface UiState {
  projectId?: string;
  docId?: string;
  viewerMode: ViewerMode;
  viewerLayout: ViewerLayout;
  zoom: number;
  focus?: FocusRequest;
  selectedEntityId?: string;
  selectedMentionId?: string;
  panel: SidePanel;
  /** Label groups hidden in the viewer (empty = show all). */
  hiddenGroups: LabelGroup[];
  dialogs: { settings: boolean; export: boolean; restoreReply: boolean; command: boolean; shortcuts: boolean };
  theme: Theme;
  // ---- added by viewer/review UI ----
  /** Show rejected mentions faintly struck through in the viewer. */
  showRejected: boolean;
  searchPrefill?: SearchPrefill;
  setShowRejected(v: boolean): void;
  /** Opens the Search tab with the query prefilled (and runs it). */
  prefillSearch(p: Omit<SearchPrefill, "nonce">): void;
  // ---- end added ----
  // ---- added for area redaction (not persisted) ----
  viewerTool: ViewerTool;
  /** The selected area box of the open document. */
  selectedAreaId?: string;
  /** A request to scroll an area box into view and focus it; `nonce` makes repeated requests distinct. */
  areaFocus?: { id: string; nonce: number };
  setViewerTool(t: ViewerTool): void;
  selectArea(id?: string): void;
  focusArea(id: string): void;
  // ---- end added ----
  // ---- added by UI shell ----
  layout: LayoutPrefs;
  settingsTab: SettingsTab;
  inference: InferencePrefs;
  setLayout(patch: Partial<LayoutPrefs>): void;
  /** Opens the settings dialog, optionally on a given tab. */
  openSettings(tab?: SettingsTab): void;
  setInferencePrefs(patch: Partial<InferencePrefs>): void;
  // ---- end added ----
  setProject(id?: string): void;
  setDoc(id?: string): void;
  setViewerMode(m: ViewerMode): void;
  setViewerLayout(l: ViewerLayout): void;
  setZoom(z: number): void;
  focusRange(docId: string, start: number, end: number, mentionId?: string): void;
  selectEntity(id?: string): void;
  selectMention(id?: string): void;
  setPanel(p: SidePanel): void;
  toggleGroup(g: LabelGroup): void;
  openDialog(d: keyof UiState["dialogs"], open?: boolean): void;
  setTheme(t: Theme): void;
}

export const UI_STORAGE_KEY = "pseudoano.ui.v1";
const KEY = UI_STORAGE_KEY;
function load(): Partial<UiState> {
  let saved: Partial<UiState>;
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
  if (!saved || typeof saved !== "object") return {};
  // The main app's selection means nothing in an incognito session (its database starts empty every time).
  if (isIncognito()) {
    const { projectId: _p, docId: _d, ...prefs } = saved;
    return prefs;
  }
  return saved;
}
function save(s: UiState) {
  if (isIncognito()) return;
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        projectId: s.projectId,
        docId: s.docId,
        theme: s.theme,
        viewerLayout: s.viewerLayout,
        zoom: s.zoom,
        panel: s.panel,
        layout: s.layout,
        inference: s.inference,
      }),
    );
  } catch {
    /* storage unavailable: ignore */
  }
}

/** Writes the current selection and preferences to localStorage now (no-op in incognito). // added for cleanup */
export function saveUi(): void {
  save(useUi.getState());
}

const saved = typeof localStorage === "undefined" ? {} : load();
let nonce = 0;

export const useUi = create<UiState>((set, get) => ({
  projectId: saved.projectId,
  // Restored across reloads (added by UI shell); the shell clears it when the document no longer exists.
  docId: saved.docId,
  viewerMode: "highlight",
  viewerLayout: saved.viewerLayout ?? "original",
  zoom: saved.zoom ?? 1,
  panel: saved.panel ?? "entities",
  hiddenGroups: [],
  dialogs: { settings: false, export: false, restoreReply: false, command: false, shortcuts: false },
  theme: saved.theme ?? "system",
  showRejected: false,
  searchPrefill: undefined,
  viewerTool: "select",
  setViewerTool: (viewerTool) => set({ viewerTool }),
  selectArea: (selectedAreaId) => set({ selectedAreaId }),
  focusArea: (id) => set({ selectedAreaId: id, areaFocus: { id, nonce: ++nonce } }),
  layout: { ...DEFAULT_LAYOUT, ...saved.layout },
  settingsTab: "detection",
  inference: restoreInferencePrefs(saved.inference),
  setLayout: (patch) => {
    set((s) => ({ layout: { ...s.layout, ...patch } }));
    save(get());
  },
  openSettings: (tab) => set((s) => ({ settingsTab: tab ?? s.settingsTab, dialogs: { ...s.dialogs, settings: true } })),
  setInferencePrefs: (patch) => {
    set((s) => ({ inference: { ...s.inference, ...patch } }));
    save(get());
  },
  setShowRejected: (showRejected) => set({ showRejected }),
  prefillSearch: (p) => set({ searchPrefill: { ...p, nonce: ++nonce }, panel: "search" }),
  setProject: (projectId) => {
    set({ projectId, docId: undefined, selectedEntityId: undefined, selectedMentionId: undefined });
    save(get());
  },
  setDoc: (docId) => {
    set({ docId, selectedMentionId: undefined, selectedAreaId: undefined, areaFocus: undefined, viewerTool: "select" });
    save(get());
  },
  setViewerMode: (viewerMode) => set({ viewerMode }),
  setViewerLayout: (viewerLayout) => {
    set({ viewerLayout });
    save(get());
  },
  setZoom: (zoom) => {
    set({ zoom: Math.min(4, Math.max(0.25, zoom)) });
    save(get());
  },
  focusRange: (docId, start, end, mentionId) => {
    const changed = get().docId !== docId;
    set({ docId, focus: { docId, start, end, mentionId, nonce: ++nonce }, selectedMentionId: mentionId });
    // The shown document is what a reload restores (and what a delete must clear from storage). // added for cleanup
    if (changed) save(get());
  },
  selectEntity: (selectedEntityId) => set({ selectedEntityId }),
  selectMention: (selectedMentionId) => set({ selectedMentionId }),
  setPanel: (panel) => {
    set({ panel });
    save(get());
  },
  toggleGroup: (g) =>
    set((s) => ({
      hiddenGroups: s.hiddenGroups.includes(g) ? s.hiddenGroups.filter((x) => x !== g) : [...s.hiddenGroups, g],
    })),
  openDialog: (d, open = true) => set((s) => ({ dialogs: { ...s.dialogs, [d]: open } })),
  setTheme: (theme) => {
    set({ theme });
    save(get());
  },
}));
