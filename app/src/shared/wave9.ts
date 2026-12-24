// Wave 9 contract: each task adds its own types in its own section below (append inside your section only, so the
// merges stay clean). Also append to ipc.ts / preload / mockBridge as usual. Never change another section.

// ---------- worker-lifecycle ----------
import type { WorkerView } from "./wave";

export interface WorkerLifecycleApi {
  /**
   * Throws a worker's work away for good: stops its agent if it's still going (only ever on the user's click), removes
   * its worktree (force) and deletes its task branch, and marks it "discarded". Refuses while a merge or test is running
   * for that worker, and for work that's already merged. Never touches the project's main checkout.
   */
  workersDiscard(workerId: number): Promise<WorkerView>;
}

export const WorkerLifecycleChannels = {
  discard: "workers:discard",
} as const;

/** Settings key: the version bump each quick change or manual edit asked for, by task branch ("task/<slug>"). */
export const quickBumpsKey = (projectId: string): string => `quick.bumps.${projectId}`;

// ---------- usage-plus ----------
import type { UsageKind, UsageTotals } from "./wave8";
import { PRODUCT_NAME } from "./wave14";

/** Whether new workers are being held because the 5-hour window is near the user's window line. */
export interface UsagePauseState {
  paused: boolean;
  /** Plain reason for the UI, e.g. "Waiting: your usage is near your 5-hour line. Resets in 1 h 12 min." */
  reason?: string;
  /** When the current window resets (ISO), while paused. */
  resetsAt?: string;
  /** Counted tokens in the window, the line, and the percent of it that pauses. */
  usedTokens?: number;
  limitTokens?: number;
  percent?: number;
}

/** One Claude run (or all runs of one worker) inside a wave. */
export interface WaveUsageRun {
  /** "worker:<id>" for a worker's runs (its own and its merge review), otherwise "<kind>:<label>". */
  key: string;
  label: string;
  kind: Exclude<UsageKind, "other">;
  workerId?: number;
  totals: UsageTotals;
}

/** Greenlight's use for one wave: everything tagged with the project and wave (planning, workers, reviews...). */
export interface WaveUsage {
  projectId: string;
  waveN: number;
  totals: UsageTotals;
  /** Biggest first. */
  runs: WaveUsageRun[];
}

export interface UsagePlusApi {
  usagePause(): Promise<UsagePauseState>;
  /** Pushed whenever the pause starts or ends. */
  onUsagePause(listener: (s: UsagePauseState) => void): () => void;
  usageForWave(projectId: string, waveN: number): Promise<WaveUsage>;
}

export const UsagePlusChannels = {
  pause: "usage:pause",
  /** Push channel. Payload: UsagePauseState. */
  pauseUpdate: "usage:pauseUpdate",
  forWave: "usage:forWave",
} as const;

// ---------- unity-sturdy ----------

declare module "./wave6" {
  interface AssetExportResult {
    /** Set when Unity finished the export but didn't close, so Greenlight closed it (the same note checks, tests and builds show). */
    note?: string;
  }
}

// ---------- planning-restart ----------

/** A planning run that was cut off when Greenlight closed. The wave stays draft until the user plans it again. */
export interface PlanningInterrupted {
  projectId: string;
  waveN: number;
  /** When the cut-off run started. */
  startedAt: string;
}

export interface PlanningRestartApi {
  /** Planning runs for a project that stopped when Greenlight closed (cleared when the wave is planned again). */
  designPlanInterrupted(projectId: string): Promise<PlanningInterrupted[]>;
  /** Remembers that the user opened this wave's plan, so "Start wave" is still offered after a restart. */
  designPlanReviewed(projectId: string, waveN: number): Promise<void>;
}

export const PlanningRestartChannels = {
  interrupted: "design:planInterrupted",
  reviewed: "design:planReviewed",
} as const;

/** The wave note when a planning run's result was found in its transcript at startup. */
export const PLAN_FINISHED_CLOSED_NOTE = `Finished while ${PRODUCT_NAME} was closed`;
/** What the Design view shows for an interrupted planning run. */
export const PLAN_INTERRUPTED_TEXT = `Planning stopped when ${PRODUCT_NAME} closed. Plan again?`;

