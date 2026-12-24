// test-speed: test levels through integrate, the tree-hash skip, fail fast, two copies at once, the safety net and
// "Run all tests on dev". Temp repos, the fake claude and a fake engine pack: never the real claude or Unity.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CheckSummary, PlannedTask } from "@shared/wave";
import { defaultTestLevelKey, testingSentence, safetyNetSentence, type QuickTestScope } from "@shared/wave9";
import { AgentRegistry } from "../agents/registry";
import type { EnginePack } from "../contracts";
import { MEMORY, openStore, type Project, type Store } from "../store";
import { testRunsRepo } from "../testruns/repo";
import { createTestSpeed } from "../testruns/ipc";
import { createCommander, type Commander } from "./commander";
import { runLevelTests, supportedLevels } from "./testLevels";
import { failedRun, fakePack, fakeWorkers, passedRun, makeRepos, REVIEW_MERGE, scriptedClaude, structured, task, type FakePack, type FakeWorkers, type TestRepos } from "./testkit";

let repos: TestRepos;
let store: Store;
let project: Project;
let pack: FakePack;
let workers: FakeWorkers;
let commander: Commander;

const clock = () => new Date("2026-11-21T12:00:00.000Z");
const QUICK: QuickTestScope = { filter: "^G\\.Tests\\.(Frogs)\\.", category: "!^Slow$", scope: "Frogs tests, except Slow ones", skipped: "Slow tests and other features", features: ["Frogs"] };

const PLAN = {
  tasks: [task("frogs", { owns: ["Assets/Scripts/Frogs/**"] }), task("crabs", { testLevel: "minimal" }), task("toads")],
  checks: [],
  questions: [],
};

async function setup(reviews: number, opts: { quick?: boolean; parallel?: boolean } = {}) {
  repos = await makeRepos({ versions: ["v0.1.0"] });
  store = openStore(MEMORY, { now: clock });
  project = store.projects.create({ name: "Game", path: repos.main.repoPath, engine: "unity" });
  pack = fakePack(repos);
  pack.tests = (mode) => passedRun(mode, mode === "edit" ? 20 : 8);
  if (opts.quick !== false) {
    pack.testLevels = () => ["full", "quick", "minimal"];
    pack.quickTestFilter = async (_p: string, files: string[]) => (files.some((f) => f.includes("Frogs")) ? QUICK : null);
  }
  workers = fakeWorkers(repos, async (t: PlannedTask, wt) => void (await repos.commit(wt, `Assets/Scripts/${t.slug === "frogs" ? "Frogs" : t.slug}/file.cs`, `${t.slug}\n`)));
  const scratch = join(repos.root, "claude");
  mkdirSync(scratch);
  const claude = scriptedClaude(scratch, [structured(PLAN), ...Array.from({ length: reviews }, () => structured(REVIEW_MERGE))]);
  commander = createCommander({
    store,
    registry: new AgentRegistry(),
    git: repos.gitFor,
    workers,
    enginePackFor: () => pack,
    claude: claude.resolver,
    logsDir: join(repos.root, "logs"),
    integrationRoot: join(repos.root, "integration"),
    now: clock,
    parallelTests: opts.parallel ?? false,
  });
  commander.wavesSaveDoc(project.id, 1, "Frogs, crabs and toads.");
  const plan = await commander.commanderPlan(project.id, 1);
  await commander.commanderLaunch(plan);
}

afterEach(() => {
  if (store) store.close();
  if (repos) repos.cleanup();
  store = undefined as unknown as Store;
  repos = undefined as unknown as TestRepos;
});

const runs = () => pack.testRuns.map((t) => [t.mode, t.filter ?? null, t.category ?? null]);

