// Live progress of a planning run that can be picked up again: main keeps the run going (and its recent events)
// when the Design view unmounts, so a remounted view resumes from a PlanningRun instead of starting blank.
import { useCallback, useEffect, useState } from "react";
import { COMMANDER_AGENT_PREFIX } from "@shared/wave";
import type { PlanningRun } from "@shared/wave8";
import { IDLE_ACTIVITY, reduceActivity, START_ACTIVITY, type ActivityState } from "../../lib/agentActivity";
import type { AgentActivity } from "../../state/agentActivity";

const PREFIX = COMMANDER_AGENT_PREFIX.plan;

interface Tracked extends ActivityState {
  startedAt: number | null;
  endedAt: number | null;
}

export interface PlanProgress extends AgentActivity {
  /** Whole seconds since start(), frozen at the result or finish(). */
  elapsed: number;
  /** Follows a run main is already working on, replaying the events it kept. */
  resume(run: PlanningRun): void;
}

/** Rebuilds the activity state for a run main reported, from its buffered events. */
export function resumeState(run: PlanningRun, at: number): Tracked {
  const startedAt = Number.isNaN(Date.parse(run.startedAt)) ? at : Math.min(at, Date.parse(run.startedAt));
  let s: ActivityState = run.agentId === null ? START_ACTIVITY : { ...START_ACTIVITY, agentId: run.agentId };
  if (run.agentId !== null) for (const event of run.events) s = reduceActivity(s, { agentId: run.agentId, event }, PREFIX);
  return { ...s, startedAt, endedAt: s.result ? at : null };
}

/** Like useAgentActivity(COMMANDER_AGENT_PREFIX.plan), plus resume(). */
export function usePlanProgress(): PlanProgress {
  const [s, setS] = useState<Tracked>({ ...IDLE_ACTIVITY, startedAt: null, endedAt: null });
  const [now, setNow] = useState(() => Date.now());

  useEffect(
    () =>
      window.greenlight.onAgentEvent((msg) =>
        setS((prev) => {
          const next = reduceActivity(prev, msg, PREFIX);
          if (next === prev) return prev;
          const endedAt = next.result && prev.endedAt === null ? Date.now() : prev.endedAt;
          return { ...next, startedAt: prev.startedAt, endedAt };
        }),
      ),
    [],
  );

  const ticking = s.startedAt !== null && s.endedAt === null;
  useEffect(() => {
    if (!ticking) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [ticking]);

  const start = useCallback(() => {
    const t = Date.now();
    setNow(t);
    setS({ ...START_ACTIVITY, startedAt: t, endedAt: null });
  }, []);
  const resume = useCallback((run: PlanningRun) => {
    const t = Date.now();
    setNow(t);
    setS(resumeState(run, t));
  }, []);
  const finish = useCallback(() => {
    const t = Date.now();
    setS((prev) => (prev.startedAt === null ? prev : { ...prev, armed: false, endedAt: prev.endedAt ?? t }));
  }, []);

  const end = s.endedAt ?? now;
  return {
    log: s.log,
    current: s.log[s.log.length - 1]?.text ?? null,
    elapsed: s.startedAt === null ? 0 : Math.max(0, Math.floor((end - s.startedAt) / 1000)),
    started: s.startedAt !== null,
    running: ticking,
    result: s.result,
    agentId: s.agentId,
    start,
    resume,
    finish,
  };
}
