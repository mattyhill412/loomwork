import { memo, useId, useState, type ReactElement } from "react";
import { COMMANDER_AGENT_PREFIX, type IntegrateOptions, type IntegrateOutcome, type WorkerView } from "@shared/wave";
import { useAgentActivity, type AgentActivity } from "../../state/agentActivity";
import { MergeProgress, useMergeProgress } from "./MergeProgress";
import { MergeOutcome } from "./MergeOutcome";
import { CheckButton, useWorkerCheck, WorkerCheckPanel } from "./WorkerCheck";
import { Expandable } from "../../shell/layout";
import type { MergeStatus } from "@shared/wave8";
import { BUMP_LABEL, formatCost, plainError, workerStateChip } from "../../lib/format";
import { TestLevelPicker, useTestLevel } from "../testing"; // test-speed
import { ResumeControls, ResumeHistory } from "./Resume"; // resume-workers
import { DamagedNote } from "./Damage"; // crash-scan

export interface WorkerCardProps {
  worker: WorkerView;
  outcome?: IntegrateOutcome;
  onAnswer: (worker: WorkerView, answer: string) => Promise<void>;
  onMerge: (worker: WorkerView, opts?: IntegrateOptions) => Promise<void>;
  /** Set while a merge runs in this project: why Merge is disabled (shown as its tooltip). */
  mergeBlocked?: string;
  /** The project's merge status (merge-status): a finished worker reads "Merge underway" while another one merges. */
  merge?: MergeStatus;
  /** worker-lifecycle: throws the worker's work away for good (workersDiscard). */
  onDiscard?: (worker: WorkerView) => Promise<void>;
  /** resume-workers: set when the worker stopped (crash, closed app or failure) and can carry on in its folder. */
  onResume?: (worker: WorkerView, note?: string) => Promise<void>;
}

