// Wave 10 contract (v0.9.2). Append-only. One section per task: add your types ONLY inside your own section.

// ---------- unity-settings ----------
// The Unity card in Settings: per-kind time limits and the second test copy.

export type UnityTimeoutKind = "compile" | "tests" | "build";

/** Defaults in minutes (mirrors DEFAULT_TIMEOUT_MINUTES in main/engines/unity/guard.ts). */
export const UNITY_TIMEOUT_DEFAULTS: Record<UnityTimeoutKind, number> = { compile: 20, tests: 45, build: 60 };
export const UNITY_TIMEOUT_RANGE = { min: 1, max: 600 } as const;

/** Settings key for "Run PlayMode tests in a second copy at the same time" ("true"/"false"; missing means on). */
export const UNITY_PARALLEL_TESTS_KEY = "unity.parallelTests";

export interface UnitySettings {
  /** Minutes per kind; null means use the default. */
  timeoutMinutes: Record<UnityTimeoutKind, number | null>;
  /** Run PlayMode tests in a second copy while EditMode runs. Default true. */
  parallelTests: boolean;
}

/** An inline error for a typed time limit, or null when it's fine (empty means default and is fine). */
export function unityTimeoutError(text: string): string | null {
  const t = text.trim();
  if (!t) return null;
  if (!/^\d+$/.test(t)) return "Use whole minutes, like 30.";
  const n = Number(t);
  if (n < UNITY_TIMEOUT_RANGE.min || n > UNITY_TIMEOUT_RANGE.max) return `Use ${UNITY_TIMEOUT_RANGE.min} to ${UNITY_TIMEOUT_RANGE.max} minutes.`;
  return null;
}

export interface UnitySettingsApi {
  unitySettingsGet(): Promise<UnitySettings>;
  /** Writes the limits (null clears a key, back to the default) and the second-copy switch; returns what's stored. */
  unitySettingsSave(s: UnitySettings): Promise<UnitySettings>;
}

export const UnitySettingsChannels = {
  get: "unity:settings",
  save: "unity:saveSettings",
} as const;

// ---------- run-all-progress ----------
// Progress of "Run all tests on dev", pushed on `testing:runAllProgress` and read with `runAllProgress(projectId)`.
// Held in main's memory only: a restart forgets it.

/** Where a "Run all tests on dev" run is. `done` and `failed` are final. */
export type RunAllStage = "latest-dev" | "second-copy" | "compiling" | "edit-tests" | "play-tests" | "reading" | "done" | "failed";

/** The plain-English name of each stage. */
export const RUN_ALL_STAGE_LABEL: Record<RunAllStage, string> = {
  "latest-dev": "Getting the latest dev",
  "second-copy": "Preparing the second copy",
  compiling: "Compiling",
  "edit-tests": "Running EditMode tests",
  "play-tests": "Running PlayMode tests",
  reading: "Reading results",
  done: "Done",
  failed: "Failed",
};

export type PlatformState = "waiting" | "running" | "done" | "failed" | "skipped";

/** One test platform (EditMode or PlayMode). Counts are only there when the engine said them; never guessed. */
export interface PlatformProgress {
  state: PlatformState;
  /** ISO time it started running. */
  startedAt?: string;
  /** ISO time it finished (done, failed or skipped after starting). */
  finishedAt?: string;
  passed?: number;
  failed?: number;
  skipped?: number;
  /** Tests in the run, when the engine knows it. */
  total?: number;
  /** e.g. "Rerunning 2 failing tests", "Skipped: EditMode failed". */
  detail?: string;
}

export type RunAllStepState = "running" | "done" | "failed" | "skipped";

/** One line of the stage list (appended optional detail on top of the brief's payload). */
export interface RunAllStep {
  stage: Exclude<RunAllStage, "done" | "failed">;
  state: RunAllStepState;
  startedAt: string;
  finishedAt?: string;
  detail?: string;
}

/** The `testing:runAllProgress` payload. */
export interface RunAllProgress {
  projectId: string;
  /** The latest stage (with EditMode and PlayMode at once: whichever started last). */
  stage: RunAllStage;
  detail?: string;
  /** ISO time the run started. */
  startedAt: string;
  /** ISO time the current stage started. */
  stageStartedAt: string;
  platforms?: { editMode?: PlatformProgress; playMode?: PlatformProgress };
  /** Every stage so far, in the order they started. */
  steps?: RunAllStep[];
  /** ISO time the run ended (done or failed). */
  finishedAt?: string;
}

/** Counts an engine reports while (or when) a test platform runs. */
export interface TestCountProgress {
  passed: number;
  failed: number;
  skipped: number;
  total?: number;
}

export interface RunAllProgressApi {
  /** The current or last run's progress for a project, or null (none since Greenlight started). */
  runAllProgress(projectId: string): Promise<RunAllProgress | null>;
  /** Pushed on every change. Returns an unsubscribe. */
  onRunAllProgress(listener: (p: RunAllProgress) => void): () => void;
}

export const RunAllProgressChannels = {
  get: "testing:runAllProgressGet",
  /** Push channel. Payload: RunAllProgress. */
  update: "testing:runAllProgress",
} as const;

// ---------- history-resumes ----------
import type { WorkerResumeRecord } from "./wave9";

/** Each worker's resumes, oldest first. Only ids that have at least one record are present. */
export type WorkerResumesMap = Record<number, WorkerResumeRecord[]>;

export interface HistoryResumesApi {
  /** Batched read of `workersResumes` for many workers at once (the History view). */
  workersResumesFor(workerIds: number[]): Promise<WorkerResumesMap>;
}

export const HistoryResumesChannels = {
  resumesFor: "workers:resumesFor",
} as const;

/** The most ids one `workers:resumesFor` call reads. */
export const RESUMES_FOR_MAX = 2000;

/** The History badge: "Resumed after a crash" (or "Resumed") for one, "Resumed ×2" for more. */
export function resumeBadgeText(records: readonly WorkerResumeRecord[]): string {
  if (records.length === 1) return records[0]!.afterCrash ? "Resumed after a crash" : "Resumed";
  return `Resumed ×${records.length}`;
}

/** The wave header line: "1 task resumed after a crash", "2 tasks resumed", or null when none. */
export function resumedTasksSentence(resumed: readonly (readonly WorkerResumeRecord[])[]): string | null {
  const tasks = resumed.filter((r) => r.length > 0);
  if (!tasks.length) return null;
  const crashed = tasks.filter((r) => r.some((x) => x.afterCrash)).length;
  const n = crashed || tasks.length;
  return `${n} ${n === 1 ? "task" : "tasks"} resumed${crashed ? " after a crash" : ""}`;
}

export {};
