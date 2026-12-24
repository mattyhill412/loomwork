// Wave 2 contract: design doc → plan → workers → integrate. Written by the commander before Wave 2 so the
// commander, worker-manager, unity-pack and views-core tasks build against the same types.
// Append-only: add fields/channels, don't rename or remove.
import type { Bump } from "./version";

export type { Bump } from "./version";

/** A question the commander asks before or while planning. `pick` is the chosen option label (or free text). */
export interface CommanderQuestion {
  id: number;
  text: string;
  options: { label: string; recommended?: boolean; detail?: string }[];
  pick: string | null;
}

/** One task in a wave plan; becomes one worker. */
export interface PlannedTask {
  /** kebab-case, unique within the wave; becomes branch task/<slug>. */
  slug: string;
  goal: string;
  /** Folders/files this task owns (globs relative to the project root). */
  owns: string[];
  /** Interfaces it consumes from other tasks or the codebase. */
  uses: string[];
  /** Slug of a task that must be merged first, if any. */
  after?: string;
  /** True if the worker will leave steps for the commander to do in the engine editor. */
  editorSteps: boolean;
  bump: Bump;
  why: string;
  /** The full brief (markdown) the worker receives as .task/BRIEF.md. */
  brief: string;
}

export interface WavePlan {
  projectId: string;
  waveN: number;
  tasks: PlannedTask[];
  /** Plain-English checks the commander ran on the plan (no shared scene edits, shared files sequenced, ...). */
  checks: string[];
  versionImpact: { bump: Bump; why: string; from: string | null; next: string };
  questions: CommanderQuestion[];
}

export type WorkerState =
  | "queued" | "starting" | "running" | "blocked" | "done" | "failed" | "merged" | "removed"
  // Wave 7 (quick-changes): manual edits, which are workers with no agent and no wave.
  | "editing" | "compiling" | "compile-failed" | "testing" | "test-failed" | "discarded"
  // Wave 11 (done-check): wrote its report but didn't commit all its work.
  | "unfinished";

/** What the UI shows for one worker. */
export interface WorkerView {
  id: number;
  projectId: string;
  waveN: number | null;
  slug: string;
  branch: string;
  worktree: string;
  state: WorkerState;
  bump: Bump | null;
  why: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** Latest assistant text, trimmed, for the card. */
  lastText?: string;
  /** Set when state is "blocked": the question the worker needs answered. */
  blockedQuestion?: string;
  /** Contents of .task/REPORT.md once written. */
  report?: string;
  costUsd?: number;
}

export interface WaveSummary {
  projectId: string;
  n: number;
  status: "draft" | "planned" | "running" | "merging" | "shipped" | "abandoned";
  designText: string;
  createdAt: string;
  shippedAt: string | null;
  commit: string | null;
}

/** Result of the engine's compile/test check, as shown in the UI. */
export interface CheckSummary {
  ok: boolean;
  /** e.g. "Compile OK" or "3 compile errors". */
  headline: string;
  errors: { file?: string; line?: number; message: string }[];
  tests?: { passed: number; failed: number; skipped: number };
  logPath?: string;
}

export interface IntegrateOutcome {
  slug: string;
  /** The commander's plain-English review of the diff. */
  review: string;
  merged: boolean;
  conflicts?: string[];
  check?: CheckSummary;
}

export interface WaveApi {
  wavesList(projectId: string): Promise<WaveSummary[]>;
  /** Creates the wave if it doesn't exist yet. */
  wavesSaveDoc(projectId: string, waveN: number, designText: string): Promise<WaveSummary>;
  /** Asks the commander (the user's Claude Code) to plan the wave. Slow: tens of seconds to minutes. */
  commanderPlan(projectId: string, waveN: number): Promise<WavePlan>;
  /** Launches a worker per task (queued beyond the concurrency cap; `after` tasks wait for their dependency's merge). */
  commanderLaunch(plan: WavePlan): Promise<WorkerView[]>;
  /**
   * Reviews a finished worker, test-merges it in the integration worktree (check + tests), and only then merges into dev.
   * `force` merges even when checks/tests failed (the user's "Merge anyway").
   */
  commanderIntegrate(workerId: number, opts?: IntegrateOptions): Promise<IntegrateOutcome>;
  workersList(projectId: string): Promise<WorkerView[]>;
  /** Sends the user's answer to a blocked worker (resumes its session). */
  workersAnswer(workerId: number, answer: string): Promise<WorkerView>;
  /** Push updates (main → renderer). Returns an unsubscribe function. */
  onWorkerUpdate(listener: (w: WorkerView) => void): () => void;
}

export const WaveChannels = {
  wavesList: "waves:list",
  wavesSaveDoc: "waves:saveDoc",
  commanderPlan: "commander:plan",
  commanderLaunch: "commander:launch",
  commanderIntegrate: "commander:integrate",
  workersList: "workers:list",
  workersAnswer: "workers:answer",
  /** Push channel, main → renderer. Payload: WorkerView. */
  workerUpdate: "workers:update",
} as const;