/** Memoised: news about one worker re-renders its card, not the whole list. */
export const WorkerCard = memo(function WorkerCard({ worker: w, outcome, onAnswer, onMerge, mergeBlocked, merge: mergeStatus, onDiscard, onResume }: WorkerCardProps): ReactElement {
  const id = useId();
  const state = workerStateChip(w, mergeStatus);
  // Loomwork: a working worker's chip is the accent colour (the mockup's "Working"); every other tone is unchanged.
  const stateTone = state.tone === "info" && (w.state === "running" || w.state === "starting") ? "accent" : state.tone;
  const cost = formatCost(w.costUsd);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState<"answer" | "merge" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const review = useAgentActivity(COMMANDER_AGENT_PREFIX.review);
  // Its own merge, whether started here or elsewhere (another view, before a reload): show the stage line.
  const selfMerging = busy === "merge" || (mergeStatus?.running === true && mergeStatus.workerId === w.id);
  const check = useWorkerCheck(w.id);
  // test-speed: how thoroughly this worker's merge is tested (plan task's level, else the project default). Asked once it can merge.
  const testing = useTestLevel(w.state === "done" ? w.projectId : null, w.id);

  const run = async (kind: "answer" | "merge", fn: () => Promise<void>): Promise<void> => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
      if (kind === "answer") setAnswer("");
    } catch (e) {
      setError(plainError(e));
    } finally {
      setBusy(null);
    }
  };

  const merge = (opts?: IntegrateOptions): Promise<void> =>
    run("merge", async () => {
      review.start();
      try {
        // test-speed: the picked level, unless the caller chose one (e.g. "Merge again with full tests").
        const o = testing.picked ? { testLevel: testing.picked, ...opts } : opts;
        await onMerge(w, o);
      } finally {
        review.finish();
      }
    });

  return (
    <article className={`worker ${w.state}`} aria-labelledby={`${id}-slug`} data-testid={`worker-${w.slug}`}>
      <div className="worker-top">
        <h3 id={`${id}-slug`}>{w.slug}</h3>
        <span className={`chip ${stateTone}`}>{state.text}</span>
        {w.bump ? (
          <span className="chip plain neutral bump" title={w.why ?? undefined}>
            {BUMP_LABEL[w.bump]}
          </span>
        ) : null}
        <span className="spacer" />
        {cost ? (
          <span className="worker-cost mono" title="Cost reported by Claude Code">
            {cost}
          </span>
        ) : null}
        <CheckButton check={check} className={w.state === "blocked" || w.state === "done" ? "btn ghost" : "btn"} />
        {/* The card's main button matches its state: Answer when it needs you, Merge when it's ready. */}
        {w.state === "blocked" ? (
          <button type="button" className="btn primary" onClick={() => document.getElementById(`${id}-answer`)?.focus()} disabled={busy !== null}>
            Answer
          </button>
        ) : null}
        {w.state === "done" ? (
          <button
            type="button"
            className="btn primary"
            onClick={() => void merge()}
            disabled={busy !== null || mergeBlocked !== undefined}
            title={mergeBlocked}
          >
            {busy === "merge" ? "Testing the merge…" : "Merge"}
          </button>
        ) : null}
      </div>
      <dl className="worker-meta">
        <dt>Branch</dt>
        <dd className="mono">{w.branch}</dd>
        <dt>Worktree</dt>
        <dd className="mono">{w.worktree}</dd>
      </dl>
      {w.lastText ? (
        <Expandable className="log" label="Latest from the worker" noun="log">
          <div>{w.lastText}</div>
        </Expandable>
      ) : null}

      <ResumeHistory worker={w} />
      {onResume ? <DamagedNote worker={w} /> : null}
      {onResume ? <ResumeControls worker={w} onResume={onResume} disabled={busy !== null} /> : null}

      {w.state === "blocked" ? (
        <form
          className="blocked-box"
          onSubmit={(e) => {
            e.preventDefault();
            const a = answer.trim();
            if (a) void run("answer", () => onAnswer(w, a));
          }}
        >
          <b>{w.slug} needs an answer</b>
          <p>{w.blockedQuestion ?? "The worker is blocked but didn't say why. Open its report for details."}</p>
          <label htmlFor={`${id}-answer`} className="label">
            Your answer
          </label>
          <textarea id={`${id}-answer`} rows={3} value={answer} onChange={(e) => setAnswer(e.target.value)} />
          <div className="worker-actions">
            <button type="submit" className="btn primary small" disabled={busy !== null || !answer.trim()}>
              {busy === "answer" ? "Sending" : "Send answer"}
            </button>
          </div>
        </form>
      ) : null}

      {w.report && (w.state === "done" || w.state === "merged" || w.state === "failed" || w.state === "unfinished") ? (
        <details className="report" open={w.state === "done"}>
          <summary>Report</summary>
          <Expandable className="report-body" label="Report" noun="report">
            <pre>{w.report}</pre>
          </Expandable>
        </details>
      ) : null}

      {w.state === "done" ? (
        <div className="worker-actions merge-row">
          {/* test-speed: testing level for this merge */}
          <TestLevelPicker value={testing.level} levels={testing.levels} onChange={testing.setLevel} disabled={busy !== null} />
          <span className="muted small">
            The commander reviews the diff, tries the merge in a separate copy and runs the check and tests. dev only changes if they pass.
          </span>
        </div>
      ) : null}

      {selfMerging ? <OwnMergeProgress workerId={w.id} activity={review} /> : null}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      {onDiscard ? <ThrowAway worker={w} selfMerging={selfMerging} cardBusy={busy !== null} onDiscard={onDiscard} /> : null}
      <WorkerCheckPanel
        workerId={w.id}
        check={check}
        onAnswer={w.state === "blocked" ? () => document.getElementById(`${id}-answer`)?.focus() : undefined}
        onRetryMerge={w.state === "done" && busy === null && mergeBlocked === undefined ? () => void merge() : undefined}
      />
      {outcome ? (
        <MergeOutcome
          outcome={outcome}
          canForce={w.state === "done" && busy === null}
          forceBlocked={mergeBlocked}
          onForce={() => merge({ force: true })}
          onRetryFull={() => merge({ testLevel: "full" })}
        />
      ) : null}
    </article>
  );
});

/** Keeps the merge's clock out of the card, so a tick re-renders these lines only. */
function OwnMergeProgress({ workerId, activity }: { workerId: number; activity: AgentActivity }): ReactElement {
  return <MergeProgress progress={useMergeProgress(workerId, true)} activity={activity} />;
}

/** worker-lifecycle: finished, failed or blocked work that hasn't merged can be thrown away (worktree and branch go). */
const DISCARDABLE: readonly WorkerView["state"][] = ["done", "failed", "blocked", "unfinished"];

function ThrowAway({
  worker: w,
  selfMerging,
  cardBusy,
  onDiscard,
}: {
  worker: WorkerView;
  selfMerging: boolean;
  cardBusy: boolean;
  onDiscard: (w: WorkerView) => Promise<void>;
}): ReactElement | null {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!DISCARDABLE.includes(w.state)) return null;
  const blocked = selfMerging ? "It's being merged right now." : undefined;
  const go = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await onDiscard(w);
    } catch (e) {
      setError(plainError(e));
      setBusy(false);
    }
  };
  return (
    <div className="worker-actions" data-testid="throw-away">
      {confirm ? (
        <>
          <span className="small">Throw {w.slug} away? Its copy and branch are deleted. dev stays as it is.</span>
          <button type="button" className="btn small danger" onClick={() => void go()} disabled={busy || cardBusy || blocked !== undefined} title={blocked}>
            {busy ? "Throwing it away…" : "Throw it away"}
          </button>
          <button type="button" className="btn small" onClick={() => setConfirm(false)} disabled={busy}>
            Keep it
          </button>
        </>
      ) : (
        <button type="button" className="btn small" onClick={() => setConfirm(true)} disabled={cardBusy || blocked !== undefined} title={blocked}>
          Throw away
        </button>
      )}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