// ---------- test-speed ----------

/** How thoroughly a merge is tested. "full" = what Greenlight does today. */
export type TestLevel = "full" | "quick" | "minimal";

/** Strongest first: a run at a level counts for every level at or below it. */
export const TEST_LEVEL_RANK: Record<TestLevel, number> = { full: 3, quick: 2, minimal: 1 };

/** True when a run at `have` covers a request for `want` (equal or higher). */
export const levelCovers = (have: TestLevel, want: TestLevel): boolean => TEST_LEVEL_RANK[have] >= TEST_LEVEL_RANK[want];

export const TEST_LEVEL_LABEL: Record<TestLevel, string> = { full: "Full", quick: "Quick", minimal: "Minimal" };

/** UI copy for each level. */
export const TEST_LEVEL_HELP: Record<TestLevel, string> = {
  full: "Full: every test. Slowest, safest.",
  quick: "Quick: only the tests for what changed. Faster, but a bug elsewhere could slip into dev.",
  minimal: "Minimal: compile and quick checks only. Fastest, riskiest.",
};

export const isTestLevel = (v: unknown): v is TestLevel => v === "full" || v === "quick" || v === "minimal";

/** Settings key for a project's default level ("Testing for merges"). */
export const defaultTestLevelKey = (projectId: string): string => `tests.defaultLevel.${projectId}`;

/** The category Quick skips. Tests opt in with `[Category("Slow")]`. */
export const SLOW_CATEGORY = "Slow";

/** What a quick run narrows PlayMode to (from the engine pack). */
export interface QuickTestScope {
  /** Engine test filter (Unity: `-testFilter`, `;`-separated regexes). Absent = every PlayMode test. */
  filter?: string;
  /** Engine test category (Unity: `-testCategory`, e.g. `!^Slow$`). */
  category?: string;
  /** Plain words for what ran, e.g. "Allies and Enemies tests, except Slow ones". */
  scope: string;
  /** Plain words for what was skipped, e.g. "Slow tests and other features". */
  skipped: string;
  /** The features the change touched (empty when it fell back to every feature). */
  features: string[];
}

/** How a merge was tested, for the outcome line and History. */
export interface TestingSummary {
  level: TestLevel;
  /** Set when the tests were skipped because this exact code already passed at an equal or higher level. */
  reused?: { level: TestLevel; finishedAt: string };
  /** EditMode / PlayMode tests that ran (absent when that mode didn't run). */
  editRan?: number;
  playRan?: number;
  /** PlayMode tests in the whole suite (from the last full run), when known. */
  playTotal?: number;
  /** Quick: what PlayMode was narrowed to. */
  quick?: QuickTestScope;
  /** EditMode failed, so PlayMode was skipped (fail fast). */
  playSkippedAfterEditFailed?: boolean;
  /** EditMode and PlayMode ran at the same time in two copies. */
  parallel?: boolean;
  ok: boolean;
  durationMs: number;
}

export interface TestCounts {
  passed: number;
  failed: number;
  skipped: number;
}

/** One recorded test run (a merge, or "Run all tests on dev"). */
export interface TestRunRecord {
  id: number;
  projectId: string;
  workerId: number | null;
  waveId: number | null;
  kind: "merge" | "dev";
  label: string | null;
  level: TestLevel;
  treeHash: string | null;
  edit: TestCounts | null;
  play: TestCounts | null;
  editMs: number | null;
  playMs: number | null;
  durationMs: number;
  ok: boolean;
  merged: boolean;
  /** Tests were skipped: the same tree already passed. */
  reused: boolean;
  scope: string | null;
  finishedAt: string;
}

/** One test from a results file, with how long it took. */
export interface SlowTest {
  name: string;
  seconds: number;
  mode: "edit" | "play";
}

/** "N merges since dev last passed every test". */
export interface TestSafetyNet {
  /** Merges since the last full pass that weren't tested at full (or were merged with failures). */
  mergesSinceFull: number;
  /** When dev last passed every test, if ever. */
  lastFullAt: string | null;
}