describe("test levels through commanderIntegrate", () => {
  it("full by default: EditMode and every PlayMode test, recorded with counts", async () => {
    await setup(1);
    const out = await commander.commanderIntegrate(workers.finish("frogs").id);
    expect(out.merged).toBe(true);
    expect(runs()).toEqual([["edit", null, null], ["play", null, null]]);
    expect(out.testing).toMatchObject({ level: "full", editRan: 20, playRan: 8, ok: true });
    expect(testingSentence(out.testing!)).toBe("Full test: 20 EditMode and 8 PlayMode tests ran, all passed.");
    const [rec] = testRunsRepo(store.db).list(project.id);
    expect(rec).toMatchObject({ level: "full", kind: "merge", label: "frogs", merged: true, ok: true, edit: { passed: 20 }, play: { passed: 8 } });
    expect(rec.treeHash).toMatch(/^[0-9a-f]{40}$/);
  });

  it("quick passes the pack's filter and category for the changed files, and says what ran of the whole suite", async () => {
    await setup(2);
    await commander.commanderIntegrate(workers.finish("toads").id); // a full run first: the suite has 8 PlayMode tests
    pack.testRuns.length = 0;
    pack.tests = (mode) => passedRun(mode, mode === "edit" ? 20 : 3);
    const out = await commander.commanderIntegrate(workers.finish("frogs").id, { testLevel: "quick" });
    expect(runs()).toEqual([["edit", null, null], ["play", QUICK.filter, "!^Slow$"]]);
    expect(out.testing).toMatchObject({ level: "quick", playRan: 3, playTotal: 8, quick: QUICK });
    expect(testingSentence(out.testing!)).toBe("Quick test: 3 of 8 PlayMode tests ran, all passed. Skipped: Slow tests and other features.");
    expect(testRunsRepo(store.db).safetyNet(project.id)).toMatchObject({ mergesSinceFull: 1 });
  });

  it("minimal runs EditMode only; the plan task's level and the project default apply when none is given", async () => {
    await setup(3);
    let out = await commander.commanderIntegrate(workers.finish("crabs").id); // plan task says minimal
    expect(runs()).toEqual([["edit", null, null]]);
    expect(testingSentence(out.testing!)).toBe("Minimal test: 20 EditMode tests ran, all passed. Skipped: all PlayMode tests.");

    store.settings.set(defaultTestLevelKey(project.id), "minimal");
    pack.testRuns.length = 0;
    out = await commander.commanderIntegrate(workers.finish("toads").id);
    expect(out.testing?.level).toBe("minimal");
    expect(runs()).toEqual([["edit", null, null]]);
    expect(commander.testLevelChoice(project.id)).toEqual({ level: "minimal", levels: ["full", "quick", "minimal"] });

    pack.testRuns.length = 0;
    out = await commander.commanderIntegrate(workers.finish("frogs").id, { testLevel: "full" }); // asked-for wins
    expect(runs()).toEqual([["edit", null, null], ["play", null, null]]);
  });

  it("packs without the quick hook offer only full and minimal; quick then runs full", async () => {
    await setup(1, { quick: false });
    expect(supportedLevels(pack)).toEqual(["full", "minimal"]);
    expect(commander.testLevelChoice(project.id).levels).toEqual(["full", "minimal"]);
    const out = await commander.commanderIntegrate(workers.finish("frogs").id, { testLevel: "quick" });
    expect(out.testing?.level).toBe("full");
    expect(runs()).toEqual([["edit", null, null], ["play", null, null]]);
  });

  it("fail fast: PlayMode is skipped when EditMode fails, and the merge is held back", async () => {
    await setup(1);
    pack.tests = (mode) => (mode === "edit" ? failedRun("edit", ["G.Tests.Frogs.Hop"]) : passedRun(mode));
    const out = await commander.commanderIntegrate(workers.finish("frogs").id);
    expect(out).toMatchObject({ merged: false, heldBack: true });
    expect(runs()).toEqual([["edit", null, null], ["edit", "G.Tests.Frogs.Hop", null]]);
    expect(out.testing).toMatchObject({ ok: false, playSkippedAfterEditFailed: true });
    expect(testingSentence(out.testing!)).toBe("Full test: EditMode tests failed, so PlayMode tests didn't run.");
  });

  it("a merge whose tree already passed skips its tests and says so", async () => {
    await setup(2);
    const frogs = workers.finish("frogs");
    // Record a full pass of exactly the tree this merge will produce (as an earlier attempt would have).
    const g = repos.gitFor(repos.main.repoPath);
    await g.run(["worktree", "add", "--detach", join(repos.root, "probe"), "dev"]);
    const probe = repos.gitFor(join(repos.root, "probe"));
    await probe.mergeNoFf(frogs.branch, `Test merge ${frogs.branch}`);
    const tree = (await probe.run(["rev-parse", "HEAD^{tree}"])).trim();
    testRunsRepo(store.db).add({ projectId: project.id, level: "full", treeHash: tree, durationMs: 1000, ok: true, finishedAt: "2026-11-20T10:00:00.000Z" });
    const out = await commander.commanderIntegrate(frogs.id, { testLevel: "quick" });
    expect(out.merged).toBe(true);
    expect(pack.testRuns).toEqual([]);
    expect(out.testing).toMatchObject({ reused: { level: "full" }, ok: true });
    expect(testingSentence(out.testing!)).toBe("Tests skipped: this exact code already passed a full test.");
    expect(testRunsRepo(store.db).list(project.id)[0]).toMatchObject({ reused: true, level: "full", merged: true });
  });
});

