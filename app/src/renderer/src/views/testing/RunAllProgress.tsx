// run-all-progress: the stage list of "Run all tests on dev" (tick, spinner or cross, time per stage and in total)
// and one row per test platform. Main holds the progress, so leaving the view and coming back keeps it.
import { useEffect, useState, type ReactElement } from "react";
import "./testing.css";
import {
  RUN_ALL_STAGE_LABEL,
  type PlatformProgress,
  type RunAllProgress,
  type RunAllStep,
} from "@shared/wave10";
import { formatElapsed } from "../../lib/agentActivity";

const api = () => (typeof window !== "undefined" ? window.greenlight : undefined);

export const isRunAllRunning = (p: RunAllProgress | null): boolean => !!p && p.stage !== "done" && p.stage !== "failed";

/** The project's run-all progress: fetched on mount, then kept up to date by the push channel. */
export function useRunAllProgress(projectId: string | null | undefined): [RunAllProgress | null, (p: RunAllProgress | null) => void] {
  const [progress, setProgress] = useState<RunAllProgress | null>(null);
  useEffect(() => {
    setProgress(null);
    const a = api();
    if (!projectId || !a?.runAllProgress) return;
    let live = true;
    let pushed = false;
    const off = a.onRunAllProgress?.((p) => {
      if (!live || p.projectId !== projectId) return;
      pushed = true;
      setProgress(p);
    });
    a.runAllProgress(projectId).then(
      (p) => {
        if (live && !pushed) setProgress(p ?? null);
      },
      () => {},
    );
    return () => {
      live = false;
      off?.();
    };
  }, [projectId]);
  return [progress, setProgress];
}

/** Ticks once a second while `on`. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

const secs = (from: string | undefined, to: string | undefined, now: number): number => {
  if (!from) return 0;
  const end = to ? Date.parse(to) : now;
  return Math.max(0, Math.floor((end - Date.parse(from)) / 1000));
};

function Mark({ state }: { state: "running" | "done" | "failed" | "skipped" | "waiting" }): ReactElement {
  if (state === "running") return <span className="code-spinner run-all-mark" role="img" aria-label="Running" />;
  const [ch, label] = state === "done" ? ["✓", "Done"] : state === "failed" ? ["✕", "Failed"] : state === "skipped" ? ["–", "Skipped"] : ["○", "Waiting"];
  return (
    <span className={`run-all-mark ${state}`} role="img" aria-label={label}>
      {ch}
    </span>
  );
}

const PLATFORM_WORD: Record<PlatformProgress["state"], string> = {
  waiting: "Waiting",
  running: "Running…",
  done: "Done",
  failed: "Failed",
  skipped: "Skipped",
};

/** "412 of 880 done" / "880 passed, 2 failed" / nothing when no count is known (never guessed). */
export function platformCounts(p: PlatformProgress): string | null {
  if (p.passed === undefined && p.failed === undefined) return null;
  const passed = p.passed ?? 0;
  const failed = p.failed ?? 0;
  const ran = passed + failed + (p.skipped ?? 0);
  if (p.state === "running") return p.total ? `${ran} of ${p.total} done` : `${ran} done so far`;
  const parts = [`${passed} passed`];
  if (failed) parts.push(`${failed} failed`);
  if (p.skipped) parts.push(`${p.skipped} skipped`);
  return parts.join(", ");
}

function PlatformRow({ name, p, now }: { name: string; p: PlatformProgress; now: number }): ReactElement {
  const counts = platformCounts(p);
  const started = p.state !== "waiting" && !!p.startedAt;
  return (
    <li className={`run-all-platform ${p.state}`} data-testid={`run-all-${name}`}>
      <Mark state={p.state} />
      <b>{name}</b>
      <span>{PLATFORM_WORD[p.state]}</span>
      {counts ? <span>· {counts}</span> : null}
      {started ? <span className="muted">· {formatElapsed(secs(p.startedAt, p.finishedAt, now))}</span> : null}
      {p.detail ? <span className="muted">· {p.detail}</span> : null}
    </li>
  );
}

function StepRow({ step, now }: { step: RunAllStep; now: number }): ReactElement {
  return (
    <li className={`run-all-step ${step.state}`} data-testid={`run-all-step-${step.stage}`}>
      <Mark state={step.state} />
      <span>{RUN_ALL_STAGE_LABEL[step.stage]}</span>
      <span className="muted">{formatElapsed(secs(step.startedAt, step.finishedAt, now))}</span>
      {step.detail ? <span className="muted">· {step.detail}</span> : null}
    </li>
  );
}

/** The stage list, platform rows and total time. Stays on screen after the run until the next one starts. */
export function RunAllProgressView({ progress: p }: { progress: RunAllProgress }): ReactElement {
  const running = isRunAllRunning(p);
  const now = useNow(running);
  const steps = p.steps ?? [];
  const total = formatElapsed(secs(p.startedAt, p.finishedAt, now));
  const edit = p.platforms?.editMode;
  const play = p.platforms?.playMode;
  return (
    <div className="run-all-progress small" role="status" aria-label="Run all tests progress" data-testid="run-all-progress">
      <ol className="run-all-steps">
        {steps.length ? steps.map((s) => <StepRow key={s.stage} step={s} now={now} />) : <li className="muted">Waiting for the copy of dev…</li>}
        {p.stage === "done" || p.stage === "failed" ? (
          <li className={`run-all-step ${p.stage === "done" ? "done" : "failed"}`} data-testid="run-all-final">
            <Mark state={p.stage === "done" ? "done" : "failed"} />
            <b>{RUN_ALL_STAGE_LABEL[p.stage]}</b>
            {p.detail ? <span className="muted">· {p.detail}</span> : null}
          </li>
        ) : null}
      </ol>
      {edit || play ? (
        <ul className="run-all-platforms">
          {edit ? <PlatformRow name="EditMode" p={edit} now={now} /> : null}
          {play ? <PlatformRow name="PlayMode" p={play} now={now} /> : null}
        </ul>
      ) : null}
      <div className="muted">
        {running ? "Running for" : "Took"} <span data-testid="run-all-total">{total}</span>
        {running ? ". A full Unity run can take a long time." : "."}
      </div>
    </div>
  );
}
