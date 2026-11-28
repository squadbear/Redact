// Global shortcut table + pure key resolution (unit-tested; no DOM/services side effects).

export interface ShortcutDef {
  keys: string[];
  description: string;
  group: "General" | "Panels" | "Documents" | "Viewer";
  /** Only active (and listed) in an incognito session. // added for incognito */
  incognitoOnly?: boolean;
}

export const SHORTCUTS: readonly ShortcutDef[] = [
  { keys: ["Mod", "K"], description: "Command palette", group: "General" },
  { keys: ["Mod", "F"], description: "Search in documents", group: "General" },
  { keys: ["Mod", "E"], description: "Export", group: "General" },
  { keys: ["Mod", ","], description: "Settings", group: "General" },
  { keys: ["Mod", "O"], description: "Add documents", group: "General" },
  { keys: ["Mod", "S"], description: "Download redacted", group: "General", incognitoOnly: true },
  { keys: ["?"], description: "Keyboard shortcuts", group: "General" },
  { keys: ["["], description: "Toggle documents panel", group: "Panels" },
  { keys: ["]"], description: "Toggle review panel", group: "Panels" },
  { keys: ["↑", "↓"], description: "Previous / next document (in the list)", group: "Documents" },
  { keys: ["Del"], description: "Remove the focused document", group: "Documents" },
  // Handled by the viewer (src/app/features/viewer/DocumentViewer.tsx), not resolveShortcut. // added for area redaction
  { keys: ["B"], description: "Draw box on PDF pages (Esc to stop)", group: "Viewer" },
];

/** Pure key -> action resolution (unit-tested). Returns undefined when the key isn't a global shortcut. */
export function resolveShortcut(
  e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  typing: boolean,
  mod: boolean,
): string | undefined {
  if (e.altKey) return undefined;
  const k = e.key.toLowerCase();
  if (mod) {
    if (k === "k") return "command";
    if (k === "f" && !e.shiftKey) return "search";
    if (k === "e" && !e.shiftKey) return "export";
    if (k === ",") return "settings";
    if (k === "o" && !e.shiftKey) return "upload";
    if (k === "s" && !e.shiftKey) return "quick-download";
    return undefined;
  }
  if (typing || e.metaKey || e.ctrlKey) return undefined;
  if (e.key === "?") return "shortcuts";
  if (e.key === "[") return "toggle-left";
  if (e.key === "]") return "toggle-right";
  return undefined;
}
