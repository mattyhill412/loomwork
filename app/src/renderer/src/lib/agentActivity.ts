// Turns a Claude run's stream events into short plain-English activity lines. Pure: no DOM, no bridge.
import type { AgentEvent, AgentEventMessage } from "@shared/ipc";

/** How many recent activities the log keeps. */
export const ACTIVITY_LOG_SIZE = 8;
/** Longest activity line before it's cut with an ellipsis. */
export const MAX_LINE = 80;

const cut = (s: string, max: number): string => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

/** "D:\\a\\b\\SeedCatalog.cs" → "SeedCatalog.cs". Very long names keep their start and their extension. */
export function shortPath(p: string, max = 40): string {
  const name = p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
  if (name.length <= max) return name;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 8 ? name.slice(dot) : "";
  return `${name.slice(0, max - ext.length - 1)}…${ext}`;
}

const str = (input: unknown, key: string): string | undefined => {
  if (!input || typeof input !== "object") return undefined;
  const v = (input as Record<string, unknown>)[key];
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
};

/** One activity line for a tool call. */
export function describeTool(name: string, input: unknown): string {
  switch (name) {
    case "Read": {
      const f = str(input, "file_path") ?? str(input, "path");
      return f ? `Reading ${shortPath(f)}` : "Reading a file";
    }
    case "Grep":
    case "Glob": {
      const q = str(input, "pattern") ?? str(input, "query");
      return q ? cut(`Searching the code for “${cut(q, 40)}”`, MAX_LINE) : "Searching the code";
    }
    case "Bash":
    case "PowerShell":
      return "Running a command";
    default:
      return cut(`Using ${name || "a tool"}`, MAX_LINE);
  }
}

/** First line of a text message that has words in it (skips code fences and bare JSON braces), trimmed. */
export function firstLine(text: string): string | null {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => /[\p{L}\p{N}]/u.test(l) && !l.startsWith("```"));
  return line ? cut(line, MAX_LINE) : null;
}

/** The activity line for an event, or null if the event isn't an activity (init, results, stderr, …). */
export function describeEvent(event: AgentEvent): string | null {
  if (event.kind === "tool_use") return describeTool(event.name, event.input);
  if (event.kind === "text") return firstLine(event.text);
  return null;
}

/** "1:24" (or "1:02:03" past an hour). */
export function formatElapsed(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export interface Activity {
  /** Increasing per tracked run, for React keys. */
  seq: number;
  text: string;
}

export interface ActivityState {
  /** True between start() and the run's result (or the caller's finish()). */
  armed: boolean;
  /** The agent being followed, once one with the prefix sent its init event. */
  agentId: string | null;
  /** Newest last, at most ACTIVITY_LOG_SIZE. */
  log: Activity[];
  /** Set once the run's result event arrives. */
  result: { isError: boolean; costUsd?: number; durationMs?: number; message?: string } | null;
}

export const IDLE_ACTIVITY: ActivityState = { armed: false, agentId: null, log: [], result: null };
export const START_ACTIVITY: ActivityState = { armed: true, agentId: null, log: [], result: null };

/**
 * Folds one agent event into the state. Follows the first agent whose id starts with `prefix` and sends
 * `init` after start; everything from other agents (and everything while not armed) is ignored.
 */
export function reduceActivity(state: ActivityState, msg: AgentEventMessage, prefix: string): ActivityState {
  if (!state.armed) return state;
  if (state.agentId === null) {
    if (msg.event.kind !== "init" || !msg.agentId.startsWith(prefix)) return state;
    return { ...state, agentId: msg.agentId };
  }
  if (msg.agentId !== state.agentId) return state;
  const ev = msg.event;
  if (ev.kind === "result") {
    const message = ev.isError ? (firstLine(ev.result ?? "") ?? undefined) : undefined;
    return { ...state, armed: false, result: { isError: ev.isError, costUsd: ev.costUsd, durationMs: ev.durationMs, message } };
  }
  const text = describeEvent(ev);
  if (!text) return state;
  const last = state.log[state.log.length - 1];
  if (last && last.text === text) return state; // a burst of identical calls reads as one activity
  const log = [...state.log, { seq: (last?.seq ?? 0) + 1, text }].slice(-ACTIVITY_LOG_SIZE);
  return { ...state, log };
}