// --- Wave 3 (v0.3.0 fixes) contract. Append-only. ---

export interface IntegrateOptions {
  /** Merge into dev even if the integration check or tests failed. */
  force?: boolean;
}

/** One engine test run on the test-merged integration worktree. */
export interface TestRunResult {
  mode: "edit" | "play";
  summary: CheckSummary;
  /** Full test names that failed, then passed when rerun: reported, but don't block. */
  flaky: string[];
  /** Full test names that failed and failed again on the rerun: these block the merge. */
  failing: string[];
}

export interface IntegrateOutcome {
  /** Test runs, in order (edit, then play). Absent when the engine pack has no tests or the check failed first. */
  tests?: TestRunResult[];
  /** True when dev was left untouched because the check or tests failed (pass `force` to merge anyway). */
  heldBack?: boolean;
}

/** Agent ids the commander gives its Claude Code runs: `${COMMANDER_AGENT_PREFIX.plan}<uuid>` etc. */
export const COMMANDER_AGENT_PREFIX = { plan: "commander-plan-", review: "commander-review-" } as const;

/** Whether the engine's agent rules are in the game project's CLAUDE.md. */
export interface ContextStatus {
  /** False when the project's engine has no pack (nothing to install). */
  supported: boolean;
  /** The marked Greenlight section exists in CLAUDE.md. */
  installed: boolean;
  /** The section matches what this version of Greenlight would write. */
  upToDate: boolean;
  /** Absolute path of the CLAUDE.md file. */
  file: string;
}

export interface ContextApi {
  contextStatus(projectId: string): Promise<ContextStatus>;
  /** Writes/updates the section (idempotent) and returns the files changed. Never commits. */
  contextInstall(projectId: string): Promise<{ changed: string[] }>;
}

export const ContextChannels = {
  status: "context:status",
  install: "context:install",
} as const;

// --- merge-gate (Wave 3): optional field appended by declaration merging. ---
export interface CheckSummary {
  /** Full names of the tests that failed (test runs only), for reruns via the `filter` option. */
  failedTests?: string[];
}

// --- merge-gate follow-up: integrate stage updates (push, main → renderer). Append-only. ---

/** Where a running commanderIntegrate is, in order. */
export type IntegrateStage = "reviewing" | "test-merging" | "checking" | "testing-edit" | "testing-play" | "rerunning" | "merging";

export interface IntegrateStageUpdate {
  workerId: number;
  stage: IntegrateStage;
  /** Extra context, e.g. "2 PlayMode tests" while rerunning. */
  detail?: string;
}

export interface IntegrateStageApi {
  /** Push updates while commanderIntegrate runs. Returns an unsubscribe function. */
  onIntegrateStage(listener: (u: IntegrateStageUpdate) => void): () => void;
}

export const IntegrateStageChannels = {
  /** Push channel, main → renderer. Payload: IntegrateStageUpdate. */
  stage: "commander:integrateStage",
} as const;

// --- merge-safety (Wave 6): optional field appended by declaration merging. ---
export interface CheckSummary {
  /** A plain note about how the run went, e.g. "Unity finished but didn't close; Greenlight closed it." */
  note?: string;
}

// --- merge-safety (Wave 6): one merge per project at a time, and recovering a merge the app closed during. ---
export interface WaveSummary {
  /** A plain note about the wave, e.g. that Greenlight closed during its last merge. */
  note?: string;
}

/** "7:44 PM" in local time (no locale quirks such as narrow no-break spaces). */
export function formatClockTime(at: Date | string): string {
  const d = typeof at === "string" ? new Date(at) : at;
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** Why a second merge can't start: shown as the error and as the disabled Merge button's tooltip. */
export const mergeRunningMessage = (startedAt: Date | string): string =>
  `A merge is already running for this project (started ${formatClockTime(startedAt)}).`;

/** The note on a wave whose merge was cut short because Greenlight closed. */
export const MERGE_INTERRUPTED_NOTE = `${PRODUCT_NAME} closed while a merge was running, so it didn't finish. Press Merge to try again.`;

// --- test-speed (Wave 9): optional fields appended by declaration merging. ---
import type { TestLevel, TestingSummary } from "./wave9";
import { PRODUCT_NAME } from "./wave14";
export interface IntegrateOptions {
  /** How thoroughly to test the merge. Default: the plan task's level, else the project default (Full). */
  testLevel?: TestLevel;
}
export interface IntegrateOutcome {
  /** How the merge was tested (absent when it never got to testing, e.g. a review verdict or conflicts). */
  testing?: TestingSummary;
}
export interface PlannedTask {
  /** Testing level for this task's merge, picked in the plan. Absent = the project default. */
  testLevel?: TestLevel;
}
export interface CheckSummary {
  /** Tests from the results file with their durations in seconds (test runs only). */
  durations?: { name: string; seconds: number }[];
  /** The whole run's duration in seconds, from the results file. */
  durationSec?: number;
}