describe("the plan task's level", () => {
  it("survives plan edits and launch validation, and the merge uses it", async () => {
    await setup(1);
    // The planner never sets levels: they come from the plan modal. Here "crabs" carries minimal from PLAN.
    expect(commander.getPlan(project.id, 1)?.tasks.find((t) => t.slug === "crabs")?.testLevel).toBe("minimal");
    expect(commander.testLevelChoice(project.id, workers.bySlug("crabs").id).level).toBe("minimal");
    expect(commander.testLevelChoice(project.id, workers.bySlug("frogs").id).level).toBe("full");
  });
});

describe("the safety net and Run all tests on dev", () => {
  it("counts merges below full since the last full pass, and a dev run clears it", async () => {
    await setup(3);
    await commander.commanderIntegrate(workers.finish("frogs").id, { testLevel: "quick" });
    await commander.commanderIntegrate(workers.finish("crabs").id); // minimal from the plan
    const api = createTestSpeed(store, commander);
    expect(await api.testSafetyNet(project.id)).toEqual({ mergesSinceFull: 2, lastFullAt: null });
    expect(safetyNetSentence(await api.testSafetyNet(project.id))).toBe("2 merges since dev last passed every test.");

    pack.testRuns.length = 0;
    const devHead = await repos.main.revParse("dev");
    const rec = await api.testRunAllOnDev(project.id);
    expect(rec).toMatchObject({ kind: "dev", level: "full", ok: true, merged: false });
    expect(runs()).toEqual([["edit", null, null], ["play", null, null]]);
    expect(await repos.main.revParse("dev")).toBe(devHead); // nothing merged
    expect(await api.testSafetyNet(project.id)).toEqual({ mergesSinceFull: 0, lastFullAt: "2026-11-21T12:00:00.000Z" });

    await commander.commanderIntegrate(workers.finish("toads").id, { testLevel: "minimal" });
    expect((await api.testSafetyNet(project.id)).mergesSinceFull).toBe(1);
    const creep = await api.testCreep(project.id);
    expect(creep.runs).toHaveLength(1);
  });

  it("a failing dev run doesn't count as a pass", async () => {
    await setup(1);
    await commander.commanderIntegrate(workers.finish("frogs").id, { testLevel: "minimal" });
    pack.tests = (mode) => (mode === "play" ? failedRun("play", ["G.Tests.X.Y"]) : passedRun(mode));
    const rec = await commander.runAllTestsOnDev(project.id);
    expect(rec.ok).toBe(false);
    expect(testRunsRepo(store.db).safetyNet(project.id).mergesSinceFull).toBe(1);
  });

  it("keeps the slowest tests of the last full run for the Tests card", async () => {
    await setup(1);
    pack.tests = (mode) => ({
      ...passedRun(mode, 3),
      durations: mode === "edit" ? [{ name: "E.Fast", seconds: 0.1 }] : [{ name: "P.Slow", seconds: 9 }, { name: "P.Mid", seconds: 2 }],
    });
    await commander.commanderIntegrate(workers.finish("frogs").id);
    const creep = await createTestSpeed(store, commander).testCreep(project.id);
    expect(creep.slowest).toEqual([
      { name: "P.Slow", seconds: 9, mode: "play" },
      { name: "P.Mid", seconds: 2, mode: "play" },
      { name: "E.Fast", seconds: 0.1, mode: "edit" },
    ]);
  });
});

