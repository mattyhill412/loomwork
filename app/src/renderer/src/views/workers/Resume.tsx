// resume-workers: carry on with workers cut off by a crash or a closed app. Only ever on the user's click.
import { useCallback, useEffect, useId, useState, type ReactElement } from "react";
import { formatClockTime, type WorkerView } from "@shared/wave";
import { interruptedSentence, type WorkerResumeRecord } from "@shared/wave9";
import { plainError } from "../../lib/format";
import { BannerDamage } from "./Damage"; // crash-scan

export interface ResumeState {
  /** Worker ids that can be resumed now (failed or orphaned, folder still there). */
  resumable: Set<number>;
  /** Workers found "app closed while running" at startup (the banner). */
  interrupted: WorkerView[];
  resume(w: WorkerView, note?: string): Promise<void>;
  resumeAll(): Promise<void>;
  dismiss(): Promise<void>;
}

/** Reloads whenever a worker's state changes (the push brings the new rows; this brings what can be resumed). */
export function useResume(projectId: string | null, workers: WorkerView[], upsert: (...ws: WorkerView[]) => void): ResumeState {
  const [resumable, setResumable] = useState<Set<number>>(new Set());
  const [interrupted, setInterrupted] = useState<WorkerView[]>([]);
  const key = workers.map((w) => `${w.id}:${w.state}`).join(",");
  const api = typeof window !== "undefined" ? window.greenlight : undefined;

  const reload = useCallback(async (): Promise<void> => {
    if (!projectId || !api?.workersResumable || !api.workersInterrupted) return;
    const [ids, list] = await Promise.all([api.workersResumable(projectId), api.workersInterrupted(projectId)]);
    setResumable(new Set(ids ?? []));
    setInterrupted(list ?? []);
  }, [projectId, api]);

  useEffect(() => {
    void reload().catch(() => {});
  }, [reload, key]);

  // Stable, so the memoised worker cards don't re-render with the list.
  const resume = useCallback(
    async (w: WorkerView, note?: string): Promise<void> => {
      upsert(await window.greenlight.workersResume(w.id, note));
      await reload().catch(() => {});
    },
    [upsert, reload],
  );

  return {
    resumable,
    interrupted,
    resume,
    async resumeAll() {
      if (!projectId) return;
      const started = await window.greenlight.workersResumeAll(projectId);
      if (started.length) upsert(...started);
      await reload().catch(() => {});
    },
    async dismiss() {
      if (!projectId) return;
      setInterrupted([]);
      await window.greenlight.workersDismissInterrupted(projectId);
    },
  };
}

/** "2 workers stopped when Greenlight closed. Resume all · Dismiss". Never resumes on its own. */
export function InterruptedBanner({ state }: { state: ResumeState }): ReactElement | null {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const n = state.interrupted.length;
  if (n === 0) return null;
  const go = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(plainError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card resume-banner" role="status" data-testid="resume-banner">
      <span className="chip warn">Stopped</span>
      <span className="small grow">
        {interruptedSentence(n)} Their work so far is still in their folders.
      </span>
      <button type="button" className="btn primary small" onClick={() => void go(state.resumeAll)} disabled={busy}>
        {busy ? "Resuming…" : "Resume all"}
      </button>
      <button type="button" className="btn small" onClick={() => void go(state.dismiss)} disabled={busy}>
        Dismiss
      </button>
      <BannerDamage workers={state.interrupted} />
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Resume, and "Resume with a note…", on a stopped worker's card. */
export function ResumeControls({ worker: w, onResume, disabled }: { worker: WorkerView; onResume: (w: WorkerView, note?: string) => Promise<void>; disabled?: boolean }): ReactElement {
  const id = useId();
  const [withNote, setWithNote] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async (n?: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await onResume(w, n);
      setNote("");
      setWithNote(false);
    } catch (e) {
      setError(plainError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="resume-box" data-testid="resume">
      {withNote ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void go(note.trim() || undefined);
          }}
        >
          <label htmlFor={`${id}-note`} className="label">
            A note for your Claude (optional)
          </label>
          <textarea id={`${id}-note`} rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="worker-actions">
            <button type="submit" className="btn primary small" disabled={busy || disabled}>
              {busy ? "Resuming…" : "Resume"}
            </button>
            <button type="button" className="btn small" onClick={() => setWithNote(false)} disabled={busy}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="worker-actions">
          <button type="button" className="btn primary small" onClick={() => void go()} disabled={busy || disabled}>
            {busy ? "Resuming…" : "Resume"}
          </button>
          <button type="button" className="btn small" onClick={() => setWithNote(true)} disabled={busy || disabled}>
            Resume with a note…
          </button>
          <span className="muted small">Carries on where it left off, in the same folder.</span>
        </div>
      )}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** "Resumed after a crash at 7:44 PM" lines on the card, from the worker's resume history. */
export function ResumeHistory({ worker: w }: { worker: WorkerView }): ReactElement | null {
  const [records, setRecords] = useState<WorkerResumeRecord[]>([]);
  useEffect(() => {
    const api = typeof window !== "undefined" ? window.greenlight : undefined;
    if (!api?.workersResumes) return;
    let live = true;
    api.workersResumes(w.id).then(
      (r) => live && setRecords((cur) => (r?.length ? r : cur.length ? [] : cur)), // most have none: nothing to re-render
      () => {},
    );
    return () => {
      live = false;
    };
  }, [w.id, w.state]);
  if (!records.length) return null;
  return (
    <ul className="resume-history muted small" data-testid="resume-history">
      {records.map((r, i) => (
        <li key={i}>
          {r.afterCrash ? "Resumed after a crash" : "Resumed"} at {formatClockTime(r.at)}
          {r.fresh ? " (with a fresh Claude, as the old session was gone)" : ""}
          {r.note ? `. Your note: ${r.note}` : ""}
        </li>
      ))}
    </ul>
  );
}