/** The Tests card: suite time over time and the slowest tests. */
export interface TestCreep {
  /** Full runs that ran tests, oldest first. */
  runs: { finishedAt: string; durationMs: number; editMs: number | null; playMs: number | null }[];
  /** The 10 slowest tests from the last full run. */
  slowest: SlowTest[];
}

/** What a testing control needs. */
export interface TestLevelChoice {
  /** The level a merge would use now (the plan task's, else the project default). */
  level: TestLevel;
  /** Levels the project's engine supports. */
  levels: TestLevel[];
}

export interface TestSpeedApi {
  /** The project's default ("Testing for merges"); Full until changed. */
  testDefaultLevel(projectId: string): Promise<TestLevel>;
  testSetDefaultLevel(projectId: string, level: TestLevel): Promise<TestLevel>;
  /** The level and choices for a worker's merge (with no worker: the project default). */
  testLevelChoice(projectId: string, workerId?: number): Promise<TestLevelChoice>;
  /** Recorded test runs, newest first. */
  testRuns(projectId: string, limit?: number): Promise<TestRunRecord[]>;
  testSafetyNet(projectId: string): Promise<TestSafetyNet>;
  /** Runs every test on dev in the integration copy (no merge) and records the run. */
  testRunAllOnDev(projectId: string): Promise<TestRunRecord>;
  testCreep(projectId: string): Promise<TestCreep>;
}

export const TestSpeedChannels = {
  defaultGet: "tests:defaultLevel",
  defaultSet: "tests:setDefaultLevel",
  choice: "tests:levelChoice",
  runs: "tests:runs",
  safetyNet: "tests:safetyNet",
  runAllOnDev: "tests:runAllOnDev",
  creep: "tests:creep",
} as const;

const num = (v: number): string => v.toLocaleString("en-US");

/** The merge outcome's testing line, e.g. "Quick test: 214 of 884 PlayMode tests ran, all passed. Skipped: Slow tests and other features." */
export function testingSentence(t: TestingSummary): string {
  if (t.reused) return `Tests skipped: this exact code already passed a ${TEST_LEVEL_LABEL[t.reused.level].toLowerCase()} test.`;
  const label = TEST_LEVEL_LABEL[t.level];
  if (t.playSkippedAfterEditFailed) return `${label} test: EditMode tests failed, so PlayMode tests didn't run.`;
  const result = t.ok ? "all passed" : "some failed";
  if (t.level === "minimal") {
    const edit = t.editRan !== undefined ? `${num(t.editRan)} EditMode tests ran, ${result}` : `compile ${t.ok ? "passed" : "failed"}`;
    return `Minimal test: ${edit}. Skipped: all PlayMode tests.`;
  }
  if (t.level === "quick" && t.quick) {
    const ran = t.playRan ?? 0;
    const of = t.playTotal !== undefined && t.playTotal >= ran ? `${num(ran)} of ${num(t.playTotal)}` : num(ran);
    const what = ran === 0 ? "no PlayMode tests matched the change" : `${of} PlayMode tests ran, ${result}`;
    return `Quick test: ${what}. Skipped: ${t.quick.skipped}.`;
  }
  const parts: string[] = [];
  if (t.editRan !== undefined) parts.push(`${num(t.editRan)} EditMode`);
  if (t.playRan !== undefined) parts.push(`${num(t.playRan)} PlayMode`);
  const body = parts.length ? `${parts.join(" and ")} tests ran, ${result}` : `compile ${t.ok ? "passed" : "failed"}`;
  return `${label} test: ${body}.${t.parallel ? " EditMode and PlayMode ran at the same time." : ""}`;
}

/** "3 merges since dev last passed every test.", or null when there's nothing to warn about. */
export function safetyNetSentence(s: TestSafetyNet): string | null {
  if (s.mergesSinceFull <= 0) return null;
  return `${s.mergesSinceFull} ${s.mergesSinceFull === 1 ? "merge" : "merges"} since dev last passed every test.`;
}

/** The copyable hint on the Tests card. */
export const SLOW_TEST_HINT = 'Mark slow tests with [Category("Slow")] so Quick skips them.';

