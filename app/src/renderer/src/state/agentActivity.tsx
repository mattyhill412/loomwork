// Live activity of one Claude run, followed by agent-id prefix (e.g. COMMANDER_AGENT_PREFIX.plan).
import { useCallback, useEffect, useState } from "react";
import { IDLE_ACTIVITY, reduceActivity, START_ACTIVITY, type Activity, type ActivityState } from "../lib/agentActivity";

interface Tracked extends ActivityState {
  startedAt: number | null;
  endedAt: number | null;
}

export interface AgentActivity {
  /** Newest last, at most 8. */
  log: Activity[];
  /** The latest activity line, or null before the first one. */
  current: string | null;
  /** Whole seconds since start(), frozen at the result or finish(). */
  elapsed: number;
  /** True once start() has been called. */
  started: boolean;
  /** True from start() until the result or finish(). */
  running: boolean;
  /** The run's result event, once it arrives. */
  result: ActivityState["result"];
  /** The agent being followed, once it has started. */
  agentId: string | null;
  /** Clears everything and follows the next agent with the prefix that starts. Call it right before the IPC call. */
  start(): void;
  /** Stops following and freezes the timer (call when the IPC call settles; harmless after the result). */
  finish(): void;
}

/**
 * Follows the first agent whose id starts with `prefix` and sends `init` after start(). Ignores every other agent.
 * One run at a time per hook.
 */
export function useAgentActivity(prefix: string): AgentActivity {
  const [s, setS] = useState<Tracked>({ ...IDLE_ACTIVITY, startedAt: null, endedAt: null });
  const [now, setNow] = useState(() => Date.now());

  useEffect(
    () =>
      window.greenlight.onAgentEvent((msg) =>
        setS((prev) => {
          const next = reduceActivity(prev, msg, prefix);
          if (next === prev) return prev;
          const endedAt = next.result && prev.endedAt === null ? Date.now() : prev.endedAt;
          return { ...next, startedAt: prev.startedAt, endedAt };
        }),
      ),
    [prefix],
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
    finish,
  };
}
