// In-memory state of the incognito session's downloads (never persisted): the alert strip under the top bar after a
// quick download that leaked or kept something, and whether anything was downloaded yet ("End session" warns).
import { create } from "zustand";

export interface SessionAlert {
  /** danger: the leak self-check found originals; warn: something was kept on purpose (scans, suggestions). */
  tone: "danger" | "warn";
  title: string;
  body: string;
}

export interface LeakAlertState {
  /** Set when the last quick download leaked or knowingly kept personal data. */
  alert?: SessionAlert;
  show(alert: SessionAlert): void;
  dismiss(): void;
}

export const useLeakAlert = create<LeakAlertState>((set) => ({
  alert: undefined,
  show: (alert) => set({ alert }),
  dismiss: () => set({ alert: undefined }),
}));

/** Downloads made in this session (quick download and the Export dialog). */
export const useSessionDownloads = create<{ count: number; record(): void }>((set) => ({
  count: 0,
  record: () => set((s) => ({ count: s.count + 1 })),
}));