// ---------- resume-workers ----------
// Workers cut off by a crash or a closed app (state "failed", or a queued/running row with no live agent) can be
// resumed in their own worktree: `--resume <session>` when the session is still there, else a fresh Claude that
// carries on from what's already in the folder. Never automatic: only on the user's click.

/** What the worker's agent is told when it's resumed (the user's optional note goes after it). */
export const RESUME_PROMPT =
  `You were interrupted (${PRODUCT_NAME} or the computer closed while you were working). Your work so far is in this worktree. ` +
  "Check git status and git log, then continue the task in .task/BRIEF.md from where you left off and finish with .task/REPORT.md.";

/** The note a resumed worker shows in its log until its Claude says something. */
export const RESUMED_AFTER_CRASH = "Resumed after a crash.";
export const RESUMED_NOTE = "Resumed.";
/** Shown when the old session was gone and a fresh Claude picked the work up. */
export const RESUMED_FRESH = "Its old session was gone, so a fresh Claude picked up the work in the same folder.";

/** One resume of a worker, oldest first (kept in the settings repo under `workers.resumes.<id>`). */
export interface WorkerResumeRecord {
  at: string;
  /** It had stopped because Greenlight (or the computer) closed while it ran. */
  afterCrash: boolean;
  /** The old session was gone, so a fresh agent started in the same worktree. */
  fresh?: boolean;
  note?: string;
}

/** The Workers card in Settings. */
export interface WorkerLimits {
  /** Workers' (and other app agents') Claude runs at once, 1–8. Default 4. */
  maxWorkers: number;
  /** Unity batch runs at once, 1–3. Default 2. */
  unityRuns: number;
  /** Free memory needed before a Unity run starts, in GB. Default 8. */
  unityFreeGb: number;
}

export const WORKER_LIMITS_DEFAULT: WorkerLimits = { maxWorkers: 4, unityRuns: 2, unityFreeGb: 8 };
export const WORKER_LIMITS_RANGE: Record<keyof WorkerLimits, { min: number; max: number }> = {
  maxWorkers: { min: 1, max: 8 },
  unityRuns: { min: 1, max: 3 },
  unityFreeGb: { min: 1, max: 64 },
};
/** Settings keys. */
export const WORKER_LIMIT_KEYS: Record<keyof WorkerLimits, string> = {
  maxWorkers: "workers.maxConcurrent",
  unityRuns: "unity.maxConcurrent",
  unityFreeGb: "unity.minFreeGb",
};

/** Clamps a partial set of limits onto `base` (non-numbers are ignored). */
export function clampLimits(base: WorkerLimits, p: Partial<Record<keyof WorkerLimits, unknown>>): WorkerLimits {
  const out = { ...base };
  for (const k of Object.keys(WORKER_LIMITS_RANGE) as (keyof WorkerLimits)[]) {
    const v = p[k];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    const r = WORKER_LIMITS_RANGE[k];
    out[k] = Math.min(r.max, Math.max(r.min, Math.round(v)));
  }
  return out;
}

/** How full the worker slots are right now. */
export interface WorkerUse {
  running: number;
  waiting: number;
  cap: number;
  /** Set while a Unity run (a check, test, export or build) can't start yet. */
  unityWait?: UnityWait;
}

export type UnityWait = { reason: "memory"; freeGb: number; needGb: number } | { reason: "slot"; runs: number };

/** "Unity is waiting for memory: 7.3 GB free, needs 8 GB". */
export function unityWaitSentence(w: UnityWait): string {
  if (w.reason === "slot") return "Unity is waiting for another Unity run to finish";
  return `Unity is waiting for memory: ${w.freeGb} GB free, needs ${w.needGb} GB`;
}

/** "3 of 4 running, 1 waiting". */
export function workerUseSentence(u: WorkerUse): string {
  return `${u.running} of ${u.cap} running${u.waiting > 0 ? `, ${u.waiting} waiting` : ""}`;
}

/** "2 workers stopped when Greenlight closed." */
export function interruptedSentence(n: number): string {
  return `${n} ${n === 1 ? "worker" : "workers"} stopped when ${PRODUCT_NAME} closed.`;
}

