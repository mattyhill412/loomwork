// run-all-progress: the stage list and per-platform state of "Run all tests on dev", held in memory per project.
// The commander starts a tracker for each run and wraps the engine pack with it, so the stages come from the pack's
// own calls (check, parallelTestSlots, runTests) without changing how runLevelTests is called.
import type { CheckSummary } from "@shared/wave";
import type {
  PlatformProgress,
  PlatformState,
  RunAllProgress,
  RunAllStage,
  RunAllStep,
  RunAllStepState,
  TestCountProgress,
} from "@shared/wave10";
import type { EnginePack } from "../contracts";
import type { LevelRun } from "./testLevels";

type StepStage = RunAllStep["stage"];
type Mode = "edit" | "play";

const TEST_STAGE: Record<Mode, StepStage> = { edit: "edit-tests", play: "play-tests" };
const PLATFORM_KEY = { edit: "editMode", play: "playMode" } as const;
const isTestStage = (s: StepStage): boolean => s === "edit-tests" || s === "play-tests";
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export interface RunAllTracker {
  /** Starts a stage. A non-test stage ends every running stage; a test stage ends the non-test ones only. */
  stage(s: StepStage, detail?: string): void;
  /** The pack with check / parallelTestSlots / runTests reporting here. Everything else is the pack's own. */
  watch(pack: EnginePack): EnginePack;
  /** Settles both platforms from the finished run (null: tests never ran because the compile failed). */
  settle(run: LevelRun | null): void;
  /** Ends the run. `failedStage` is marked failed (e.g. compiling). */
  finish(ok: boolean, detail?: string, failedStage?: StepStage): void;
  /** Ends the run on an error: running stages and platforms are marked failed. */
  fail(err: unknown): void;
}

export interface RunAllHub {
  get(projectId: string): RunAllProgress | null;
  /** True while a run for the project hasn't finished. */
  running(projectId: string): boolean;
  subscribe(listener: (p: RunAllProgress) => void): () => void;
  start(projectId: string): RunAllTracker;
}

const clone = (p: RunAllProgress): RunAllProgress => JSON.parse(JSON.stringify(p)) as RunAllProgress;

