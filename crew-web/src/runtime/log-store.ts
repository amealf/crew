import { create } from "zustand";
import type { JobLogLine, JobSummary } from "../types/crew";

interface LogStore {
  logsByTarget: Record<string, JobLogLine[]>;
  resetTarget: (targetId: string) => void;
  appendLog: (targetId: string, entry: JobLogLine) => void;
  hydrateFromJobs: (jobs: JobSummary[]) => void;
  clearAll: () => void;
}

export const useLogStore = create<LogStore>((set) => ({
  logsByTarget: {},
  resetTarget: (targetId) =>
    set((state) => ({
      logsByTarget: { ...state.logsByTarget, [targetId]: [] },
    })),
  appendLog: (targetId, entry) =>
    set((state) => {
      const prev = state.logsByTarget[targetId] ?? [];
      const next = [...prev, entry].slice(-200);
      return { logsByTarget: { ...state.logsByTarget, [targetId]: next } };
    }),
  hydrateFromJobs: (jobs) =>
    set((state) => {
      const next = { ...state.logsByTarget };
      let changed = false;
      for (const job of jobs) {
        if (job.targetId && job.logs.length > 0) {
          const prev = next[job.targetId];
          if (
            !prev ||
            prev.length !== job.logs.length ||
            prev.at(-1)?.time !== job.logs.at(-1)?.time
          ) {
            next[job.targetId] = job.logs;
            changed = true;
          }
        }
      }
      return changed ? { logsByTarget: next } : state;
    }),
  clearAll: () => set({ logsByTarget: {} }),
}));
