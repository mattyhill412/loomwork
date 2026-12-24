// Live progress of a running Merge: the integrate stage pushed by main, elapsed times, and the review's activity.
import { useEffect, useState, type ReactElement } from "react";
import type { IntegrateStage } from "@shared/wave";
import { formatElapsed } from "../../lib/agentActivity";
import type { AgentActivity } from "../../state/agentActivity";

export const STAGE_ORDER: IntegrateStage[] = ["reviewing", "test-merging", "checking", "testing-edit", "testing-play", "rerunning", "merging"];

export const STAGE_LABEL: Record<IntegrateStage, string> = {
  reviewing: "Reviewing the changes",
  "test-merging": "Trying the merge in a separate copy",
  checking: "Running the check",
  "testing-edit": "Running EditMode tests",
  "testing-play": "Running PlayMode tests",
  rerunning: "Rerunning failed tests",
  merging: "Merging into dev",
};

export interface MergeProgressState {
  stage: IntegrateStage | null;
  detail: string | null;
  /** Whole seconds in the current stage. */
  stageElapsed: number;
  /** Whole seconds since the merge started. */
  totalElapsed: number;
}

/** Follows commander:integrateStage for one worker while `active` (resets each time it turns on). */
export function useMergeProgress(workerId: number, active: boolean): MergeProgressState {
  const [s, setS] = useState<{ stage: IntegrateStage | null; detail: string | null; startAt: number; stageAt: number }>(() => {
    const t = Date.now();
    return { stage: null, detail: null, startAt: t, stageAt: t };
  });
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return;
    const t = Date.now();
    setNow(t);
    setS({ stage: null, detail: null, startAt: t, stageAt: t });
    const off = window.greenlight.onIntegrateStage((u) => {
      if (u.workerId !== workerId) return;
      const at = Date.now();
      setNow(at);
      setS((prev) => ({ ...prev, stage: u.stage, detail: u.detail ?? null, stageAt: at }));
    });
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      off();
      clearInterval(tick);
    };
  }, [workerId, active]);

  const secs = (from: number): number => Math.max(0, Math.floor((now - from) / 1000));
  return { stage: s.stage, detail: s.detail, stageElapsed: secs(s.stageAt), totalElapsed: secs(s.startAt) };
}

export function MergeProgress({ progress: p, activity }: { progress: MergeProgressState; activity: AgentActivity }): ReactElement {
  const label = p.stage ? `${STAGE_LABEL[p.stage]}${p.detail ? ` (${p.detail})` : ""}` : "Starting";
  return (
    <div className="muted small" role="status" aria-label="Merge progress">
      <div>
        <b data-testid="merge-stage">{label}</b>
        {p.stage ? (
          <>
            {" "}
            · <span data-testid="merge-stage-elapsed">{formatElapsed(p.stageElapsed)}</span>
          </>
        ) : null}
      </div>
      {p.stage === "reviewing" ? <div data-testid="merge-activity">{activity.current ?? "Waiting for your Claude"}</div> : null}
      <div>
        Total <span data-testid="merge-elapsed">{formatElapsed(p.totalElapsed)}</span>. Unity tests can take 10 minutes or more.
      </div>
    </div>
  );
}