export interface ResumeWorkersApi {
  /** Resumes a failed (or orphaned) worker in its own worktree. Refuses merged, removed, discarded, active or folder-gone workers. */
  workersResume(workerId: number, note?: string): Promise<WorkerView>;
  /** Ids of this project's workers that can be resumed right now. */
  workersResumable(projectId: string): Promise<number[]>;
  /** Workers found "app closed while running" at startup and not yet resumed or dismissed (the Workers banner). */
  workersInterrupted(projectId: string): Promise<WorkerView[]>;
  /** Resumes every interrupted worker, one by one; extra ones wait for a free slot. */
  workersResumeAll(projectId: string): Promise<WorkerView[]>;
  /** Hides the banner (the workers stay failed and can still be resumed from their cards). */
  workersDismissInterrupted(projectId: string): Promise<void>;
  /** This worker's resumes, oldest first. */
  workersResumes(workerId: number): Promise<WorkerResumeRecord[]>;
  workerLimits(): Promise<WorkerLimits>;
  /** Applies live: raising a limit starts waiting work; lowering one never stops anything running. */
  workerLimitsSet(p: Partial<WorkerLimits>): Promise<WorkerLimits>;
  workerUse(): Promise<WorkerUse>;
}

export const ResumeWorkersChannels = {
  resume: "workers:resume",
  resumable: "workers:resumable",
  interrupted: "workers:interrupted",
  resumeAll: "workers:resumeAll",
  dismissInterrupted: "workers:dismissInterrupted",
  resumes: "workers:resumes",
  limitsGet: "workers:limits",
  limitsSet: "workers:setLimits",
  use: "workers:use",
} as const;

/** The note a worker gets when Greenlight finds it still "running" at startup (its agent died with the app). */
export const WORKER_APP_CLOSED = "app closed while running";
/** The Check on worker headline for such a worker. */
export const RESUME_VERDICT = `This worker stopped when ${PRODUCT_NAME} closed. Press Resume to carry on where it left off.`;
// ---------- update-notice ----------

/** Where Greenlight's releases live (the public project repo). package.json's `repository` overrides it. */
export const UPDATES_REPO_URL = "https://github.com/mattyhill412/loomwork.git";

/** The Settings card's line when the check fails (no access to the repo, or offline). */
export const UPDATE_CHECK_FAILED = "Couldn't check for updates (no access to the releases, or offline)";

/** What the update notice knows. Versions are shown without the "v" ("0.9.2"); tags keep it ("v0.9.2"). */
export interface UpdateState {
  /** This build, e.g. "0.9.0". */
  current: string;
  /** The newest released version seen, e.g. "0.9.2", or null before the first good check. */
  latest: string | null;
  latestTag: string | null;
  /** latest is newer than current. */
  available: boolean;
  /** The user hid the chip for this latest version (it comes back for a newer one). */
  dismissed: boolean;
  /** When the last check finished (ISO), good or not; null if never. */
  checkedAt: string | null;
  checking: boolean;
  /** Set when the last check failed; the chip stays hidden. */
  error: string | null;
  /** The release page for latestTag (opened by Download / What's new), or null. */
  releaseUrl: string | null;
}

export interface UpdatesApi {
  updatesState(): Promise<UpdateState>;
  /** Runs a check now (Settings "Check now"). Never throws for a failed check; it's in `error`. */
  updatesCheck(): Promise<UpdateState>;
  /** Hides the chip for this tag only. */
  updatesDismiss(tag: string): Promise<UpdateState>;
  /** Opens the latest release page in the browser. */
  updatesOpenRelease(): Promise<void>;
  onUpdatesState(listener: (s: UpdateState) => void): () => void;
}

export const UpdatesChannels = {
  state: "updates:state",
  check: "updates:check",
  dismiss: "updates:dismiss",
  openRelease: "updates:openRelease",
  stateUpdate: "updates:stateUpdate",
} as const;

/** "Update: 0.9.2" when the chip should show, else null. */
export function updateChipText(s: UpdateState | null): string | null {
  if (!s || !s.available || s.dismissed || s.error || !s.latest) return null;
  return `Update: ${s.latest}`;
}
