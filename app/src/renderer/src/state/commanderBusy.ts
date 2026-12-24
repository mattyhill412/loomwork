// Which commander runs (plan, merge review) are going right now, from the agent event stream.
import { useEffect, useState } from "react";
import type { AgentEventMessage } from "@shared/ipc";
import { COMMANDER_AGENT_PREFIX } from "@shared/wave";

export type CommanderBusy = "planning" | "reviewing" | null;

/** Running commander agent ids → which kind of run they are. */
export type CommanderRuns = ReadonlyMap<string, Exclude<CommanderBusy, null>>;

const kindOf = (agentId: string): Exclude<CommanderBusy, null> | null =>
  agentId.startsWith(COMMANDER_AGENT_PREFIX.plan) ? "planning" : agentId.startsWith(COMMANDER_AGENT_PREFIX.review) ? "reviewing" : null;

/** init → running, result → done. Returns the same map when nothing changed. */
export function reduceCommanderRuns(runs: CommanderRuns, msg: AgentEventMessage): CommanderRuns {
  const kind = kindOf(msg.agentId);
  if (!kind) return runs;
  if (msg.event.kind === "init" && !runs.has(msg.agentId)) return new Map(runs).set(msg.agentId, kind);
  if (msg.event.kind === "result" && runs.has(msg.agentId)) {
    const next = new Map(runs);
    next.delete(msg.agentId);
    return next;
  }
  return runs;
}

/** A plan beats a review when both run. */
export function busyOf(runs: CommanderRuns): CommanderBusy {
  const kinds = new Set(runs.values());
  return kinds.has("planning") ? "planning" : kinds.has("reviewing") ? "reviewing" : null;
}

/** What the commander is doing now, or null when it's idle. */
export function useCommanderBusy(): CommanderBusy {
  const [runs, setRuns] = useState<CommanderRuns>(() => new Map());
  useEffect(() => window.greenlight.onAgentEvent((msg) => setRuns((prev) => reduceCommanderRuns(prev, msg))), []);
  return busyOf(runs);
}
