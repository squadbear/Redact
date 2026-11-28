// Live processing progress (zustand). Not persisted: DocumentRecord.status in IndexedDB is the source of truth,
// this store only carries the fast-changing numbers (segments done, speed, ETA) so the UI doesn't re-query Dexie
// on every segment. Overall model speed lives in the inference service (getThroughput()).
import { create } from "zustand";
import type { JobProgress } from "./contracts";

export interface JobsState {
  jobs: Record<string, JobProgress>;
}

export const useJobsStore = create<JobsState>(() => ({ jobs: {} }));

export function setJob(p: JobProgress): void {
  useJobsStore.setState((s) => ({ jobs: { ...s.jobs, [p.docId]: p } }));
}

export function patchJob(docId: string, patch: Partial<Omit<JobProgress, "docId">>): void {
  useJobsStore.setState((s) => {
    const cur = s.jobs[docId];
    if (!cur) return s;
    return { jobs: { ...s.jobs, [docId]: { ...cur, ...patch } } };
  });
}

export function removeJob(docId: string): void {
  useJobsStore.setState((s) => {
    if (!(docId in s.jobs)) return s;
    const jobs = { ...s.jobs };
    delete jobs[docId];
    return { jobs };
  });
}

export function getJob(docId: string): JobProgress | undefined {
  return useJobsStore.getState().jobs[docId];
}

export const useJobs = (): Record<string, JobProgress> => useJobsStore((s) => s.jobs);
