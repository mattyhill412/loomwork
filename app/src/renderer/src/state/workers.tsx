import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactElement, type ReactNode } from "react";
import type { IntegrateOutcome, WorkerView } from "@shared/wave";
import type { MergeStatus } from "@shared/wave8";
import { plainError } from "../lib/format";
import { useMergeStatus } from "./mergeStatus";

export interface WorkersState {
  workers: WorkerView[];
  loading: boolean;
  error: string | null;
  /** Adds or replaces workers by id (ignores other projects'). */
  upsert(...ws: WorkerView[]): void;
  /** The last merge result per worker id, kept while the app is open. */
  outcomes: Record<number, IntegrateOutcome>;
  setOutcome(workerId: number, outcome: IntegrateOutcome): void;
  counts: { running: number; blocked: number; done: number; merged: number };
  /**
   * The merge running in this project, if any (one at a time: other Merge buttons are disabled meanwhile). Comes from
   * the main process (merge-status), so merges started in other views or before a reload count too.
   */
  merging: { workerId: number; startedAt: string } | null;
  /** The full merge status from the main process. */
  mergeStatus: MergeStatus;
}

export const WorkersContext = createContext<WorkersState | null>(null);

/** Workers of the current project: loaded with `workersList`, then kept live with `onWorkerUpdate`. */
export function WorkersProvider({ projectId, children }: { projectId: string | null; children: ReactNode }): ReactElement {
  const [workers, setWorkers] = useState<WorkerView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Record<number, IntegrateOutcome>>({});
  const mergeStatus = useMergeStatus(projectId);
  const merging = useMemo<WorkersState["merging"]>(
    () =>
      mergeStatus.running && mergeStatus.workerId !== undefined
        ? { workerId: mergeStatus.workerId, startedAt: mergeStatus.startedAt ?? new Date().toISOString() }
        : null,
    [mergeStatus],
  );

  const upsertFor = useCallback(
    (ws: WorkerView[]) => {
      const mine = ws.filter((w) => w.projectId === projectId);
      if (!mine.length) return;
      setWorkers((list) => {
        const next = [...list];
        for (const w of mine) {
          const i = next.findIndex((x) => x.id === w.id);
          if (i === -1) next.push(w);
          else next[i] = w;
        }
        return next;
      });
    },
    [projectId],
  );

  useEffect(() => {
    setWorkers([]);
    setError(null);
    setOutcomes({});
    if (!projectId) return;
    let live = true;
    setLoading(true);
    const unsubscribe = window.greenlight.onWorkerUpdate((w) => {
      if (live) upsertFor([w]);
    });
    window.greenlight.workersList(projectId).then(
      (list) => {
        if (!live) return;
        // Live updates that arrived first win over the listed snapshot.
        setWorkers((cur) => [...list.filter((w) => !cur.some((c) => c.id === w.id)), ...cur]);
        setLoading(false);
      },
      (e) => {
        if (!live) return;
        setError(plainError(e));
        setLoading(false);
      },
    );
    return () => {
      live = false;
      unsubscribe();
    };
  }, [projectId, upsertFor]);

  const upsert = useCallback((...ws: WorkerView[]) => upsertFor(ws), [upsertFor]);
  const setOutcome = useCallback((id: number, o: IntegrateOutcome) => setOutcomes((cur) => ({ ...cur, [id]: o })), []);

  const counts = useMemo(() => {
    const c = { running: 0, blocked: 0, done: 0, merged: 0 };
    for (const w of workers) {
      if (w.state === "running" || w.state === "starting") c.running++;
      else if (w.state === "blocked" || w.state === "unfinished") c.blocked++; // crash-scan: unfinished needs you too
      else if (w.state === "done") c.done++;
      else if (w.state === "merged") c.merged++;
    }
    return c;
  }, [workers]);

  const value = useMemo<WorkersState>(
    () => ({ workers, loading, error, upsert, outcomes, setOutcome, counts, merging, mergeStatus }),
    [workers, loading, error, upsert, outcomes, setOutcome, counts, merging, mergeStatus],
  );
  return <WorkersContext.Provider value={value}>{children}</WorkersContext.Provider>;
}

export function useWorkers(): WorkersState {
  const ctx = useContext(WorkersContext);
  if (!ctx) throw new Error("useWorkers() must be used inside <WorkersProvider>");
  return ctx;
}
