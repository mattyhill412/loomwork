// Live activity of one Claude run, followed by agent-id prefix (e.g. COMMANDER_AGENT_PREFIX.plan).
import { useCallback, useEffect, useState } from "react";
import { IDLE_ACTIVITY, reduceActivity, START_ACTIVITY, type Activity, type ActivityState } from "../lib/agentActivity";

export interface AgentActivity {
  /** Newest last, at most 8. */
  log: Activity[];
  /** The latest activity line, or null before the first one. */
  current: string | null;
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
  /** Stops following (call when the IPC call settles; harmless after the result). */
  finish(): void;
}

/**
 * Follows the first agent whose id starts with `prefix` and sends `init` after start(). Ignores every other agent.
 * One run at a time per hook.
 */
export function useAgentActivity(prefix: string): AgentActivity {
  const [s, setS] = useState<ActivityState>(IDLE_ACTIVITY);
  const [started, setStarted] = useState(false);

  // Listens only while following a run: a long list has one of these per card, and every agent's events reach each listener.
  const { armed } = s;
  useEffect(() => {
    if (!armed) return;
    return window.greenlight.onAgentEvent((msg) => setS((prev) => reduceActivity(prev, msg, prefix)));
  }, [armed, prefix]);

  const start = useCallback(() => {
    setStarted(true);
    setS(START_ACTIVITY);
  }, []);
  const finish = useCallback(() => setS((prev) => (prev.armed ? { ...prev, armed: false } : prev)), []);

  return {
    log: s.log,
    current: s.log[s.log.length - 1]?.text ?? null,
    started,
    running: armed,
    result: s.result,
    agentId: s.agentId,
    start,
    finish,
  };
}