// ---------- two copies at once (fakes, real timers) ----------
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

function timedPack(slots: number, ms: number, editResult: () => CheckSummary = () => passedRun("edit")) {
  const calls: { path: string; mode: string; start: number; end: number; aborted: boolean }[] = [];
  let running = 0;
  let peak = 0;
  const pack = {
    parallelTestSlots: () => slots,
    async runTests(path: string, mode: "edit" | "play", o?: { signal?: AbortSignal }) {
      const c = { path, mode, start: Date.now(), end: 0, aborted: false };
      calls.push(c);
      running++;
      peak = Math.max(peak, running);
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        o?.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          c.aborted = true;
          resolve();
        });
      });
      running--;
      c.end = Date.now();
      if (c.aborted) return { ok: false, headline: "Cancelled", errors: [{ message: "cancelled" }] };
      return mode === "edit" ? editResult() : passedRun("play");
    },
  } as unknown as EnginePack;
  return { pack, calls, peak: () => peak };
}

describe("EditMode and PlayMode at the same time", () => {
  it("runs both at once in two copies when the gate allows 2 (about half the wall time)", async () => {
    const t = timedPack(2, 150);
    const started = Date.now();
    const run = await runLevelTests(t.pack, "/int", "full", null, { stage: () => {}, secondCopy: async () => "/int-play" });
    const wall = Date.now() - started;
    expect(run.parallel).toBe(true);
    expect(t.peak()).toBe(2);
    expect(t.calls.map((c) => [c.path, c.mode])).toEqual([["/int", "edit"], ["/int-play", "play"]]);
    expect(run.results?.map((r) => r.mode)).toEqual(["edit", "play"]);
    expect(wall).toBeLessThan(280); // sequential would be ≥ 300 ms
  });

  it("falls back to one after the other when only one slot is free, or the copy can't be made", async () => {
    for (const [slots, copy] of [[1, async () => "/int-play"], [2, async () => { throw new Error("disk full"); }]] as const) {
      const t = timedPack(slots, 60);
      const started = Date.now();
      const run = await runLevelTests(t.pack, "/int", "full", null, { stage: () => {}, secondCopy: copy });
      expect(run.parallel).toBe(false);
      expect(t.peak()).toBe(1);
      expect(t.calls.map((c) => c.path)).toEqual(["/int", "/int"]);
      expect(Date.now() - started).toBeGreaterThanOrEqual(115);
    }
  });

  it("stops PlayMode early when EditMode fails in parallel", async () => {
    const t = timedPack(2, 80, () => failedRun("edit", ["E.Broken"]));
    // The rerun of the EditMode failure fails again; PlayMode is aborted rather than finished.
    const run = await runLevelTests(t.pack, "/int", "full", null, { stage: () => {}, secondCopy: async () => "/int-play" });
    expect(run.playSkippedAfterEditFailed).toBe(true);
    expect(run.results?.map((r) => r.mode)).toEqual(["edit"]);
    expect(t.calls.find((c) => c.mode === "play")?.aborted).toBe(true);
  });

  it("minimal never makes the second copy", async () => {
    const t = timedPack(2, 10);
    let made = false;
    const run = await runLevelTests(t.pack, "/int", "minimal", null, { stage: () => {}, secondCopy: async () => ((made = true), "/x") });
    expect(made).toBe(false);
    expect(run.results?.map((r) => r.mode)).toEqual(["edit"]);
  });
});
