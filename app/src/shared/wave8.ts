// Wave 8 contract: usage tracking for the user's AI plan. Append-only.
//
// Where the numbers come from:
//  - Claude Code writes a local session log for every run (including every run Greenlight starts), with token counts
//    per message. Greenlight reads ONLY the usage numbers, model, timestamp and ids from those logs, never message
//    text, and never Claude Code's credentials or settings files.
//  - Greenlight records which session ids it started and why (worker, planning, review, chat...), so its own use can
//    be broken down by project, wave and worker; the rest is "Claude Code outside Greenlight".
//  - Plan limits aren't published as token numbers and Greenlight never asks Anthropic's servers with the user's login,
//    so windows and warnings are estimates against the user's own warning lines.

/** Which Claude plan the user is on. Only changes labels, defaults and whether "API-equivalent cost" is a real bill. */
export type UsagePlan = "pro" | "max5" | "max20" | "team" | "enterprise" | "api" | "unknown";

/** Why Greenlight started a Claude run. "other" = Claude Code used outside Greenlight (or a session Greenlight didn't tag). */
export type UsageKind =
  | "worker"
  | "quick-change"
  | "planning"
  | "review"
  | "integrate"
  | "chat"
  | "explain"
  | "worker-check"
  | "project-setup"
  | "onboarding"
  | "other";

/** Token counts. Cache writes are split by lifetime because they're priced differently. */
export interface UsageTokens {
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
}

/** A sum over some set of messages. */
export interface UsageTotals extends UsageTokens {
  /** All tokens added up (input + output + cache writes + cache reads). */
  total: number;
  /** What these tokens would cost at API list prices, in USD. A real bill only on the "api" plan. */
  costUsd: number;
  messages: number;
  sessions: number;
}

/** Greenlight's record of a Claude run it started (written when the run's session id is known). */
export interface UsageRunTag {
  sessionId: string;
  kind: Exclude<UsageKind, "other">;
  projectId?: string;
  waveId?: number;
  workerId?: number;
  chatId?: number;
  /** Short human label, e.g. the worker slug, "Plan wave 3", the chat title. */
  label?: string;
  startedAt: string;
  /** Appended (usage-data): the chat's id when it isn't a number (Greenlight's chat ids are strings). */
  chatKey?: string;
}

/** A Claude 5-hour usage window: starts at the first message after the previous window ended, lasts 5 hours. */
export interface UsageWindow {
  start: string;
  end: string;
  /** True for the window containing "now" (it may have no messages yet only if none is active; then this is absent). */
  active: boolean;
  totals: UsageTotals;
  /** Of which Greenlight. */
  greenlight: UsageTotals;
}

export interface UsageBucket {
  /** Day (YYYY-MM-DD, local time), or the key of the breakdown row. */
  key: string;
  label: string;
  totals: UsageTotals;
  /** Per model id, for stacked charts. */
  byModel?: Record<string, UsageTotals>;
  /** Children for drill-down (project -> wave -> worker). */
  children?: UsageBucket[];
}

export type UsageRange = "today" | "7d" | "30d" | "all";

export interface UsageSummary {
  /** When the logs were last scanned. */
  scannedAt?: string;
  plan: UsagePlan;
  /** The current 5-hour window, if one is active. */
  window?: UsageWindow;
  /** Recent windows, newest first (up to 20). */
  recentWindows: UsageWindow[];
  /** Since the user's weekly reset if set, otherwise the last 7 days. */
  week: { start: string; end: string; totals: UsageTotals; greenlight: UsageTotals };
  today: UsageTotals;
  /** Tokens per hour over the last hour of activity in the current window (0 when idle). */
  burnPerHour: number;
  /** Warnings the user configured and how close they are (0..1+). */
  warnings: UsageWarningState[];
  /** True when Claude Code's log folder couldn't be found or read; the view explains. */
  logsMissing?: boolean;
  logsDir?: string;
}

export interface UsageReport {
  range: UsageRange;
  totals: UsageTotals;
  greenlight: UsageTotals;
  outside: UsageTotals;
  /** Per day in range, oldest first, with byModel. */
  days: UsageBucket[];
  /** Greenlight's use per project -> wave ("No wave" for quick changes, chats...) -> worker/run. */
  byProject: UsageBucket[];
  /** Per UsageKind (including "other"). */
  byKind: UsageBucket[];
  byModel: UsageBucket[];
}

