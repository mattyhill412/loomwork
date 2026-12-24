// Wave 11 contract (v0.9.3). Append-only. One section per task: add your types ONLY inside your own section.

// ---------- wip-commits ----------

/** A worker's checkpoint commits start with this (case-insensitive), e.g. "wip: add the frog spawner". */
export const WIP_PREFIX = "wip:";

/** Trailer on a squashed commit naming the task branch tip it was made from, so removal still counts the branch as merged. */
export const SQUASH_TRAILER = "Squashed-from";

/** What the pre-merge squash did to a task branch (main/git/squash.ts). */
export interface WipSquash {
  /** The ref to merge: the task branch itself, or the temporary squashed branch. */
  ref: string;
  /** True when the branch had wip commits and `ref` is a temporary squashed branch. */
  squashed: boolean;
  /** How many wip commits were folded in (0 when not squashed). */
  wipCount: number;
  /** The squashed commit's message (without the trailer), when squashed. */
  message?: string;
}

// ---------- done-check ----------

/** A worker whose report is written but whose work isn't all committed is "unfinished", not "done" (WorkerState). */
export const UNFINISHED_STATE = "unfinished" as const;

/** What the worktree check found when the worker wrote its report. */
export interface DoneCheckFacts {
  /** Commits on the task branch since its merge base with dev. */
  commits: number;
  /** Changed or untracked (non-ignored) files, `.task/` left out. */
  uncommitted: number;
}

export const UNFINISHED_NO_COMMITS = "It wrote its report but didn't commit its work";
/** The worker card's note for an unfinished worker. */
export const unfinishedNote = (f: DoneCheckFacts): string =>
  f.commits === 0
    ? UNFINISHED_NO_COMMITS
    : `It wrote its report but left ${f.uncommitted} changed file${f.uncommitted === 1 ? "" : "s"} uncommitted`;
/** The default Resume prompt for an unfinished worker. */
export const UNFINISHED_RESUME_PROMPT = "Your report is written but your work isn't committed. Run the check, commit, then finish.";
/** Check on worker's headline, and the merge guard's refusal. */
export const UNFINISHED_VERDICT = "This worker finished writing but didn't commit its work. Press Resume and it will commit and finish.";

// ---------- test-timings ----------
// Per-test times (migration v8, test_case_times): which tests are slow, which are getting slower, and where the time goes.

export type TestPlatform = "EditMode" | "PlayMode";
export type TestCaseOutcome = "passed" | "failed" | "flaky";

/** How many recorded runs per project keep their per-test times. */
export const TEST_TIMES_KEEP_RUNS = 30;
/** "Getting slower": the recent window, the growth factor and the minimum growth in seconds. */
export const TEST_SLOWER_RECENT_RUNS = 3;
export const TEST_SLOWER_FACTOR = 1.5;
export const TEST_SLOWER_MIN_GROWTH_SEC = 0.5;

export type TestTrend = "up" | "down" | "flat";

/** One run on the suite-time chart (full runs that recorded per-test times), oldest first. */
export interface TestTimesRun {
  runId: number;
  finishedAt: string;
  /** Sum of every test's time in this run. */
  seconds: number;
  /** The run's wall-clock time. */
  durationMs: number;
  tests: number;
}

export interface SlowTestTime {
  name: string;
  fixture: string;
  platform: TestPlatform;
  seconds: number;
  /** Against this test's median over the earlier runs; null with no earlier runs. */
  trend: TestTrend | null;
}

/** A fixture or an area with its summed time in the latest full run. */
export interface TestTimeGroup {
  name: string;
  seconds: number;
  tests: number;
}

export interface SlowerTest {
  name: string;
  fixture: string;
  platform: TestPlatform;
  /** Median over the earlier runs. */
  beforeSec: number;
  /** Median over the last 3 runs. */
  afterSec: number;
}

export interface TestTimes {
  runs: TestTimesRun[];
  /** The 20 slowest tests in the latest full run. */
  slowest: SlowTestTime[];
  fixtures: TestTimeGroup[];
  areas: TestTimeGroup[];
  slower: SlowerTest[];
}

export interface TestTimesApi {
  testTimes(projectId: string): Promise<TestTimes>;
}

export const TestTimesChannels = {
  get: "tests:times",
} as const;

/** Splits a test's full name on dots outside parentheses and quotes (parameters like "(1.5f)" stay whole). */
export function splitTestName(name: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = "";
  for (const ch of name) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "." && depth === 0) {
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  return parts.filter((p) => p.length > 0);
}

/** The test's class, e.g. "PocketOrchard.Tests.Player.MoveTests.Jumps" → "PocketOrchard.Tests.Player.MoveTests". */
export function fixtureOf(name: string): string {
  const parts = splitTestName(name);
  return parts.length > 1 ? parts.slice(0, -1).join(".") : name;
}

/** The area: the first namespace segment after one named "Tests" ("PocketOrchard.Tests.Player.*" → "Player"), else the fixture's namespace. */
export function areaOf(name: string): string {
  const ns = splitTestName(name).slice(0, -2); // drop the test and its class
  const i = ns.findIndex((s) => s.toLowerCase() === "tests");
  if (i >= 0 && i + 1 < ns.length) return ns[i + 1]!;
  return ns.length ? ns.join(".") : "Other";
}

// ---------- crash-scan ----------
// After a PC crash, NTFS can leave recently written files empty or full of null bytes. Greenlight looks for them
// before a resume (the worker is told to rewrite them) and before a merge (the branch is refused).

/** "null-filled": all, or over 90% of the first 64 KB, is null (\0) bytes. "emptied": 0 bytes where git's earlier version wasn't. */
export type DamageProblem = "null-filled" | "emptied";

export interface DamagedFile {
  /** Repo-relative, forward slashes. */
  path: string;
  problem: DamageProblem;
  /** Optional: true when the damaged copy is committed on the branch (not just in the folder). */
  committed?: boolean;
}

export interface CrashScanApi {
  /** The worker's files that look damaged by a crash (empty list when none, or when its folder is gone). */
  workersIntegrity(workerId: number): Promise<DamagedFile[]>;
}

export const CrashScanChannels = {
  integrity: "workers:integrity",
} as const;

/** The worker card's note, e.g. "2 files damaged by the crash". */
export const damagedNote = (n: number): string => `${n} file${n === 1 ? "" : "s"} damaged by the crash`;

const damagedLine = (f: DamagedFile): string => `- ${f.path} (${f.problem === "emptied" ? "now empty" : "full of null bytes"})`;

export const DAMAGED_RESUME_INTRO = "These files were damaged by the crash and must be rewritten from scratch (don't trust their contents):";
/** The block added to a resume prompt. */
export const damagedResumeBlock = (files: readonly DamagedFile[]): string => [DAMAGED_RESUME_INTRO, ...files.map(damagedLine)].join("\n");

/** The merge guard's refusal. */
export const damagedMergeRefusal = (files: readonly DamagedFile[]): string =>
  `This branch has files damaged by a crash: ${files.map((f) => f.path).join(", ")}. Resume the worker to fix them.`;

/** Check on worker's headline. */
export const damagedVerdict = (n: number): string =>
  `${n === 1 ? "A file" : `${n} files`} in this worker's folder ${n === 1 ? "was" : "were"} damaged by a crash. Press Resume and it will rewrite ${n === 1 ? "it" : "them"}.`;