export function createRunAllHub(now: () => Date, onProgress?: (p: RunAllProgress) => void): RunAllHub {
  const states = new Map<string, RunAllProgress>();
  const listeners = new Set<(p: RunAllProgress) => void>();
  const emit = (p: RunAllProgress): void => {
    const snap = clone(p);
    for (const l of [...listeners, ...(onProgress ? [onProgress] : [])]) {
      try {
        l(snap);
      } catch {
        // a broken listener must not break the run
      }
    }
  };

  return {
    get: (id) => {
      const p = states.get(id);
      return p ? clone(p) : null;
    },
    running: (id) => {
      const p = states.get(id);
      return !!p && p.stage !== "done" && p.stage !== "failed";
    },
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    start(projectId) {
      const at = (): string => now().toISOString();
      const t0 = at();
      const p: RunAllProgress = {
        projectId,
        stage: "latest-dev",
        startedAt: t0,
        stageStartedAt: t0,
        platforms: { editMode: { state: "waiting" }, playMode: { state: "waiting" } },
        steps: [],
      };
      states.set(projectId, p);
      const steps = p.steps!;
      const plat = (m: Mode): PlatformProgress => p.platforms![PLATFORM_KEY[m]]!;
      const step = (s: StepStage): RunAllStep | undefined => steps.find((x) => x.stage === s);
      const endStep = (x: RunAllStep, state: RunAllStepState, detail?: string): void => {
        if (x.state !== "running") return;
        x.state = state;
        x.finishedAt = at();
        if (detail) x.detail = detail;
      };
      const stepStateOf = (s: PlatformState): RunAllStepState => (s === "failed" ? "failed" : s === "skipped" ? "skipped" : "done");
      const setStage = (s: RunAllStage, detail?: string): void => {
        p.stage = s;
        p.stageStartedAt = at();
        if (detail) p.detail = detail;
        else delete p.detail;
      };

      const startStage = (s: StepStage, detail?: string): void => {
        if (step(s)?.state === "running") return;
        for (const x of steps) {
          if (x.state !== "running") continue;
          if (!isTestStage(s)) endStep(x, isTestStage(x.stage) ? stepStateOf(plat(x.stage === "edit-tests" ? "edit" : "play").state) : "done");
          else if (!isTestStage(x.stage)) endStep(x, "done");
        }
        const existing = step(s);
        if (existing) {
          existing.state = "running";
          existing.startedAt = at();
          delete existing.finishedAt;
        } else steps.push({ stage: s, state: "running", startedAt: at(), ...(detail ? { detail } : {}) });
        setStage(s, detail);
      };

      /** Ends a platform and its stage line. */
      const endPlatform = (m: Mode, state: PlatformState, detail?: string): void => {
        const pl = plat(m);
        const wasActive = pl.state === "running";
        pl.state = state;
        if (detail) pl.detail = detail;
        else delete pl.detail;
        if (wasActive || pl.startedAt) pl.finishedAt ??= at();
        const x = step(TEST_STAGE[m]);
        if (x) endStep(x, stepStateOf(state), detail);
      };
      const setCounts = (m: Mode, c: Partial<TestCountProgress> | undefined): void => {
        if (!c) return;
        const pl = plat(m);
        for (const k of ["passed", "failed", "skipped", "total"] as const) if (typeof c[k] === "number") pl[k] = c[k];
      };

      const tracker: RunAllTracker = {
        stage(s, detail) {
          startStage(s, detail);
          emit(p);
        },

        watch(pack) {
          const calls: Record<Mode, number> = { edit: 0, play: 0 };
          const w = Object.create(pack) as EnginePack;
          w.check = (path, o) => {
            tracker.stage("compiling");
            return o ? pack.check(path, o) : pack.check(path);
          };
          w.parallelTestSlots = () => {
            const n = pack.parallelTestSlots?.() ?? 1;
            // runLevelTests only asks when it may make a second copy: two free slots means it will.
            if (n >= 2 && !step("second-copy")) tracker.stage("second-copy");
            return n;
          };
          w.runTests = async (path, mode, o) => {
            const m: Mode = mode;
            const first = calls[m]++ === 0;
            const pl = plat(m);
            if (first) {
              pl.state = "running";
              pl.startedAt = at();
              startStage(TEST_STAGE[m]);
            } else {
              const n = o?.filter ? o.filter.split(";").length : 0;
              pl.detail = n ? `Rerunning ${plural(n, "failing test")}` : "Running again";
              const x = step(TEST_STAGE[m]);
              if (x) x.detail = pl.detail;
            }
            emit(p);
            const onProgress = (c: TestCountProgress): void => {
              if (plat(m).state !== "running" || !first) return;
              setCounts(m, c);
              emit(p);
            };
            let res: CheckSummary;
            try {
              res = await pack.runTests(path, m, { ...(o ?? {}), onProgress });
            } catch (err) {
              if (/not supported/i.test(message(err))) endPlatform(m, "skipped", "This engine can't run tests");
              else endPlatform(m, "failed", message(err));
              emit(p);
              throw err;
            }
            if (first) {
              setCounts(m, res.tests);
              if (res.ok) endPlatform(m, "done");
              else if (o?.signal?.aborted || res.headline === "Cancelled") endPlatform(m, "skipped", "Stopped: EditMode failed");
              else if (res.failedTests?.length) {
                pl.detail = `${plural(new Set(res.failedTests).size, "test")} failed, trying them again`;
              } else endPlatform(m, "failed", res.headline);
            } else if (res.ok) endPlatform(m, "done", "Failures passed on a second try (flaky)");
            else endPlatform(m, "failed", res.headline);
            emit(p);
            return res;
          };
          return w;
        },

        settle(run) {
          const second = step("second-copy");
          if (second) endStep(second, "done", run && !run.parallel ? "Couldn't use it, so the tests ran one after the other" : undefined);
          for (const m of ["edit", "play"] as const) {
            const pl = plat(m);
            const r = run?.results?.find((x) => x.mode === m);
            if (r) {
              if (pl.passed === undefined) setCounts(m, r.summary.tests);
              const failing = r.failing.length;
              if (failing) {
                if (pl.state !== "failed") endPlatform(m, "failed", `${plural(failing, "test")} failed`);
              } else if (pl.state === "running" || pl.state === "waiting") endPlatform(m, "done", r.flaky.length ? `${plural(r.flaky.length, "flaky test")} passed on a second try` : undefined);
              else if (pl.state === "failed") endPlatform(m, "done");
              continue;
            }
            if (pl.state === "done" || pl.state === "failed" || pl.state === "skipped") continue;
            const why = !run
              ? "Skipped: the project didn't compile"
              : run.results === undefined
                ? "This engine can't run tests"
                : m === "play" && run.playSkippedAfterEditFailed
                  ? "Skipped: EditMode failed"
                  : "Skipped";
            endPlatform(m, "skipped", why);
          }
          // A platform the run settled as failed after a passing state (or vice versa) updates its line too.
          for (const m of ["edit", "play"] as const) {
            const x = step(TEST_STAGE[m]);
            const st = plat(m).state;
            if (x && x.state !== "running" && (st === "done" || st === "failed" || st === "skipped")) x.state = stepStateOf(st);
          }
          emit(p);
        },

        finish(ok, detail, failedStage) {
          for (const x of steps) {
            if (x.stage === failedStage) {
              endStep(x, "failed", detail);
              x.state = "failed";
            }
            else endStep(x, "done");
          }
          p.finishedAt = at();
          setStage(ok ? "done" : "failed", detail);
          emit(p);
        },

        fail(err) {
          const why = message(err);
          for (const x of steps) endStep(x, "failed", why);
          for (const m of ["edit", "play"] as const) {
            const st = plat(m).state;
            if (st === "running") endPlatform(m, "failed", why);
            else if (st === "waiting") endPlatform(m, "skipped", "Skipped");
          }
          p.finishedAt = at();
          setStage("failed", why);
          emit(p);
        },
      };
      emit(p);
      return tracker;
    },
  };
}
