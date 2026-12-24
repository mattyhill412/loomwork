// The commander: design doc → plan → launch workers → review, merge and check each one → ship the wave.
// Everything it touches is injected so tests can use temp repos, the fake claude and fake workers/engine packs.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { realPathOf } from "../paths/realPath";
import { join, resolve } from "node:path";
import { bumpVersion, highestBump, pendingVersion, type Bump } from "@shared/version";
import type {
  CheckSummary,
  IntegrateOptions,
  IntegrateOutcome,
  IntegrateStage,
  IntegrateStageUpdate,
  PlannedTask,
  TestRunResult,
  WavePlan,
  WaveSummary,
  WorkerView,
} from "@shared/wave";
import { MERGE_INTERRUPTED_NOTE, mergeRunningMessage } from "@shared/wave";
import type { MergeStatus } from "@shared/wave8";
import type { PlanningRun, StoredWavePlan } from "@shared/wave8";
import type { ClaudeCommand } from "../agents/exec";
import type { AgentRegistry } from "../agents/registry";
import type { AgentExit, PermissionMode, RunAgentOptions } from "../agents/runAgent";
import type { EnginePack, WorkerManager } from "../contracts";
import { git as realGit, type GitClient } from "../git";
import { dropSquashBranch, squashWipCommits } from "../git/squash"; // wip-commits
import type { WipSquash } from "@shared/wave11"; // wip-commits
import type { Project, Store, Wave } from "../store";
import {
  buildPlanPrompt,
  computeVersionImpact,
  extractJson,
  PLAN_SCHEMA,
  validatePlan,
} from "./plan";
import { plansRepo } from "./plansRepo";
import { latestRemoteVersion, unpushedShippedWaves } from "../release/pending";
import { acquireIntegrationLock } from "./integrationLock";
import { buildReviewPrompt, REVIEW_SCHEMA, reviewFromReply, type Review } from "./review";
import { mergeMessageFor } from "../quick/labels";
import { PLAN_FINISHED_CLOSED_NOTE, type PlanningInterrupted } from "@shared/wave9";
import {
  interruptedRuns,
  planningInterruptedKey,
  planningRunKey,
  planReviewedKey,
  recoverPlanningRuns,
  type PlanningRunRecord,
} from "./planningRestart";
// test-speed
import { defaultTestLevelKey, isTestLevel, type QuickTestScope, type TestLevel, type TestLevelChoice, type TestRunRecord, type TestingSummary } from "@shared/wave9";
import { testRunsRepo } from "../testruns/repo";
import { caseTimesOf } from "../testruns/times"; // test-timings
import { modeCounts, resolveLevel, runLevelTests, slowestOf, supportedLevels, testingSummaryOf, type LevelRun } from "./testLevels";
// run-all-progress
import type { RunAllProgress } from "@shared/wave10";
import { createRunAllHub } from "./runAllProgress";
import { UNFINISHED_VERDICT } from "@shared/wave11"; // done-check
import { damagedMergeRefusal } from "@shared/wave11"; // crash-scan
import { scanCommitted } from "../workers/integrity"; // crash-scan
import { LEGACY_PLAN_FINISHED_CLOSED_NOTE, PRODUCT_NAME } from "@shared/wave14";

/** Built-in tools the commander gets: reading only. */
export const READ_ONLY_TOOLS = "Read,Grep,Glob";
/** Permission mode for every commander run: plan mode never edits or runs anything. */
export const COMMANDER_PERMISSION_MODE: PermissionMode = "plan";

export interface CommanderDeps {
  store: Store;
  /** Commander runs go through the registry so they count against its cap. */
  registry: Pick<AgentRegistry, "start"> & Partial<Pick<AgentRegistry, "onEvent">>;
  /** Git client factory. Defaults to the real one. */
  git?: (repoPath: string) => GitClient;
  workers: WorkerManager;
  enginePackFor: (project: Project) => EnginePack | null;
  /** Resolves the user's claude (called per run). */
  claude: () => Promise<ClaudeCommand>;
  logsDir: string;
  /** Integration worktrees live at `<integrationRoot>/<project id>/_integrate`. */
  integrationRoot: string;
  now?: () => Date;
  model?: string;
  /** Called as commanderIntegrate moves through its stages (pushed to the renderer). Must not throw. */
  onStage?: (u: IntegrateStageUpdate) => void;
  /** test-speed: milliseconds clock for test timings (default Date.now). */
  clockMs?: () => number;
  /** test-speed: run EditMode and PlayMode at once in a second copy when the pack has room (default true). */
  parallelTests?: boolean;
  /** unity-settings: the `unity.parallelTests` setting, read live at each merge and run-all (false skips the second copy). */
  parallelTestsSetting?: () => boolean;
  /** run-all-progress: called on every change to a "Run all tests on dev" run's progress. Must not throw. */
  onProgress?: (p: RunAllProgress) => void;
}

