// "Check on worker": asks main what a worker (and its merge) is doing and shows the answer under the card.
import { useEffect, useState, type ReactElement } from "react";
import type { WorkerCheckAction, WorkerCheckResult, WorkerCheckVerdict } from "@shared/wave6";
import { plainError } from "../../lib/format";

const VERDICT: Record<WorkerCheckVerdict, { text: string; tone: string }> = {
  working: { text: "Working", tone: "ok" },
  "waiting-for-you": { text: "Waiting for you", tone: "warn" },
  stalled: { text: "Stuck", tone: "bad" },
  merging: { text: "Merging", tone: "info" },
  done: { text: "Done", tone: "ok" },
  stopped: { text: "Stopped", tone: "idle" },
  unknown: { text: "Not sure", tone: "idle" },
};

/** "just now", "40 s ago", "3 min ago", "2 h ago". */
export function sinceText(iso: string | null, now: number): string | null {
  if (!iso) return null;
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  return `${Math.round(m / 60)} h ago`;
}

/** Re-renders every 30 s while `on`, so "3 min ago" stays true. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

export interface WorkerCheckState {
  result: WorkerCheckResult | null;
  checking: boolean;
  error: string | null;
  run: () => Promise<void>;
}

export function useWorkerCheck(workerId: number): WorkerCheckState {
  const [result, setResult] = useState<WorkerCheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (): Promise<void> => {
    setChecking(true);
    setError(null);
    try {
      setResult(await window.greenlight.workersCheck(workerId));
    } catch (e) {
      setError(plainError(e));
    } finally {
      setChecking(false);
    }
  };
  return { result, checking, error, run };
}

/** The small secondary button that starts (or repeats) a check. */
export function CheckButton({ check, className = "btn small" }: { check: WorkerCheckState; className?: string }): ReactElement {
  return (
    <button type="button" className={className} onClick={() => void check.run()} disabled={check.checking}>
      {check.checking ? "Checking…" : check.result ? "Check again" : "Check on worker"}
    </button>
  );
}

export interface WorkerCheckPanelProps {
  workerId: number;
  check: WorkerCheckState;
  /** "answer-question": take the user to the answer box. */
  onAnswer?: () => void;
  /** "retry-merge": start the merge again. */
  onRetryMerge?: () => void;
}

export function WorkerCheckPanel({ workerId, check, onAnswer, onRetryMerge }: WorkerCheckPanelProps): ReactElement | null {
  const now = useNow(check.result !== null);
  const [confirmPid, setConfirmPid] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const r = check.result;
  if (!r && !check.error) return null;
  if (!r) {
    return (
      <p className="error" role="alert">
        Couldn't check on the worker. {check.error}
      </p>
    );
  }
  const v = VERDICT[r.verdict];
  const last = sinceText(r.lastActivityAt, now);
  const checked = sinceText(r.checkedAt, now);
  const confirmProc = confirmPid !== null ? r.processes.find((p) => p.pid === confirmPid) : undefined;

  const act = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await fn();
    } catch (e) {
      setError(plainError(e));
    } finally {
      setBusy(false);
    }
  };

  const click = (a: WorkerCheckAction): void => {
    switch (a.action) {
      case "open-log":
        void act(() => window.greenlight.workersCheckOpen(workerId, "log"));
        break;
      case "open-worktree":
        void act(() => window.greenlight.workersCheckOpen(workerId, "worktree"));
        break;
      case "answer-question":
        onAnswer?.();
        break;
      case "retry-merge":
        onRetryMerge?.();
        break;
      case "stop-stuck-process":
        if (a.pid !== undefined) setConfirmPid(a.pid);
        break;
      default:
        break;
    }
  };

  const stop = (pid: number): Promise<void> =>
    act(async () => {
      setConfirmPid(null);
      await window.greenlight.workersStopStuck(workerId, pid);
      setNote(`Stopped Unity (pid ${pid}).`);
      await check.run();
    });

  const actions = r.actions.filter((a) => a.action !== "answer-question" || onAnswer).filter((a) => a.action !== "retry-merge" || onRetryMerge);

  return (
    <section className={`worker-check ${r.verdict}`} aria-label="Worker check">
      <div className="worker-check-top">
        <span className={`chip ${v.tone}`}>{v.text}</span>
        <b className="worker-check-headline">{r.headline}</b>
      </div>
      {r.details.length ? (
        <ul className="worker-check-details">
          {r.details.map((d, i) => (
            <li key={i}>{d}</li>
          ))}
        </ul>
      ) : null}
      {r.processes.length ? (
        <ul className="worker-check-procs" aria-label="Processes">
          {r.processes.map((p) => (
            <li key={p.pid} className={p.problem ? "problem" : undefined}>
              <span>{p.role}</span> <span className="mono muted">pid {p.pid}</span>
              {p.problem ? <span className="worker-check-problem">{p.problem}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="muted small">
        {last ? `Last activity ${last}. ` : ""}
        {checked === "just now" ? "Checked just now." : `Checked ${checked}.`}
      </p>
      {confirmPid !== null ? (
        <div className="worker-check-confirm" role="group" aria-label="Stop stuck process">
          <span className="small">
            Stop Unity (pid {confirmPid})?{" "}
            {confirmProc?.problem
              ? "It finished its work but didn't close. The merge will continue or report a result."
              : "The merge will continue or report a result."}
          </span>
          <div className="worker-actions">
            <button type="button" className="btn small" onClick={() => setConfirmPid(null)} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="btn small danger" onClick={() => void stop(confirmPid)} disabled={busy}>
              Stop it
            </button>
          </div>
        </div>
      ) : actions.length ? (
        <div className="worker-actions">
          {actions.map((a, i) =>
            a.action ? (
              <button
                key={i}
                type="button"
                className={`btn small${a.action === "stop-stuck-process" ? " danger" : ""}`}
                onClick={() => click(a)}
                disabled={busy}
              >
                {a.label}
              </button>
            ) : (
              <span key={i} className="muted small">
                {a.label}
              </span>
            ),
          )}
        </div>
      ) : null}
      {note ? <p className="small">{note}</p> : null}
      {check.error ? (
        <p className="error" role="alert">
          Couldn't check again. {check.error}
        </p>
      ) : null}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
