// test-speed: running a merge's tests at a level (full / quick / minimal), failing fast, and running EditMode and
// PlayMode at the same time in two copies when the engine has room for two runs.
import type { CheckSummary, IntegrateStage, TestRunResult } from "@shared/wave";
import type { QuickTestScope, SlowTest, TestCounts, TestLevel, TestingSummary } from "@shared/wave9";
import type { EnginePack } from "../contracts";

export const ALL_LEVELS: TestLevel[] = ["full", "quick", "minimal"];

/** Levels a pack supports: its own list, else all three with a quick hook, else full and minimal. */
export function supportedLevels(pack: EnginePack | null): TestLevel[] {
  if (!pack) return ["full", "minimal"];
  const own = pack.testLevels?.();
  if (own?.length) return ALL_LEVELS.filter((l) => own.includes(l) && (l !== "quick" || !!pack.quickTestFilter));
  return pack.quickTestFilter ? ALL_LEVELS : ["full", "minimal"];
}

/** The level to use: asked-for, else the plan task's, else the project default, else full; unsupported → full. */
export function resolveLevel(supported: TestLevel[], ...choices: (TestLevel | null | undefined)[]): TestLevel {
  const pick = choices.find((c): c is TestLevel => !!c) ?? "full";
  return supported.includes(pick) ? pick : "full";
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** True when a pack's runTests error means "this engine pack can't run tests". */
export const isNotSupported = (err: unknown): boolean => err instanceof Error && /not supported/i.test(err.message);

export interface ModeRunOptions {
  filter?: string;
  category?: string;
  signal?: AbortSignal;
}

function failedNames(s: CheckSummary): { names: string[]; rerunnable: boolean } {
  if (s.ok) return { names: [], rerunnable: false };
  if (s.failedTests?.length) return { names: [...new Set(s.failedTests)], rerunnable: true };
  const noTestsRan = s.tests !== undefined && s.tests.failed === 0 && s.errors.length === 0;
  return { names: noTestsRan ? [] : [s.headline], rerunnable: false };
}

/** Runs one test mode, then reruns its failures once: failures that pass the second time are flaky. */
export async function runTestMode(
  pack: EnginePack,
  path: string,
  mode: "edit" | "play",
  onRerun?: (names: string[]) => void,
  o: ModeRunOptions = {},
): Promise<TestRunResult> {
  const first: ModeRunOptions = {};
  if (o.filter) first.filter = o.filter;
  if (o.category) first.category = o.category;
  if (o.signal) first.signal = o.signal;
  const summary = await (Object.keys(first).length ? pack.runTests(path, mode, first) : pack.runTests(path, mode));
  const { names, rerunnable } = failedNames(summary);
  if (!names.length) return { mode, summary, flaky: [], failing: [] };
  if (!rerunnable || o.signal?.aborted) return { mode, summary, flaky: [], failing: names };
  onRerun?.(names);
  const rerun = await pack.runTests(path, mode, { filter: names.join(";"), ...(o.signal ? { signal: o.signal } : {}) });
  let again: Set<string>;
  if (rerun.ok) again = new Set();
  else if (rerun.failedTests?.length) again = new Set(rerun.failedTests);
  else again = new Set(names); // the rerun said nothing useful: assume they all still fail
  return { mode, summary, flaky: names.filter((n) => !again.has(n)), failing: names.filter((n) => again.has(n)) };
}

export interface LevelRun {
  /** Test runs in order (edit, then play). Undefined when the pack can't run tests at all. */
  results: TestRunResult[] | undefined;
  editMs: number | null;
  playMs: number | null;
  durationMs: number;
  parallel: boolean;
  playSkippedAfterEditFailed: boolean;
}

export interface LevelRunDeps {
  stage: (s: IntegrateStage, detail?: string) => void;
  /** A second copy of the merged project for PlayMode, for running both modes at once. Null/throw → one after the other. */
  secondCopy?: () => Promise<string | null>;
  /** Milliseconds clock (default Date.now). */
  clock?: () => number;
}

/** Runs the tests a level asks for. EditMode always runs first (or alongside); PlayMode is skipped when it fails. */
export async function runLevelTests(
  pack: EnginePack,
  path: string,
  level: TestLevel,
  quick: QuickTestScope | null,
  deps: LevelRunDeps,
): Promise<LevelRun> {
  const clock = deps.clock ?? Date.now;
  const t0 = clock();
  const stage = deps.stage;
  const wantPlay = level !== "minimal";
  const playOpts: ModeRunOptions = level === "quick" && quick ? { ...(quick.filter ? { filter: quick.filter } : {}), ...(quick.category ? { category: quick.category } : {}) } : {};
  const rerun = (label: string) => (names: string[]) => stage("rerunning", plural(names.length, `${label} test`));
  const done = (r: Omit<LevelRun, "durationMs">): LevelRun => ({ ...r, durationMs: clock() - t0 });

  let second: string | null = null;
  if (wantPlay && deps.secondCopy && (pack.parallelTestSlots?.() ?? 1) >= 2) {
    try {
      second = await deps.secondCopy();
    } catch {
      second = null; // couldn't make the copy: one after the other
    }
  }

  if (second) {
    const stop = new AbortController();
    stage("testing-edit");
    stage("testing-play", "at the same time as EditMode");
    const editStart = clock();
    let editMs = 0;
    let playMs = 0;
    const editP = runTestMode(pack, path, "edit", rerun("EditMode")).then((r) => {
      editMs = clock() - editStart;
      if (r.failing.length) stop.abort(); // fail fast: no point finishing PlayMode
      return r;
    });
    const playP = runTestMode(pack, second, "play", rerun("PlayMode"), { ...playOpts, signal: stop.signal }).then((r) => {
      playMs = clock() - editStart;
      return r;
    });
    const settled = await Promise.allSettled([editP, playP]);
    const [e, pl] = settled;
    if (e.status === "rejected") {
      stop.abort();
      if (isNotSupported(e.reason)) return done({ results: undefined, editMs: null, playMs: null, parallel: true, playSkippedAfterEditFailed: false });
      throw e.reason;
    }
    if (e.value.failing.length) {
      return done({ results: [e.value], editMs, playMs: null, parallel: true, playSkippedAfterEditFailed: true });
    }
    if (pl.status === "rejected") {
      if (isNotSupported(pl.reason)) return done({ results: [e.value], editMs, playMs: null, parallel: true, playSkippedAfterEditFailed: false });
      throw pl.reason;
    }
    return done({ results: [e.value, pl.value], editMs, playMs, parallel: true, playSkippedAfterEditFailed: false });
  }

  const results: TestRunResult[] = [];
  let editMs: number | null = null;
  let playMs: number | null = null;
  try {
    stage("testing-edit");
    const s = clock();
    results.push(await runTestMode(pack, path, "edit", rerun("EditMode")));
    editMs = clock() - s;
  } catch (err) {
    if (!isNotSupported(err)) throw err;
    return done({ results: undefined, editMs: null, playMs: null, parallel: false, playSkippedAfterEditFailed: false });
  }
  if (!wantPlay) return done({ results, editMs, playMs, parallel: false, playSkippedAfterEditFailed: false });
  if (results[0].failing.length) return done({ results, editMs, playMs, parallel: false, playSkippedAfterEditFailed: true });
  try {
    stage("testing-play");
    const s = clock();
    results.push(await runTestMode(pack, path, "play", rerun("PlayMode"), playOpts));
    playMs = clock() - s;
  } catch (err) {
    if (!isNotSupported(err)) throw err;
  }
  return done({ results, editMs, playMs, parallel: false, playSkippedAfterEditFailed: false });
}

const countsOf = (r: TestRunResult | undefined): TestCounts | null => (r?.summary.tests ? { ...r.summary.tests } : null);
const ran = (c: TestCounts | null): number | undefined => (c ? c.passed + c.failed : undefined);

/** Per-mode counts for the record. */
export function modeCounts(results: TestRunResult[] | undefined): { edit: TestCounts | null; play: TestCounts | null } {
  return { edit: countsOf(results?.find((r) => r.mode === "edit")), play: countsOf(results?.find((r) => r.mode === "play")) };
}

/** The 10 slowest tests across both modes' results files. */
export function slowestOf(results: TestRunResult[] | undefined, n = 10): SlowTest[] {
  const all: SlowTest[] = [];
  for (const r of results ?? []) for (const d of r.summary.durations ?? []) all.push({ name: d.name, seconds: d.seconds, mode: r.mode });
  return all.sort((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name)).slice(0, n);
}

/** The outcome's testing summary for a run that ran tests (or tried to). */
export function testingSummaryOf(
  level: TestLevel,
  run: LevelRun | null,
  quick: QuickTestScope | null,
  ok: boolean,
  playTotal: number | undefined,
): TestingSummary {
  const { edit, play } = modeCounts(run?.results);
  const t: TestingSummary = { level, ok, durationMs: run?.durationMs ?? 0 };
  const e = ran(edit);
  const p = ran(play);
  if (e !== undefined) t.editRan = e;
  if (p !== undefined) t.playRan = p;
  if (playTotal !== undefined) t.playTotal = playTotal;
  if (level === "quick" && quick) t.quick = quick;
  if (run?.playSkippedAfterEditFailed) t.playSkippedAfterEditFailed = true;
  if (run?.parallel) t.parallel = true;
  return t;
}