export interface Commander {
  wavesList(projectId: string): WaveSummary[];
  wavesSaveDoc(projectId: string, waveN: number, designText: string): WaveSummary;
  commanderPlan(projectId: string, waveN: number): Promise<WavePlan>;
  commanderLaunch(plan: WavePlan): Promise<WorkerView[]>;
  /** `hooks.onStage` also gets this run's stage updates (manual edits forward them as their own stage line). */
  commanderIntegrate(workerId: number, opts?: IntegrateOptions, hooks?: IntegrateHooks): Promise<IntegrateOutcome>;
  /** The stored plan for a wave, if any. */
  getPlan(projectId: string, waveN: number): WavePlan | null;
  /** The version recommended when the wave shipped. */
  shippedVersion(projectId: string, waveN: number): string | null;
  integrationPath(projectId: string): string;
  /** merge-status: whether a merge holds this project's one-merge lock. In memory only, so a restart reads not running. */
  mergeStatus(projectId: string): MergeStatus;
  /** merge-status: called on every lock take and release. Returns an unsubscribe. */
  onMergeStatus(listener: (projectId: string, status: MergeStatus) => void): () => void;
  /** design-flow: the stored plan with its launched slugs, or null. */
  storedPlan(projectId: string, waveN: number): StoredWavePlan | null;
  /** design-flow: planning runs still going for a project (main owns them; leaving the view doesn't stop them). */
  planningRuns(projectId: string): PlanningRun[];
  /** design-flow: waits for a wave's planning run. Null if none is running. */
  waitForPlan(projectId: string, waveN: number): Promise<WavePlan | null>;
  /** design-flow: saves edits (question answers) to a plan that hasn't been launched. */
  savePlanEdits(plan: WavePlan): void;
  /** planning-restart: planning runs cut off when Greenlight closed (until the wave is planned again). */
  planningInterrupted(projectId: string): PlanningInterrupted[];
  /** planning-restart: remembers that the user opened the wave's plan (kept until it's replanned). */
  markPlanReviewed(projectId: string, waveN: number): void;
  /** test-speed: the level a worker's merge would use (with no worker: the project default) and the supported levels. */
  testLevelChoice(projectId: string, workerId?: number): TestLevelChoice;
  /** test-speed: runs every test on dev in the integration copy without merging, and records the run. */
  runAllTestsOnDev(projectId: string): Promise<TestRunRecord>;
  /** run-all-progress: the current or last "Run all tests on dev" progress (in memory; a restart forgets it). */
  runAllProgress(projectId: string): RunAllProgress | null;
  /** run-all-progress: called on every progress change. Returns an unsubscribe. */
  onRunAllProgress(listener: (p: RunAllProgress) => void): () => void;
}

/** How many recent stream events a planning run keeps for views that come back mid-run. */
export const PLANNING_EVENT_BUFFER = 50;

export interface IntegrateHooks {
  /** Called with each stage of this one run, after `deps.onStage`. Must not throw. */
  onStage?: (u: IntegrateStageUpdate) => void;
}

export class CommanderError extends Error {
  readonly name = "CommanderError";
}

/** Settings key holding a wave's merge in progress ({ prevStatus, startedAt }), so a restart can undo "merging". */
export const mergingKey = (projectId: string, waveN: number): string => `commander.merging.${projectId}.${waveN}`;
/** Settings key holding a wave's note (e.g. that its merge was interrupted). */
export const waveNoteKey = (projectId: string, waveN: number): string => `commander.waveNote.${projectId}.${waveN}`;

interface MergingRecord {
  prevStatus: Wave["status"];
  startedAt: string;
}

export function toWaveSummary(w: Wave, note?: string | null): WaveSummary {
  return {
    ...(note ? { note } : {}),
    projectId: w.project,
    n: w.n,
    status: w.status,
    designText: w.designText,
    createdAt: w.createdAt,
    shippedAt: w.shippedAt,
    commit: w.commit,
  };
}

interface ReplyResult {
  exit: AgentExit;
  /** `structured_output` from the result line, when --json-schema was honoured. */
  structured: unknown;
}