export interface UsageSettings {
  plan: UsagePlan;
  /** Warn when the current 5-hour window passes this many tokens (null = off). */
  windowWarnTokens: number | null;
  /** Warn when the week passes this many tokens (null = off). */
  weekWarnTokens: number | null;
  /** Optional weekly reset, as shown by Claude Code's /usage: day 0-6 (Sunday = 0) and "HH:MM" local time. */
  weeklyReset: { day: number; time: string } | null;
  /** Also read Claude Code's logs for use outside Greenlight (default true). Off = only Greenlight's own sessions. */
  includeOutside: boolean;
  /**
   * Appended (usage-plus): count cache reads toward windows, the week and warnings (default false). Plan limits
   * probably don't weigh cache reads like fresh tokens, so by default only input + output + cache writes count.
   */
  countCacheReads?: boolean;
  /** Appended (usage-plus): hold new workers when the 5-hour window passes `pausePercent` % of the window line (default false). */
  pauseNearLine?: boolean;
  /** Appended (usage-plus): the percent of the window line that holds new workers (1-100, default 90). */
  pausePercent?: number;
}

export interface UsageWarningState {
  id: "window" | "week";
  limitTokens: number;
  usedTokens: number;
  /** used / limit. */
  ratio: number;
  level: "ok" | "near" | "over";
}

export interface UsageApi {
  usageSummary(): Promise<UsageSummary>;
  usageReport(range: UsageRange): Promise<UsageReport>;
  /** Scan the logs now (incremental). Resolves with the new summary. */
  usageRescan(): Promise<UsageSummary>;
  usageSettingsGet(): Promise<UsageSettings>;
  usageSettingsSave(s: UsageSettings): Promise<UsageSettings>;
  /** Pushed after each background scan that found new messages, and after settings change. */
  onUsageUpdate(listener: (s: UsageSummary) => void): () => void;
}

export const UsageChannels = {
  summary: "usage:summary",
  report: "usage:report",
  rescan: "usage:rescan",
  settingsGet: "usage:settingsGet",
  settingsSave: "usage:settingsSave",
  /** Push channel. Payload: UsageSummary. */
  update: "usage:update",
} as const;

// --- merge-status (appended): one authoritative "is a merge running in this project" status. ---

/** Whether a merge holds a project's one-merge-at-a-time lock right now. Not persisted: a restart means not running. */
export interface MergeStatus {
  running: boolean;
  /** The worker being merged (absent when not running). */
  workerId?: number;
  /** Its wave, when it has one. */
  waveId?: number;
  /** Short label: the worker's slug. */
  label?: string;
  /** ISO time the merge took the lock. */
  startedAt?: string;
}

/** Pushed on every lock take and release. */
export interface MergeStatusUpdate {
  projectId: string;
  status: MergeStatus;
}

export interface MergeStatusApi {
  mergeStatus(projectId: string): Promise<MergeStatus>;
  /** Pushed whenever a project's merge lock is taken or released. */
  onMergeStatus(listener: (u: MergeStatusUpdate) => void): () => void;
}

export const MergeStatusChannels = {
  get: "merge:status",
  /** Push channel. Payload: MergeStatusUpdate. */
  update: "merge:statusUpdate",
} as const;

// --- design-flow (appended): plans that survive leaving the Design view, and planning runs owned by main ---
import type { AgentEvent } from "./ipc";
import type { WavePlan } from "./wave";

/** A wave's stored plan (from the plans table), with the slugs already handed to workers. */
export interface StoredWavePlan {
  plan: WavePlan;
  launched: string[];
  /** planning-restart (appended): when the user first opened this plan; absent until they do. */
  reviewedAt?: string;
}

/** A planning run main is still working on. */
export interface PlanningRun {
  projectId: string;
  waveN: number;
  startedAt: string;
  /** The commander's agent id, once its Claude run has started. */
  agentId: string | null;
  /** The run's recent stream events, oldest first (at most 50), so a remounted view can rebuild its progress. */
  events: AgentEvent[];
}

export interface DesignFlowApi {
  /** The stored plan for a wave, or null. */
  designPlanGet(projectId: string, waveN: number): Promise<StoredWavePlan | null>;
  /** The planning runs in progress for a project. */
  designPlanning(projectId: string): Promise<PlanningRun[]>;
  /** Waits for the wave's planning run. Null if none is running; rejects with the run's error. */
  designPlanWait(projectId: string, waveN: number): Promise<WavePlan | null>;
  /** Saves edits to a not-yet-launched plan (answers to the commander's questions). Only for draft or planned waves. */
  designPlanSave(plan: WavePlan): Promise<void>;
}

export const DesignFlowChannels = {
  planGet: "design:planGet",
  planning: "design:planning",
  planWait: "design:planWait",
  planSave: "design:planSave",
} as const;