/** Reads `structured_output` from the run's transcript (the stream parser doesn't keep it). */
function readStructuredOutput(transcriptPath: string): unknown {
  if (!transcriptPath || !existsSync(transcriptPath)) return undefined;
  let found: unknown;
  for (const line of readFileSync(transcriptPath, "utf8").split(/\r?\n/)) {
    if (!line.includes('"result"')) continue;
    try {
      const msg = JSON.parse(line) as Record<string, unknown>;
      if (msg.type === "result" && msg.structured_output !== undefined && msg.structured_output !== null) {
        found = msg.structured_output;
      }
    } catch {
      // not JSON
    }
  }
  return found;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

// test-speed: the test-running helpers moved to ./testLevels (levels, fail fast, two copies at once).
export { runTestMode } from "./testLevels";

/**
 * True if two paths name the same folder. Compares real paths, so Windows 8.3 short names (C:\Users\RUNNER~1)
 * and git's long forms match, and so do a Mac's /var and /private/var. Falls back to a case-insensitive resolve when a
 * path doesn't exist (off Windows its existing parents are still resolved). Mac disks ignore case by default too.
 */
export function samePath(a: string, b: string): boolean {
  const real = (p: string): string => {
    if (process.platform !== "win32") return realPathOf(p);
    try {
      return realpathSync.native(p);
    } catch {
      return resolve(p);
    }
  };
  return real(a).toLowerCase() === real(b).toLowerCase();
}

/** `<integrationRoot>/<project id>/_integrate`: the commander's integration worktree (also used by builds). */
export const integrationPathFor = (integrationRoot: string, projectId: string): string => resolve(integrationRoot, projectId, "_integrate");

/**
 * Creates the integration worktree at `path` if needed (seeded by the engine pack), then checks out a detached dev.
 * Exported for main/builds, which builds in the same worktree.
 */
export async function ensureIntegrationWorktreeAt(
  gitFor: (p: string) => GitClient,
  p: Pick<Project, "path">,
  pack: EnginePack | null,
  path: string,
): Promise<string> {
  const main = gitFor(p.path);
  const known = (await main.worktreeList()).some((w) => samePath(w.path, path));
  if (!known) {
    if (existsSync(path)) {
      throw new CommanderError(`${path} exists but isn't a worktree of ${p.path}. Move it away and try again.`);
    }
    await main.worktreePrune();
    await main.run(["worktree", "add", "--detach", path, "dev"]);
    if (pack) await pack.prepareWorktree(p.path, path);
  }
  // Unity writes a .meta for every file that has none. Left behind here, it blocks git once the project (or the branch
  // being merged) adds its own. Only this copy is touched, and only .meta files git doesn't know, so Library/ stays.
  await gitFor(path).run(["clean", "-q", "-f", "--", ":(glob)Assets/**/*.meta"]);
  await gitFor(path).run(["checkout", "-q", "--detach", "-f", "dev"]);
  return path;
}

export function createCommander(deps: CommanderDeps): Commander {
  const { store, workers } = deps;
  const now = deps.now ?? (() => new Date());
  const gitFor = deps.git ?? ((p: string) => realGit(p));
  const plans = plansRepo(store.db, now);
  // test-speed
  const testRuns = testRunsRepo(store.db);
  const clockMs = deps.clockMs ?? Date.now;
  const runAllHub = createRunAllHub(now, deps.onProgress); // run-all-progress
  const defaultLevel = (projectId: string): TestLevel | null => {
    const v = store.settings.get<string>(defaultTestLevelKey(projectId));
    return isTestLevel(v) ? v : null;
  };
  const taskLevel = (w: WorkerView): TestLevel | undefined => {
    if (w.waveN === null) return undefined;
    const t = plans.get(w.projectId, w.waveN)?.plan.tasks.find((x) => x.slug === w.slug);
    return t?.testLevel && isTestLevel(t.testLevel) ? t.testLevel : undefined;
  };
  /** `<root>/<id>/_integrate-play`: the second copy PlayMode runs in while EditMode runs in the first. */
  const secondCopyPath = (projectId: string): string => resolve(integrationPath(projectId), "..", "_integrate-play");
  /** Projects with a commanderIntegrate running → when it started (and what). */
  const integrating = new Map<string, { since: Date; status: MergeStatus }>();
  const mergeListeners = new Set<(projectId: string, status: MergeStatus) => void>();
  const pushMergeStatus = (projectId: string): void => {
    const status = integrating.get(projectId)?.status ?? { running: false };
    for (const l of mergeListeners) {
      try {
        l(projectId, status);
      } catch {
        // a broken listener must not break the merge
      }
    }
  };
  /** design-flow: planning runs in flight, by `${project}:${wave}`. */
  const planningNow = new Map<string, { run: PlanningRun; promise: Promise<WavePlan> }>();
  const planKey = (projectId: string, waveN: number): string => `${projectId}:${waveN}`;
  const summary = (w: Wave): WaveSummary => toWaveSummary(w, store.settings.get<string>(waveNoteKey(w.project, w.n)));

  // A wave left "merging" means Greenlight closed mid-merge: put it back the way it was before, with a note.
  for (const p of store.projects.list()) {
    for (const w of store.waves.list(p.id)) {
      const key = mergingKey(p.id, w.n);
      const rec = store.settings.get<MergingRecord>(key);
      if (w.status === "merging") {
        const back = rec && rec.prevStatus !== "merging" ? rec.prevStatus : "running";
        store.waves.update(p.id, w.n, { status: back });
        store.settings.set(waveNoteKey(p.id, w.n), MERGE_INTERRUPTED_NOTE);
      }
      if (rec) store.settings.set(key, null);
    }
  }
  // planning-restart: a planning run still recorded was cut off by closing Greenlight. Never starts Claude.
  recoverPlanningRuns(store, plans, waveNoteKey);

  const project = (id: string): Project => {
    const p = store.projects.get(id);
    if (!p) throw new CommanderError(`Project ${id} not found.`);
    return p;
  };

  const integrationPath = (projectId: string): string => integrationPathFor(deps.integrationRoot, projectId);

  async function latestVersion(p: Project): Promise<string | null> {
    try {
      return (await gitFor(p.path).remoteVersions("origin"))[0] ?? null;
    } catch {
      return null; // no origin, or offline: treat as no versions yet
    }
  }

  /** Bumps of shipped waves not in the latest version branch yet (version impact counts them; see release/pending). */
  async function pendingBumps(p: Project, exceptWave: number): Promise<Bump[]> {
    try {
      const g = gitFor(p.path);
      const latest = await latestRemoteVersion(g, "origin");
      return (await unpushedShippedWaves(store, g, p.id, latest?.sha ?? null, exceptWave)).map((w) => w.bump);
    } catch {
      return []; // no origin, or offline: fall back to the latest version alone
    }
  }

  /** One read-only claude run. Extra flags go through the command's prefix args, which runAgent passes before its own. */
  async function ask(
    kind: string,
    cwd: string,
    prompt: string,
    schema: object,
    mcpConfig: string | null,
    usageTag?: RunAgentOptions["usageTag"],
    onId?: (id: string) => void,
  ): Promise<ReplyResult> {
    const base = await deps.claude();
    const claude: ClaudeCommand = {
      ...base,
      prefixArgs: [...(base.prefixArgs ?? []), "--tools", READ_ONLY_TOOLS, "--json-schema", JSON.stringify(schema)],
    };
    const opts: RunAgentOptions = {
      claude,
      prompt,
      cwd,
      logsDir: deps.logsDir,
      model: deps.model,
      permissionMode: COMMANDER_PERMISSION_MODE,
      ...(mcpConfig ? { strictMcpConfig: true, mcpConfig: [mcpConfig] } : {}),
      ...(usageTag ? { usageTag } : {}),
    };
    const id = `commander-${kind}-${randomUUID()}`;
    onId?.(id);
    const res = await deps.registry.start(id, { ...opts, runId: id }).done;
    if ("queued" in res) throw new CommanderError(`The commander's ${kind} run was cancelled.`);
    if (res.cancelled) throw new CommanderError(`The commander's ${kind} run was cancelled.`);
    if (res.error) throw new CommanderError(`Couldn't start Claude Code for the ${kind}: ${res.error}`);
    if (res.isError) {
      throw new CommanderError(
        `Claude Code reported an error during the ${kind}${res.result ? `: ${res.result}` : ""} (transcript: ${res.transcriptPath}).`,
      );
    }
    return { exit: res, structured: readStructuredOutput(res.transcriptPath) };
  }

  function setWave(projectId: string, waveN: number | null, patch: Parameters<Store["waves"]["update"]>[2]): void {
    if (waveN === null || !store.waves.get(projectId, waveN)) return;
    store.waves.update(projectId, waveN, patch);
  }

  const workersOfWave = (projectId: string, waveN: number): WorkerView[] =>
    workers.list(projectId).filter((w) => w.waveN === waveN && w.state !== "removed");

  const isMergedSlug = (projectId: string, waveN: number, slug: string): boolean =>
    workersOfWave(projectId, waveN).some((w) => w.slug === slug && w.state === "merged");

  /** Launches every task that hasn't been launched and whose dependency (if any) is merged. */
  async function launchReady(projectId: string, waveN: number): Promise<WorkerView[]> {
    const stored = plans.get(projectId, waveN);
    if (!stored) return [];
    const launched: WorkerView[] = [];
    for (const task of stored.plan.tasks) {
      const fresh = plans.get(projectId, waveN)!;
      if (fresh.launched.includes(task.slug)) continue;
      if (task.after !== undefined && !isMergedSlug(projectId, waveN, task.after)) continue;
      const view = await workers.launch(projectId, waveN, task);
      plans.markLaunched(projectId, waveN, task.slug);
      launched.push(view);
    }
    return launched;
  }

  function readBrief(w: WorkerView, task: PlannedTask | undefined): string | null {
    if (task) return task.brief;
    const p = join(w.worktree, ".task", "BRIEF.md");
    return w.worktree && existsSync(p) ? readFileSync(p, "utf8") : null;
  }

  function readReport(w: WorkerView): string | null {
    if (w.report) return w.report;
    const p = join(w.worktree, ".task", "REPORT.md");
    return w.worktree && existsSync(p) ? readFileSync(p, "utf8") : null;
  }

  const ensureIntegrationWorktree = (p: Project, pack: EnginePack | null): Promise<string> =>
    ensureIntegrationWorktreeAt(gitFor, p, pack, integrationPath(p.id));

  /** Best effort: aborts any merge, drops tracked changes and detaches at dev. Untracked files (Unity's Library/) stay. */
  async function resetIntegrationWorktree(path: string): Promise<void> {
    const g = gitFor(path);
    try {
      if ((await g.exec(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"])).code === 0) await g.exec(["merge", "--abort"]);
      await g.run(["reset", "-q", "--hard"]);
      await g.run(["checkout", "-q", "--detach", "-f", "dev"]);
    } catch {
      // The next ensureIntegrationWorktree checks out dev again.
    }
  }

  /** Plans a wave (the body of commanderPlan, which makes it one run per wave). */
  async function planWave(
    projectId: string,
    waveN: number,
    onId: (id: string, ctx: { latest: string | null; pendingBumps: Bump[] }) => void,
  ): Promise<WavePlan> {
    const p = project(projectId);
    const wave = store.waves.get(projectId, waveN);
    if (!wave) throw new CommanderError(`Wave ${waveN} doesn't exist yet. Save its design doc first.`);
    if (!wave.designText.trim()) throw new CommanderError(`Wave ${waveN} has no design text to plan from.`);
    if (wave.status !== "draft" && wave.status !== "planned") {
      throw new CommanderError(`Wave ${waveN} is ${wave.status}; only draft or planned waves can be (re)planned.`);
    }
    const claudeMdPath = join(p.path, "CLAUDE.md");
    const claudeMd = existsSync(claudeMdPath) ? readFileSync(claudeMdPath, "utf8") : null;
    const latest = await latestVersion(p);
    const pack = deps.enginePackFor(p);
    const mcp = pack ? await pack.commanderMcpConfig(p.path) : null;
    const pending = await pendingBumps(p, waveN);

    let previousErrors: string[] | undefined;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const prompt = buildPlanPrompt({ waveN, designText: wave.designText, claudeMd, latestVersion: latest, previousErrors });
      const { exit, structured } = await ask("plan", p.path, prompt, PLAN_SCHEMA, mcp, { kind: "planning", projectId: p.id, waveId: waveN, label: `Plan wave ${waveN}` }, (id) => onId(id, { latest, pendingBumps: pending }));
      let raw: unknown = structured;
      if (raw === undefined) {
        try {
          raw = extractJson(exit.result ?? "");
        } catch (err) {
          previousErrors = [err instanceof Error ? err.message : String(err)];
          continue;
        }
      }
      const v = validatePlan(raw);
      if (!v.ok) {
        previousErrors = v.errors;
        continue;
      }
      const plan: WavePlan = {
        projectId,
        waveN,
        tasks: v.plan.tasks,
        checks: v.plan.checks,
        versionImpact: computeVersionImpact(v.plan.tasks, latest, pending),
        questions: v.plan.questions,
      };
      plans.save(plan, { resetLaunched: true });
      store.settings.set(planReviewedKey(projectId, waveN), null);
      store.waves.update(projectId, waveN, { status: "planned" });
      return plan;
    }
    throw new CommanderError(
      `The commander's plan for wave ${waveN} was invalid twice, so nothing was saved:\n${(previousErrors ?? []).map((e) => `- ${e}`).join("\n")}`,
    );
  }

  function formatReview(r: Review): string {
    const verdict = r.verdict === "merge" ? "Verdict: merge." : "Verdict: needs changes.";
    const reasons = r.reasons.length > 0 ? `\n${r.reasons.map((x) => `- ${x}`).join("\n")}` : "";
    return `${r.review}\n\n${verdict}${reasons}`;
  }

  return {
    integrationPath,

    wavesList(projectId) {
      project(projectId);
      return store.waves.list(projectId).map(summary);
    },

    wavesSaveDoc(projectId, waveN, designText) {
      project(projectId);
      if (!Number.isInteger(waveN) || waveN < 0) throw new CommanderError(`Invalid wave number: ${waveN}`);
      const existing = store.waves.get(projectId, waveN);
      const w = existing
        ? store.waves.update(projectId, waveN, { designText })
        : store.waves.create({ project: projectId, n: waveN, designText });
      return summary(w);
    },

    getPlan: (projectId, waveN) => plans.get(projectId, waveN)?.plan ?? null,
    shippedVersion: (projectId, waveN) => plans.get(projectId, waveN)?.version ?? null,

    commanderPlan(projectId, waveN) {
      // One planning run per wave: asking again while it runs (e.g. after leaving and coming back) joins it.
      const key = planKey(projectId, waveN);
      const inFlight = planningNow.get(key);
      if (inFlight) return inFlight.promise;
      const run: PlanningRun = { projectId, waveN, startedAt: now().toISOString(), agentId: null, events: [] };
      // planning-restart: a new run replaces any interrupted one, and its plan hasn't been reviewed yet.
      const runKey = planningRunKey(projectId, waveN);
      store.settings.set(planningInterruptedKey(projectId, waveN), null);
      const oldNote = store.settings.get<string>(waveNoteKey(projectId, waveN));
      if (oldNote === PLAN_FINISHED_CLOSED_NOTE || oldNote === LEGACY_PLAN_FINISHED_CLOSED_NOTE) {
        store.settings.set(waveNoteKey(projectId, waveN), null);
      }
      const stopListening =
        deps.registry.onEvent?.((m) => {
          if (run.agentId === null || m.agentId !== run.agentId) return;
          run.events.push(m.event);
          if (run.events.length > PLANNING_EVENT_BUFFER) run.events.splice(0, run.events.length - PLANNING_EVENT_BUFFER);
        }) ?? (() => {});
      const promise = planWave(projectId, waveN, (id, ctx) => {
        run.agentId = id;
        run.events = []; // a retry is a new run
        const rec: PlanningRunRecord = {
          projectId,
          waveN,
          startedAt: run.startedAt,
          agentId: id,
          transcriptPath: join(deps.logsDir, `${id}.jsonl`),
          ...ctx,
        };
        store.settings.set(runKey, rec);
      }).finally(() => {
        store.settings.set(runKey, null);
        stopListening();
        planningNow.delete(key);
      });
      planningNow.set(key, { run, promise });
      return promise;
    },

    storedPlan(projectId, waveN) {
      const s = plans.get(projectId, waveN);
      if (!s) return null;
      const reviewedAt = store.settings.get<string>(planReviewedKey(projectId, waveN));
      return { plan: s.plan, launched: s.launched, ...(reviewedAt ? { reviewedAt } : {}) };
    },

    planningInterrupted(projectId) {
      project(projectId);
      return interruptedRuns(store, projectId);
    },

    markPlanReviewed(projectId, waveN) {
      project(projectId);
      if (!plans.get(projectId, waveN)) return; // nothing to review yet
      const key = planReviewedKey(projectId, waveN);
      if (!store.settings.get<string>(key)) store.settings.set(key, now().toISOString());
    },

    planningRuns(projectId) {
      return [...planningNow.values()]
        .filter((x) => x.run.projectId === projectId)
        .map((x) => ({ ...x.run, events: [...x.run.events] }));
    },

    async waitForPlan(projectId, waveN) {
      const inFlight = planningNow.get(planKey(projectId, waveN));
      return inFlight ? inFlight.promise : null;
    },

    savePlanEdits(plan) {
      const p = project(plan.projectId);
      const wave = store.waves.get(p.id, plan.waveN);
      if (!wave) throw new CommanderError(`Wave ${plan.waveN} doesn't exist.`);
      if (wave.status !== "draft" && wave.status !== "planned") {
        throw new CommanderError(`Wave ${plan.waveN} is ${wave.status}; its plan can't be changed now.`);
      }
      const stored = plans.get(p.id, plan.waveN);
      if (!stored) throw new CommanderError(`Wave ${plan.waveN} has no plan yet.`);
      // Only the answers change here; tasks and checks stay as the commander wrote them.
      const picks = new Map((plan.questions ?? []).map((q) => [q.id, q.pick]));
      plans.save({
        ...stored.plan,
        questions: stored.plan.questions.map((q) => (picks.has(q.id) ? { ...q, pick: picks.get(q.id) ?? null } : q)),
        // test-speed: each task's testing level (picked in the plan modal) is saved too.
        tasks: stored.plan.tasks.map((t) => {
          const edited = (plan.tasks ?? []).find((x) => x.slug === t.slug);
          if (!edited) return t;
          const { testLevel: _old, ...rest } = t;
          return isTestLevel(edited.testLevel) ? { ...rest, testLevel: edited.testLevel } : rest;
        }),
      });
    },

    async commanderLaunch(plan) {
      const p = project(plan.projectId);
      const wave = store.waves.get(p.id, plan.waveN);
      if (!wave) throw new CommanderError(`Wave ${plan.waveN} doesn't exist.`);
      if (wave.status === "shipped" || wave.status === "abandoned") {
        throw new CommanderError(`Wave ${plan.waveN} is ${wave.status}; it can't be launched.`);
      }
      // The UI may have edited the plan: validate it again and recompute the version impact.
      const v = validatePlan(plan);
      if (!v.ok) throw new CommanderError(`The plan isn't valid:\n${v.errors.map((e) => `- ${e}`).join("\n")}`);
      const checked: WavePlan = {
        ...plan,
        tasks: v.plan.tasks,
        versionImpact: computeVersionImpact(v.plan.tasks, plan.versionImpact?.from ?? (await latestVersion(p)), await pendingBumps(p, plan.waveN)),
      };
      plans.save(checked);
      store.waves.update(p.id, plan.waveN, { status: "running" });
      return launchReady(p.id, plan.waveN);
    },

    async commanderIntegrate(workerId, opts = {}, hooks = {}) {
      // One merge per project: check and claim synchronously, before anything awaits.
      const target = workers.get(workerId);
      const projectId = target?.projectId;
      if (target && projectId !== undefined) {
        const held = integrating.get(projectId);
        if (held) throw new CommanderError(mergeRunningMessage(held.since));
        const since = now();
        integrating.set(projectId, {
          since,
          status: { running: true, workerId, ...(target.waveN !== null ? { waveId: target.waveN } : {}), label: target.slug, startedAt: since.toISOString() },
        });
        pushMergeStatus(projectId);
      }
      try {
        return await integrateOne(workerId, opts, hooks);
      } finally {
        if (projectId !== undefined) {
          integrating.delete(projectId);
          pushMergeStatus(projectId);
        }
      }
    },

    mergeStatus(projectId) {
      return integrating.get(projectId)?.status ?? { running: false };
    },

    testLevelChoice(projectId, workerId) {
      const p = project(projectId);
      const levels = supportedLevels(deps.enginePackFor(p));
      const w = workerId !== undefined ? workers.get(workerId) : undefined;
      return { level: resolveLevel(levels, w ? taskLevel(w) : undefined, defaultLevel(p.id)), levels };
    },

    async runAllTestsOnDev(projectId) {
      const p = project(projectId);
      const ownPack = deps.enginePackFor(p);
      if (!ownPack) throw new CommanderError(`This project's engine can't run tests in ${PRODUCT_NAME}.`);
      const refusal = ownPack.runRefusal?.(); // mac-core
      if (refusal) throw new CommanderError(refusal);
      const held = integrating.get(p.id);
      if (held) throw new CommanderError(mergeRunningMessage(held.since));
      if (runAllHub.running(p.id)) throw new CommanderError("All tests are already running on dev. Wait for that run to finish.");
      // run-all-progress: the watched pack reports Compiling, the second copy and each test platform.
      const progress = runAllHub.start(p.id);
      const pack = progress.watch(ownPack);
      let releaseLock: () => void;
      try {
        releaseLock = await acquireIntegrationLock(integrationPath(p.id), "merge");
      } catch (err) {
        progress.fail(err);
        throw err;
      }
      let intPath: string | null = null;
      let second: string | null = null;
      try {
        progress.stage("latest-dev");
        intPath = await ensureIntegrationWorktree(p, pack);
        const check = await pack.check(intPath);
        const tree = await treeOf(intPath);
        let run: LevelRun | null = null;
        if (check.ok) {
          run = await runLevelTests(pack, intPath, "full", null, {
            stage: () => {},
            clock: clockMs,
            ...(deps.parallelTests === false || deps.parallelTestsSetting?.() === false ? {} : { secondCopy: async () => (second = await prepareSecondCopy(p, pack, null)) }),
          });
        }
        progress.settle(run);
        if (check.ok) progress.stage("reading");
        const failing = (run?.results ?? []).flatMap((t) => t.failing);
        const { edit, play } = modeCounts(run?.results);
        const record = testRuns.add({
          projectId: p.id,
          kind: "dev",
          label: "Run all tests on dev",
          level: "full",
          treeHash: tree,
          edit,
          play,
          editMs: run?.editMs ?? null,
          playMs: run?.playMs ?? null,
          durationMs: run?.durationMs ?? 0,
          ok: check.ok && failing.length === 0 && !run?.playSkippedAfterEditFailed,
          slowest: slowestOf(run?.results),
          cases: caseTimesOf(run?.results), // test-timings
          finishedAt: now().toISOString(),
        });
        if (!check.ok) progress.finish(false, check.headline, "compiling");
        else if (record.ok) progress.finish(true, "dev passed every test");
        else if (run?.results === undefined) progress.finish(false, "This engine can't run tests");
        else progress.finish(false, failing.length ? `${failing.length} test${failing.length === 1 ? "" : "s"} failed` : "Some tests didn't pass");
        return record;
      } catch (err) {
        if (runAllHub.running(p.id)) progress.fail(err);
        throw err;
      } finally {
        if (intPath) await resetIntegrationWorktree(intPath);
        if (second) await resetIntegrationWorktree(second);
        releaseLock();
      }
    },

    runAllProgress(projectId) {
      return runAllHub.get(projectId);
    },

    onRunAllProgress(listener) {
      return runAllHub.subscribe(listener);
    },

    onMergeStatus(listener) {
      mergeListeners.add(listener);
      return () => mergeListeners.delete(listener);
    },
  };

  /** test-speed: the merged tree's hash, for skipping an exact re-test. */
  async function treeOf(path: string): Promise<string | null> {
    try {
      return (await gitFor(path).run(["rev-parse", "--verify", "HEAD^{tree}"])).trim() || null;
    } catch {
      return null;
    }
  }

  /** test-speed: the second copy (seeded like the integration copy), detached at dev with `branch` test-merged in. */
  async function prepareSecondCopy(p: Project, pack: EnginePack, branch: string | null): Promise<string | null> {
    const path = await ensureIntegrationWorktreeAt(gitFor, p, pack, secondCopyPath(p.id));
    if (branch) {
      const trial = await gitFor(path).mergeNoFf(branch, `Test merge ${branch}`);
      if (!trial.ok) {
        await resetIntegrationWorktree(path);
        return null;
      }
    }
    return path;
  }

  /** crash-scan: throws the plain refusal when `ref` (vs its merge base with dev) has empty or null-filled files. */
  async function refuseDamaged(g: GitClient, ref: string): Promise<void> {
    const damaged = await scanCommitted(g, ref);
    if (damaged.length) throw new CommanderError(damagedMergeRefusal(damaged));
  }

  async function integrateOne(workerId: number, opts: IntegrateOptions, hooks: IntegrateHooks): Promise<IntegrateOutcome> {
    const force = opts.force === true;
    const stage = (s: IntegrateStage, detail?: string): void => {
      try {
        const u: IntegrateStageUpdate = { workerId, stage: s, ...(detail ? { detail } : {}) };
        deps.onStage?.(u);
        hooks.onStage?.(u);
      } catch {
        // a broken listener must not break the merge
      }
    };
    let intPath: string | null = null;
    let secondPath: string | null = null; // test-speed
    let squash: WipSquash | null = null; // wip-commits
    const w = workers.get(workerId);
    if (!w) throw new CommanderError(`Worker ${workerId} not found.`);
    // "testing": a manual edit (main/quick) runs its integration test through here.
    if (w.state === "unfinished") throw new CommanderError(UNFINISHED_VERDICT); // done-check
    if (w.state !== "done" && w.state !== "testing") throw new CommanderError(`Worker ${w.slug} is ${w.state}; only finished (done) workers can be integrated.`);
    const p = project(w.projectId);
    const branch = w.branch || `task/${w.slug}`;
    const stored = w.waveN !== null ? plans.get(p.id, w.waveN) : null;
    const task = stored?.plan.tasks.find((t) => t.slug === w.slug);
    const main = gitFor(p.path);
    const prevStatus = w.waveN !== null ? store.waves.get(p.id, w.waveN)?.status : undefined;
    const restore = (): void => {
      if (prevStatus && w.waveN !== null && store.waves.get(p.id, w.waveN)?.status === "merging") {
        setWave(p.id, w.waveN, { status: prevStatus === "merging" ? "running" : prevStatus });
      }
    };

    let releaseLock: (() => void) | null = null;
    if (w.waveN !== null && prevStatus) {
      // Remembered so a restart mid-merge can put the wave back (see the recovery at the top).
      const rec: MergingRecord = { prevStatus, startedAt: now().toISOString() };
      store.settings.set(mergingKey(p.id, w.waveN), rec);
      store.settings.set(waveNoteKey(p.id, w.waveN), null);
    }
    setWave(p.id, w.waveN, { status: "merging" });
    try {
      // crash-scan: refuse a branch with crash-damaged files before spending a review on it (checked again on mergeRef below).
      await refuseDamaged(main, branch);
      // 1. Review.
      stage("reviewing");
      const stat = await main.run(["diff", "--stat", "-M", `dev...${branch}`, "--"]);
      const diff = await main.diff("dev", branch);
      const cwd = w.worktree && existsSync(w.worktree) ? w.worktree : p.path;
      const prompt = buildReviewPrompt({ slug: w.slug, stat, diff, report: readReport(w), brief: readBrief(w, task) });
      const { exit, structured } = await ask("review", cwd, prompt, REVIEW_SCHEMA, null, { kind: "review", projectId: p.id, ...(w.waveN !== null ? { waveId: w.waveN } : {}), workerId, label: `Review ${w.slug}` });
      let review: Review;
      try {
        review = reviewFromReply(structured, exit.result);
      } catch (err) {
        throw new CommanderError(`Couldn't read the commander's review of ${w.slug}: ${err instanceof Error ? err.message : err}`);
      }
      const reviewText = formatReview(review);
      if (review.verdict !== "merge") {
        restore();
        return { slug: w.slug, review: reviewText, merged: false };
      }

      // The main checkout must be on dev: refuse before spending minutes on tests.
      const current = await main.currentBranch();
      if (current !== "dev") {
        throw new CommanderError(`The main checkout is on ${current ?? "a detached HEAD"}, not dev. Switch it to dev and try again.`);
      }

      // 2. Test-merge in the integration worktree (detached at dev), never the main checkout (its editor may be open).
      const pack = deps.enginePackFor(p);
      stage("test-merging");
      // The integration copy is shared with player builds: wait for a running build to finish first.
      releaseLock = await acquireIntegrationLock(integrationPath(p.id), "merge");
      intPath = await ensureIntegrationWorktree(p, pack);
      // Pre-merge steps, run in the integration copy. wip-commits: fold "wip:" checkpoints into one commit on a
      // temp branch (the task branch is left alone); `mergeRef` is what gets merged from here on.
      squash = await squashWipCommits(gitFor(intPath), { branch, slug: w.slug, report: readReport(w) });
      const mergeRef = squash.ref;
      await refuseDamaged(gitFor(intPath), mergeRef); // crash-scan: what actually gets merged
      const trial = await gitFor(intPath).mergeNoFf(mergeRef, `Test merge ${branch}`);
      if (!trial.ok) {
        restore();
        return {
          slug: w.slug,
          review: `${reviewText}\n\nThe merge hit conflicts and was aborted; dev is unchanged.`,
          merged: false,
          conflicts: trial.conflicts,
        };
      }

      // 3. Check, then 4. tests at the merge's level (skipped when the check fails or the pack can't run tests).
      if (pack) stage("checking");
      const check = pack ? await pack.check(intPath) : undefined;
      // test-speed: the level, an exact re-test skip, Quick's scope, fail fast and two copies at once.
      const level = resolveLevel(supportedLevels(pack), opts.testLevel, task?.testLevel, defaultLevel(p.id));
      let tests: TestRunResult[] | undefined;
      let testing: TestingSummary | undefined;
      let runId: number | null = null;
      if (pack) {
        const tree = await treeOf(intPath);
        const checkOk = !check || check.ok;
        const prior = tree && checkOk ? testRuns.passedTree(p.id, tree, level) : null;
        const lastPlay = testRuns.lastFull(p.id)?.play;
        const playTotal = lastPlay ? lastPlay.passed + lastPlay.failed + lastPlay.skipped : undefined;
        let run: LevelRun | null = null;
        let quick: QuickTestScope | null = null;
        if (prior) {
          testing = { level, reused: { level: prior.level, finishedAt: prior.finishedAt }, ok: true, durationMs: 0 };
        } else if (checkOk) {
          if (level === "quick" && pack.quickTestFilter) {
            const names = await main.run(["diff", "--name-only", `dev...${branch}`, "--"]);
            const changed = names.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
            quick = await pack.quickTestFilter(intPath, changed);
          }
          const packNow = pack;
          run = await runLevelTests(pack, intPath, level, quick, {
            stage,
            clock: clockMs,
            ...(deps.parallelTests === false || deps.parallelTestsSetting?.() === false ? {} : { secondCopy: async () => (secondPath = await prepareSecondCopy(p, packNow, mergeRef)) }),
          });
          tests = run.results;
        }
        if (!testing) {
          const failingNow = (tests ?? []).flatMap((t) => t.failing);
          const ok = checkOk && failingNow.length === 0 && !run?.playSkippedAfterEditFailed;
          testing = testingSummaryOf(level, run, quick, ok, playTotal);
        }
        const { edit, play } = modeCounts(tests);
        runId = testRuns.add({
          projectId: p.id,
          workerId: w.id,
          waveId: w.waveN,
          kind: "merge",
          label: w.slug,
          level: prior ? prior.level : level,
          treeHash: tree,
          edit,
          play,
          editMs: run?.editMs ?? null,
          playMs: run?.playMs ?? null,
          durationMs: run?.durationMs ?? 0,
          ok: testing.ok,
          reused: !!prior,
          scope: quick?.scope ?? null,
          slowest: slowestOf(tests),
          cases: caseTimesOf(tests), // test-timings
          finishedAt: now().toISOString(),
        }).id;
      }
      const failing = (tests ?? []).flatMap((t) => t.failing);
      const flaky = (tests ?? []).flatMap((t) => t.flaky);
      const extra = { ...(check ? { check } : {}), ...(tests ? { tests } : {}), ...(testing ? { testing } : {}) };

      const problems: string[] = [];
      if (check && !check.ok) problems.push(`the check fails (${check.headline})`);
      if (failing.length) problems.push(`${plural(failing.length, "test")} ${failing.length === 1 ? "fails" : "fail"}`);
      let text = reviewText;
      if (flaky.length) text += `\n\nFlaky (failed, then passed on a rerun): ${flaky.join(", ")}.`;

      // 5. Gate.
      if (problems.length && !force) {
        restore();
        return {
          slug: w.slug,
          review: `${text}\n\nNot merged: ${problems.join(" and ")} after merging. dev is unchanged.`,
          merged: false,
          heldBack: true,
          ...extra,
        };
      }
      if (problems.length) text += `\n\nMerged anyway: ${problems.join(" and ")} after merging.`;

      // Merge into dev in the main checkout.
      stage("merging");
      const merge = await main.mergeNoFf(mergeRef, mergeMessageFor(branch, w));
      if (!merge.ok) {
        restore();
        return {
          slug: w.slug,
          review: `${text}\n\nThe merge into dev hit conflicts and was aborted; dev is unchanged.`,
          merged: false,
          conflicts: merge.conflicts,
          ...extra,
        };
      }

      // Bookkeeping: mark merged, start dependants, ship when everything is in.
      if (runId !== null) testRuns.setMerged(runId); // test-speed: counts toward the safety net
      workers.markMerged(w.id);
      if (w.waveN !== null && stored) {
        setWave(p.id, w.waveN, { status: "running" });
        await launchReady(p.id, w.waveN);
        const all = stored.plan.tasks.every((t) => isMergedSlug(p.id, w.waveN!, t.slug));
        if (all) {
          // Same base as the plan's version impact: the latest pushed version after shipped-but-unpushed waves.
          const latest = await latestVersion(p);
          const base = latest === null ? null : pendingVersion(latest, await pendingBumps(p, w.waveN));
          const version = bumpVersion(base, highestBump(stored.plan.tasks.map((t) => t.bump)));
          store.waves.update(p.id, w.waveN, { status: "shipped", shippedAt: now().toISOString(), commit: merge.commit });
          plans.setVersion(p.id, w.waveN, version);
        }
      } else {
        restore();
      }
      return { slug: w.slug, review: text, merged: true, ...extra };
    } catch (err) {
      restore();
      throw err;
    } finally {
      // 6. Leave the integration worktree on a clean, detached dev whatever happened.
      if (intPath) await resetIntegrationWorktree(intPath);
      if (secondPath) await resetIntegrationWorktree(secondPath); // test-speed
      await dropSquashBranch(main, squash); // wip-commits
      releaseLock?.();
      if (w.waveN !== null) store.settings.set(mergingKey(p.id, w.waveN), null);
    }
  }
}
