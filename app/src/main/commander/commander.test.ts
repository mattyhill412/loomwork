import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { IntegrateStageUpdate, PlannedTask } from "@shared/wave";
import { AgentRegistry } from "../agents/registry";
import type { GitClient } from "../git";
import { MEMORY, openStore, type Project, type Store } from "../store";
import { MERGE_INTERRUPTED_NOTE, mergeRunningMessage, type CheckSummary } from "@shared/wave";
import type { BuildInfo } from "@shared/release";
import { createBuildService } from "../builds/service";
import { createCommander, mergingKey, waveNoteKey, type Commander } from "./commander";
import {
  failedRun,
  fakePack,
  fakeWorkers,
  passedRun,
  fenced,
  INVALID_PLAN,
  makeRepos,
  REVIEW_MERGE,
  REVIEW_NEEDS_CHANGES,
  scriptedClaude,
  structured,
  VALID_PLAN,
  type CannedReply,
  type FakePack,
  type FakeWorkers,
  type TestRepos,
  task,
} from "./testkit";
import { plansRepo } from "./plansRepo";
import { UNFINISHED_VERDICT } from "@shared/wave11"; // done-check

let repos: TestRepos;
let store: Store;
let project: Project;
let pack: FakePack;
let workers: FakeWorkers;
let claude: ReturnType<typeof scriptedClaude>;
let commander: Commander;
let stages: IntegrateStageUpdate[];

const WATCH = ["src/alpha/file.txt", "src/beta/file.txt", "src/gamma/file.txt"];
const clock = () => new Date("2026-11-20T12:00:00.000Z");

async function setup(
  replies: CannedReply[],
  opts: { versions?: string[]; mcp?: string | null; work?: (t: PlannedTask, wt: GitClient) => Promise<void> } = {},
) {
  repos = await makeRepos({ versions: opts.versions ?? ["v0.3.0", "v0.26.1a", "v0.26.0"] });
  store = openStore(MEMORY, { now: clock });
  project = store.projects.create({ name: "Game", path: repos.main.repoPath, engine: "unity" });
  pack = fakePack(repos, WATCH, opts.mcp ?? null);
  // By default each worker commits one file in the folder it owns.
  workers = fakeWorkers(repos, opts.work ?? (async (t, wt) => void (await repos.commit(wt, `src/${t.slug}/file.txt`, `${t.slug} work\n`))));
  const scratch = join(repos.root, "claude");
  mkdirSync(scratch);
  claude = scriptedClaude(scratch, replies);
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
    onStage: (u) => stages.push(u),
  });
  stages = [];
  commander.wavesSaveDoc(project.id, 1, "Wave 1: add a frog boss, polish the HUD, fix a typo.");
}

/** Plans (one canned plan reply) and launches. */
async function planAndLaunch() {
  const plan = await commander.commanderPlan(project.id, 1);
  await commander.commanderLaunch(plan);
  return plan;
}

const devHead = () => repos.main.revParse("dev");
/** The integration worktree is clean and detached at dev. */
async function expectIntegrationOnDev(): Promise<void> {
  const g = repos.gitFor(commander.integrationPath(project.id));
  expect(await g.currentBranch()).toBeNull();
  expect(await g.revParse("HEAD")).toBe(await devHead());
  expect((await g.status()).changes).toEqual([]);
  expect((await g.exec(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"])).code).not.toBe(0);
}
const waveStatus = () => store.waves.get(project.id, 1)!.status;

afterEach(() => {
  store?.close();
  repos?.cleanup();
});

describe("waves", () => {
  it("saves the design doc, creating the wave once, and lists waves", async () => {
    await setup([]);
    expect(commander.wavesList(project.id)).toMatchObject([{ projectId: project.id, n: 1, status: "draft", commit: null }]);
    const again = commander.wavesSaveDoc(project.id, 1, "Changed.");
    expect(again.designText).toBe("Changed.");
    expect(commander.wavesList(project.id)).toHaveLength(1);
    commander.wavesSaveDoc(project.id, 2, "Next");
    expect(commander.wavesList(project.id).map((w) => w.n)).toEqual([1, 2]);
    expect(() => commander.wavesList("nope")).toThrow(/not found/);
  });
});

describe("commanderPlan", () => {
  it("runs claude read-only with the schema, MCP config and full prompt, and computes the version itself", async () => {
    await setup([structured(VALID_PLAN)], { mcp: '{"mcpServers":{}}' });
    const plan = await commander.commanderPlan(project.id, 1);

    expect(plan.tasks.map((t) => t.slug)).toEqual(["alpha", "beta", "gamma"]);
    expect(plan.versionImpact).toEqual({
      bump: "minor",
      why: "Biggest bump is minor (alpha: new enemy).",
      from: "v0.26.1a",
      next: "v0.27.0",
    });
    expect(plan.questions[0]).toMatchObject({ id: 1, pick: null });
    expect(waveStatus()).toBe("planned");
    expect(commander.getPlan(project.id, 1)).toEqual(plan);

    const [call] = claude.calls();
    const argv = call.argv.join(" ");
    expect(argv).toContain("--permission-mode plan");
    expect(argv).toContain("--tools Read,Grep,Glob");
    expect(argv).toContain("--json-schema");
    expect(argv).toContain("--strict-mcp-config --mcp-config {\"mcpServers\":{}}");
    expect(argv).not.toMatch(/Edit|Write|Bash|bypassPermissions/);
    expect(call.stdin).toContain("add a frog boss");
    expect(call.stdin).toContain("Never hand-edit .meta files.");
    expect(call.stdin).toContain("Latest released version: v0.26.1a");
    expect(call.stdin).toContain("Breaks things for players");
  });

  it("retries once with the validation errors, then accepts a fenced JSON reply", async () => {
    await setup([fenced(INVALID_PLAN), fenced(VALID_PLAN)]);
    const plan = await commander.commanderPlan(project.id, 1);
    expect(plan.tasks).toHaveLength(3);
    const calls = claude.calls();
    expect(calls).toHaveLength(2);
    expect(calls[0].stdin).not.toContain("previous reply was rejected");
    expect(calls[1].stdin).toContain("previous reply was rejected");
    expect(calls[1].stdin).toMatch(/Bad_Slug.*kebab-case/);
  });

  it("fails with a clear message after two invalid replies and saves nothing", async () => {
    await setup([fenced(INVALID_PLAN), { text: "I can't do that." }]);
    await expect(commander.commanderPlan(project.id, 1)).rejects.toThrow(/invalid twice[\s\S]*didn't contain a JSON object/);
    expect(claude.calls()).toHaveLength(2);
    expect(waveStatus()).toBe("draft");
    expect(commander.getPlan(project.id, 1)).toBeNull();
  });

  it("counts shipped waves that aren't pushed yet in the version impact", async () => {
    const letterPlan = { tasks: [task("typo", { bump: "letter", why: "typo" })], checks: [] };
    await setup([structured(letterPlan)]);
    // Wave 1 shipped a minor after v0.26.1a and isn't pushed; wave 2 is letter-sized.
    const shippedCommit = await repos.commit(repos.main, "src/boss.txt", "boss", "Merge task/boss");
    plansRepo(store.db, clock).save({ projectId: project.id, waveN: 1, tasks: [task("boss", { bump: "minor", why: "new boss" })], checks: [], questions: [], versionImpact: { bump: "minor", why: "", from: "v0.26.1a", next: "v0.27.0" } });
    store.waves.update(project.id, 1, { status: "shipped", shippedAt: clock().toISOString(), commit: shippedCommit });
    commander.wavesSaveDoc(project.id, 2, "Wave 2: fix a typo.");
    const plan = await commander.commanderPlan(project.id, 2);
    expect(plan.versionImpact).toMatchObject({ bump: "letter", from: "v0.26.1a", next: "v0.27.0a" });

    // Once a version containing wave 1 is pushed, it no longer counts.
    await repos.main.run(["push", "-q", "origin", "dev:refs/heads/v0.27.0"]);
    store.waves.update(project.id, 2, { status: "planned" });
    const relaunched = await commander.commanderLaunch({ ...plan, versionImpact: { ...plan.versionImpact, from: "v0.27.0" } });
    expect(relaunched).toHaveLength(1);
    expect(commander.getPlan(project.id, 2)!.versionImpact.next).toBe("v0.27.0a");
  });

  it("starts at v0.1.0 when origin has no versions", async () => {
    await setup([structured(VALID_PLAN)], { versions: [] });
    const plan = await commander.commanderPlan(project.id, 1);
    expect(plan.versionImpact).toMatchObject({ from: null, next: "v0.1.0" });
    expect(claude.calls()[0].stdin).toContain("none yet");
  });

  it("surfaces a claude error and refuses waves without design text", async () => {
    await setup([{ text: "Not signed in", isError: true }]);
    await expect(commander.commanderPlan(project.id, 1)).rejects.toThrow(/reported an error.*Not signed in/);
    commander.wavesSaveDoc(project.id, 2, "  ");
    await expect(commander.commanderPlan(project.id, 2)).rejects.toThrow(/no design text/);
    await expect(commander.commanderPlan(project.id, 9)).rejects.toThrow(/doesn't exist/);
  });
});

describe("commanderLaunch", () => {
  it("launches tasks without `after` and holds the rest", async () => {
    await setup([structured(VALID_PLAN)]);
    const plan = await commander.commanderPlan(project.id, 1);
    const views = await commander.commanderLaunch(plan);
    expect(views.map((v) => v.slug)).toEqual(["alpha", "beta"]);
    expect(workers.launched.map((l) => l.slug)).toEqual(["alpha", "beta"]);
    expect(waveStatus()).toBe("running");
    // Launching again doesn't relaunch anything.
    expect(await commander.commanderLaunch(plan)).toEqual([]);
  });

  it("refuses an invalid (edited) plan", async () => {
    await setup([structured(VALID_PLAN)]);
    const plan = await commander.commanderPlan(project.id, 1);
    await expect(commander.commanderLaunch({ ...plan, tasks: [...plan.tasks, plan.tasks[0]] })).rejects.toThrow(/more than one task/);
    expect(workers.launched).toEqual([]);
  });
});

describe("commanderIntegrate", () => {
  it("reviews, merges, updates the integration worktree, checks, launches dependants and ships the wave", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE), structured(REVIEW_MERGE), fenced(REVIEW_MERGE)]);
    await planAndLaunch();

    const alpha = workers.finish("alpha");
    const out = await commander.commanderIntegrate(alpha.id);
    expect(out).toMatchObject({ slug: "alpha", merged: true, check: { ok: true, headline: "Compile OK" } });
    expect(out.review).toContain("Small, focused change");
    expect(out.review).toContain("Verdict: merge.");

    // Merged into dev in the main checkout, which stays on dev.
    expect(await repos.main.currentBranch()).toBe("dev");
    expect(readFileSync(join(repos.main.repoPath, "src/alpha/file.txt"), "utf8")).toBe("alpha work\n");
    expect((await repos.main.log("dev", 1))[0].subject).toBe("Merge task/alpha");

    // The review saw the stat, diff, report and brief.
    const review = claude.calls()[1];
    expect(review.stdin).toContain("git diff --stat dev...task/alpha");
    expect(review.stdin).toContain("src/alpha/file.txt | 1 +");
    expect(review.stdin).toContain("+alpha work");
    expect(review.stdin).toContain("Did alpha.");
    expect(review.stdin).toContain("**Goal** alpha");
    expect(review.argv.join(" ")).toContain("--permission-mode plan");

    // Integration worktree: created once, prepared by the pack, detached at the new dev, checked there.
    const intPath = commander.integrationPath(project.id);
    expect(intPath).toBe(join(repos.root, "integration", project.id, "_integrate"));
    expect(pack.prepared).toEqual([{ main: repos.main.repoPath, worktree: intPath }]);
    expect(pack.checks).toHaveLength(1);
    expect(pack.checks[0].path).toBe(intPath);
    // Checked on the test merge (same tree as what then landed on dev), before dev moved.
    expect(await repos.main.revParse(`${pack.checks[0].head}^2`)).toBe(await repos.main.revParse("task/alpha"));
    expect((await repos.main.run(["rev-parse", `${pack.checks[0].head}^{tree}`])).trim()).toBe(
      (await repos.main.run(["rev-parse", "dev^{tree}"])).trim(),
    );
    expect(pack.testRuns.map((t) => [t.mode, t.head])).toEqual([
      ["edit", pack.checks[0].head],
      ["play", pack.checks[0].head],
    ]);
    expect(out.tests?.map((t) => [t.mode, t.failing, t.flaky])).toEqual([
      ["edit", [], []],
      ["play", [], []],
    ]);
    expect(out.heldBack).toBeUndefined();
    expect(await repos.gitFor(intPath).revParse("HEAD")).toBe(await devHead());
    expect(pack.checks[0].files["src/alpha/file.txt"]).toBe("alpha work\n");
    expect(await repos.gitFor(intPath).currentBranch()).toBeNull();

    // gamma (after alpha) launched; wave still running.
    expect(workers.bySlug("alpha").state).toBe("merged");
    expect(workers.launched.map((l) => l.slug)).toEqual(["alpha", "beta", "gamma"]);
    expect(waveStatus()).toBe("running");

    await commander.commanderIntegrate(workers.finish("beta").id);
    expect(pack.checks[1].files["src/beta/file.txt"]).toBe("beta work\n");
    expect(waveStatus()).toBe("running");

    const last = await commander.commanderIntegrate(workers.finish("gamma").id);
    expect(last.merged).toBe(true);
    expect(pack.prepared).toHaveLength(1);
    expect(pack.checks[2].files).toEqual({ "src/alpha/file.txt": "alpha work\n", "src/beta/file.txt": "beta work\n", "src/gamma/file.txt": "gamma work\n" });

    const wave = store.waves.get(project.id, 1)!;
    expect(wave.status).toBe("shipped");
    expect(wave.commit).toBe(await devHead());
    expect(wave.shippedAt).toBe("2026-11-20T12:00:00.000Z");
    expect(commander.shippedVersion(project.id, 1)).toBe("v0.27.0");
  });

  it("doesn't merge on a needs-changes verdict", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_NEEDS_CHANGES)]);
    await planAndLaunch();
    const before = await devHead();
    const out = await commander.commanderIntegrate(workers.finish("alpha").id);
    expect(out).toEqual({
      slug: "alpha",
      merged: false,
      review: "It edits files outside its scope.\n\nVerdict: needs changes.\n- Touches src/other",
    });
    expect(await devHead()).toBe(before);
    expect(workers.bySlug("alpha").state).toBe("done");
    expect(pack.checks).toEqual([]);
    expect(waveStatus()).toBe("running");
    expect(workers.launched.map((l) => l.slug)).not.toContain("gamma");
  });

  it("aborts a conflicting merge and returns the conflicts", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE)], {
      work: async (t, wt) => void (await repos.commit(wt, "README.md", `line one from ${t.slug}\nline two\n`)),
    });
    await planAndLaunch();
    await repos.commit(repos.main, "README.md", "line one on dev\nline two\n");
    const before = await devHead();

    const out = await commander.commanderIntegrate(workers.finish("alpha").id);
    expect(out.merged).toBe(false);
    expect(out.conflicts).toEqual(["README.md"]);
    expect(out.review).toContain("aborted");
    expect(await devHead()).toBe(before);
    expect((await repos.main.exec(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"])).code).not.toBe(0);
    expect((await repos.main.status()).changes).toEqual([]);
    expect(workers.bySlug("alpha").state).toBe("done");
    expect(pack.checks).toEqual([]);
    expect(waveStatus()).toBe("running");
    await expectIntegrationOnDev();
  });

  it("holds back a merge whose check fails, skipping the tests", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE)]);
    await planAndLaunch();
    const before = await devHead();
    pack.result = { ok: false, headline: "3 compile errors", errors: [{ message: "CS0103" }] };
    const out = await commander.commanderIntegrate(workers.finish("alpha").id);
    expect(out).toMatchObject({ merged: false, heldBack: true, check: { ok: false } });
    expect(out.tests).toBeUndefined();
    expect(pack.testRuns).toEqual([]);
    expect(out.review).toContain("Not merged: the check fails (3 compile errors) after merging. dev is unchanged.");
    expect(await devHead()).toBe(before);
    expect(existsSync(join(repos.main.repoPath, "src/alpha/file.txt"))).toBe(false);
    expect(workers.bySlug("alpha").state).toBe("done");
    expect(waveStatus()).toBe("running");
    await expectIntegrationOnDev();
  });

  it("holds back a merge when a test fails twice", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE)]);
    await planAndLaunch();
    const before = await devHead();
    pack.tests = (mode) => (mode === "play" ? failedRun("play", ["Game.Tests.Crab.Pinches", "Game.Tests.Crab.Walks"]) : passedRun("edit"));
    const out = await commander.commanderIntegrate(workers.finish("alpha").id);
    expect(out.merged).toBe(false);
    expect(out.heldBack).toBe(true);
    expect(out.tests).toHaveLength(2);
    expect(out.tests![1]).toMatchObject({ mode: "play", failing: ["Game.Tests.Crab.Pinches", "Game.Tests.Crab.Walks"], flaky: [] });
    expect(out.tests![1].summary.headline).toBe("2 PlayMode tests failed");
    // The rerun only ran the failures, by full name.
    expect(pack.testRuns.map((t) => [t.mode, t.filter])).toEqual([
      ["edit", undefined],
      ["play", undefined],
      ["play", "Game.Tests.Crab.Pinches;Game.Tests.Crab.Walks"],
    ]);
    expect(out.review).toContain("Not merged: 2 tests fail after merging. dev is unchanged.");
    expect(await devHead()).toBe(before);
    expect(workers.bySlug("alpha").state).toBe("done");
    await expectIntegrationOnDev();
  });

  it("merges when a failing test passes on the rerun, listing it as flaky", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE), structured(REVIEW_MERGE)]);
    await planAndLaunch();
    pack.tests = (mode, filter) =>
      mode === "edit" && !filter ? failedRun("edit", ["Game.Tests.Score.Caps", "Game.Tests.Score.Adds"]) :
      mode === "edit" ? failedRun("edit", ["Game.Tests.Score.Adds"], 1) : passedRun("play");
    const alpha = workers.finish("alpha");
    const out = await commander.commanderIntegrate(alpha.id);
    // One flaky, one still failing: held back.
    expect(out.heldBack).toBe(true);
    expect(out.tests![0]).toMatchObject({ flaky: ["Game.Tests.Score.Caps"], failing: ["Game.Tests.Score.Adds"] });
    expect(out.review).toContain("Not merged: 1 test fails after merging.");

    pack.tests = (mode, filter) => (mode === "play" && !filter ? failedRun("play", ["Game.Tests.Gull.Flies"]) : passedRun(mode));
    pack.testRuns.length = 0;
    // Still done after being held back, so it can be merged again.
    const ok = await commander.commanderIntegrate(alpha.id);
    expect(ok.merged).toBe(true);
    expect(ok.heldBack).toBeUndefined();
    expect(ok.tests![1]).toMatchObject({ mode: "play", flaky: ["Game.Tests.Gull.Flies"], failing: [] });
    expect(ok.review).toContain("Flaky (failed, then passed on a rerun): Game.Tests.Gull.Flies.");
    expect(readFileSync(join(repos.main.repoPath, "src/alpha/file.txt"), "utf8")).toBe("alpha work\n");
    expect(workers.bySlug("alpha").state).toBe("merged");
    await expectIntegrationOnDev();
  });

  it("merges anyway with force, saying what failed", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE)]);
    await planAndLaunch();
    pack.tests = (mode) => (mode === "edit" ? failedRun("edit", ["Game.Tests.Score.Caps"]) : passedRun("play"));
    const out = await commander.commanderIntegrate(workers.finish("alpha").id, { force: true });
    expect(out.merged).toBe(true);
    expect(out.heldBack).toBeUndefined();
    expect(out.tests![0].failing).toEqual(["Game.Tests.Score.Caps"]);
    expect(out.review).toContain("Merged anyway: 1 test fails after merging.");
    expect((await repos.main.log("dev", 1))[0].subject).toBe("Merge task/alpha");
    expect(workers.bySlug("alpha").state).toBe("merged");
    await expectIntegrationOnDev();
  });

  it("skips tests when the pack can't run them, but still gates on the check", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE)]);
    await planAndLaunch();
    pack.tests = () => {
      throw new Error("Tests are not supported by this engine pack.");
    };
    const out = await commander.commanderIntegrate(workers.finish("alpha").id);
    expect(out.merged).toBe(true);
    expect(out.tests).toBeUndefined();
    expect(out.check?.ok).toBe(true);
    await expectIntegrationOnDev();
  });

  it("pushes each stage in order, with the rerun's size", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE), structured(REVIEW_NEEDS_CHANGES)]);
    await planAndLaunch();
    pack.tests = (mode, filter) => (mode === "play" && !filter ? failedRun("play", ["A.One", "A.Two"]) : passedRun(mode));
    const alpha = workers.finish("alpha");
    expect((await commander.commanderIntegrate(alpha.id)).merged).toBe(true);
    expect(stages).toEqual([
      { workerId: alpha.id, stage: "reviewing" },
      { workerId: alpha.id, stage: "test-merging" },
      { workerId: alpha.id, stage: "checking" },
      { workerId: alpha.id, stage: "testing-edit" },
      { workerId: alpha.id, stage: "testing-play" },
      { workerId: alpha.id, stage: "rerunning", detail: "2 PlayMode tests" },
      { workerId: alpha.id, stage: "merging" },
    ]);

    // A needs-changes verdict stops after the review.
    stages.length = 0;
    const beta = workers.finish("beta");
    await commander.commanderIntegrate(beta.id);
    expect(stages.map((s) => s.stage)).toEqual(["reviewing"]);
  });

  it("stops the stages at the check when it fails, and before merging when held back", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE), structured(REVIEW_MERGE)]);
    await planAndLaunch();
    pack.result = { ok: false, headline: "1 compile error", errors: [{ message: "CS0103" }] };
    const alpha = workers.finish("alpha");
    await commander.commanderIntegrate(alpha.id);
    expect(stages.map((s) => s.stage)).toEqual(["reviewing", "test-merging", "checking"]);

    stages.length = 0;
    pack.result = { ok: true, headline: "Compile OK", errors: [] };
    pack.tests = (mode) => (mode === "edit" ? failedRun("edit", ["A.One"]) : passedRun(mode));
    await commander.commanderIntegrate(alpha.id);
    // test-speed: fail fast, so PlayMode never starts once EditMode has failed (twice).
    expect(stages.map((s) => s.stage)).toEqual(["reviewing", "test-merging", "checking", "testing-edit", "rerunning"]);
  });

  it("resets the integration worktree when a test run throws", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE)]);
    await planAndLaunch();
    const before = await devHead();
    pack.tests = () => {
      throw new Error("Unity crashed");
    };
    await expect(commander.commanderIntegrate(workers.finish("alpha").id)).rejects.toThrow(/Unity crashed/);
    expect(await devHead()).toBe(before);
    expect(waveStatus()).toBe("running");
    await expectIntegrationOnDev();
  });

  it("only integrates done workers and needs the main checkout on dev", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE)]);
    await planAndLaunch();
    const alpha = workers.bySlug("alpha");
    await expect(commander.commanderIntegrate(alpha.id)).rejects.toThrow(/running; only finished/);
    await expect(commander.commanderIntegrate(999)).rejects.toThrow(/not found/);

    await repos.main.run(["checkout", "-q", "-b", "elsewhere"]);
    await expect(commander.commanderIntegrate(workers.finish("alpha").id)).rejects.toThrow(/not dev/);
    expect(waveStatus()).toBe("running");
  });

  // done-check: a worker that wrote its report but didn't commit its work can't merge.
  it("refuses an unfinished worker with the Resume message", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE)]);
    await planAndLaunch();
    const alpha = workers.finish("alpha");
    const realGet = workers.get;
    workers.get = (id) => {
      const v = realGet(id);
      return v && { ...v, state: "unfinished" };
    };
    await expect(commander.commanderIntegrate(alpha.id)).rejects.toThrow(UNFINISHED_VERDICT);
    expect(waveStatus()).toBe("running");
  });
});

describe("merge safety", () => {
  const newCommander = (): Commander =>
    createCommander({
      store,
      registry: new AgentRegistry(),
      git: repos.gitFor,
      workers,
      enginePackFor: () => pack,
      claude: claude.resolver,
      logsDir: join(repos.root, "logs"),
      integrationRoot: join(repos.root, "integration"),
      now: clock,
    });
  const until = async (cond: () => boolean, ms = 15_000): Promise<void> => {
    const end = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > end) throw new Error("timed out waiting");
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  /** A promise and the function that resolves it. */
  const gate = (): { wait: Promise<void>; open: () => void } => {
    let open!: () => void;
    const wait = new Promise<void>((r) => (open = r));
    return { wait, open };
  };

  it("rejects a second integrate on the project while one is running", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE), structured(REVIEW_MERGE)]);
    await planAndLaunch();
    const alpha = workers.finish("alpha");
    const beta = workers.finish("beta");
    const first = commander.commanderIntegrate(alpha.id);
    await expect(commander.commanderIntegrate(beta.id)).rejects.toThrow(mergeRunningMessage(clock()));
    await expect(commander.commanderIntegrate(alpha.id, { force: true })).rejects.toThrow(
      /A merge is already running for this project \(started \d{1,2}:\d\d [AP]M\)\./,
    );
    expect((await first).merged).toBe(true);
    // Once it's done, the next one can go.
    expect((await commander.commanderIntegrate(beta.id)).merged).toBe(true);
  });

  it("on startup, a wave stuck in merging goes back to its status before the merge, with a note", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE)]);
    await planAndLaunch();
    // As if Greenlight closed mid-merge: the wave says merging and the merge's record is still there.
    store.waves.update(project.id, 1, { status: "merging" });
    store.settings.set(mergingKey(project.id, 1), { prevStatus: "running", startedAt: clock().toISOString() });
    commander.wavesSaveDoc(project.id, 2, "Wave 2.");
    store.waves.update(project.id, 2, { status: "merging" }); // no record: falls back to running

    const restarted = newCommander();
    expect(waveStatus()).toBe("running");
    expect(store.waves.get(project.id, 2)!.status).toBe("running");
    expect(store.settings.get(mergingKey(project.id, 1))).toBeNull();
    expect(restarted.wavesList(project.id)[0]).toMatchObject({ n: 1, status: "running", note: MERGE_INTERRUPTED_NOTE });

    // The user can retry, and starting the merge clears the note.
    const out = await restarted.commanderIntegrate(workers.finish("alpha").id);
    expect(out.merged).toBe(true);
    expect(restarted.wavesList(project.id)[0].note).toBeUndefined();
    expect(store.settings.get(waveNoteKey(project.id, 1))).toBeNull();
    expect(store.settings.get(mergingKey(project.id, 1))).toBeNull();
  });

  it("a merge in progress is recorded so a restart can recover it", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE)]);
    await planAndLaunch();
    const held = gate();
    pack.tests = undefined;
    const check = pack.check.bind(pack);
    pack.check = async (path) => {
      await held.wait;
      return check(path);
    };
    const p = commander.commanderIntegrate(workers.finish("alpha").id);
    await until(() => stages.some((s) => s.stage === "checking"));
    expect(waveStatus()).toBe("merging");
    expect(store.settings.get(mergingKey(project.id, 1))).toEqual({ prevStatus: "running", startedAt: clock().toISOString() });
    held.open();
    await p;
    expect(store.settings.get(mergingKey(project.id, 1))).toBeNull();
  });

  it("records the ship-time version on top of shipped waves that aren't pushed yet", async () => {
    await setup([structured(VALID_PLAN), structured(REVIEW_MERGE), structured(REVIEW_MERGE), structured(REVIEW_MERGE)]);
    // Wave 0 shipped a minor after v0.26.1a and isn't pushed yet.
    const shippedCommit = await repos.commit(repos.main, "src/boss.txt", "boss", "Merge task/boss");
    commander.wavesSaveDoc(project.id, 0, "Wave 0.");
    plansRepo(store.db, clock).save({
      projectId: project.id,
      waveN: 0,
      tasks: [task("boss", { bump: "minor", why: "new boss" })],
      checks: [],
      questions: [],
      versionImpact: { bump: "minor", why: "", from: "v0.26.1a", next: "v0.27.0" },
    });
    store.waves.update(project.id, 0, { status: "shipped", shippedAt: clock().toISOString(), commit: shippedCommit });

    const plan = await planAndLaunch();
    expect(plan.versionImpact.next).toBe("v0.28.0");
    for (const slug of ["alpha", "beta", "gamma"]) await commander.commanderIntegrate(workers.finish(slug).id);
    expect(waveStatus()).toBe("shipped");
    // Not v0.27.0 (latest pushed + this wave's bump): wave 0's unpushed minor counts first.
    expect(commander.shippedVersion(project.id, 1)).toBe("v0.28.0");
  });

  describe("the integration copy is shared with builds", () => {
    type BuildFn = (path: string, outDir: string) => Promise<{ ok: boolean; exePath?: string; error?: string }>;
    const events: string[] = [];
    let buildGate: ReturnType<typeof gate>;
    let checkGate: ReturnType<typeof gate> | null;
    let builds: BuildInfo[];

    async function setupShared() {
      await setup([structured(VALID_PLAN), structured(REVIEW_MERGE)]);
      await planAndLaunch();
      events.length = 0;
      builds = [];
      buildGate = gate();
      checkGate = null;
      pack.tests = undefined;
      const check = pack.check.bind(pack);
      pack.check = async (path): Promise<CheckSummary> => {
        events.push("merge:check:start");
        if (checkGate) await checkGate.wait;
        events.push("merge:check:end");
        return check(path);
      };
      const buildPlayer: BuildFn = async (_path, outDir) => {
        events.push("build:start");
        await buildGate.wait;
        events.push("build:end");
        mkdirSync(outDir, { recursive: true });
        writeFileSync(join(outDir, "Game.exe"), "exe");
        return { ok: true, exePath: join(outDir, "Game.exe") };
      };
      (pack as unknown as { buildPlayer: BuildFn }).buildPlayer = buildPlayer;
      return createBuildService({
        store,
        enginePackFor: () => pack,
        integrationRoot: join(repos.root, "integration"),
        buildsDir: join(repos.root, "builds"),
        git: repos.gitFor,
        capturer: null,
        emit: (b) => builds.push(b),
      });
    }

    it("an integrate waits for a running build", async () => {
      const service = await setupShared();
      service.start(project.id, { runTests: false });
      await until(() => events.includes("build:start"));
      const merge = commander.commanderIntegrate(workers.finish("alpha").id);
      await until(() => stages.some((s) => s.stage === "test-merging"));
      await new Promise((r) => setTimeout(r, 300));
      expect(events).toEqual(["build:start"]);
      buildGate.open();
      expect((await merge).merged).toBe(true);
      await service.idle(project.id);
      expect(events).toEqual(["build:start", "build:end", "merge:check:start", "merge:check:end"]);
      expect(builds.at(-1)!.status).toBe("ok");
    });

    it("a build waits for a running merge, showing that it's waiting", async () => {
      const service = await setupShared();
      checkGate = gate();
      buildGate.open();
      const merge = commander.commanderIntegrate(workers.finish("alpha").id);
      await until(() => events.includes("merge:check:start"));
      const b = service.start(project.id, { runTests: false });
      await until(() => builds.some((x) => x.id === b.id && x.stage === "waiting-for-merge"));
      await new Promise((r) => setTimeout(r, 200));
      expect(events).toEqual(["merge:check:start"]);
      checkGate.open();
      expect((await merge).merged).toBe(true);
      await service.idle(project.id);
      expect(events).toEqual(["merge:check:start", "merge:check:end", "build:start", "build:end"]);
      expect(builds.at(-1)).toMatchObject({ id: b.id, status: "ok" });
    });

    it("a build waiting for a merge can be cancelled", async () => {
      const service = await setupShared();
      checkGate = gate();
      const merge = commander.commanderIntegrate(workers.finish("alpha").id);
      await until(() => events.includes("merge:check:start"));
      const b = service.start(project.id, { runTests: false });
      await until(() => builds.some((x) => x.id === b.id && x.stage === "waiting-for-merge"));
      await service.cancel(b.id);
      await service.idle(project.id);
      expect(builds.at(-1)).toMatchObject({ id: b.id, status: "cancelled" });
      checkGate.open();
      expect((await merge).merged).toBe(true);
      expect(events).not.toContain("build:start");
    });
  });
});

describe("usage tags (usage-data)", () => {
  it("tags the commander's planning run with its project and wave", async () => {
    const { setUsageTagSink } = await import("../usage/tags");
    const tags: import("@shared/wave8").UsageRunTag[] = [];
    const restore = setUsageTagSink((t) => tags.push(t));
    try {
      await setup([structured(VALID_PLAN)]);
      await commander.commanderPlan(project.id, 1);
      expect(tags).toEqual([expect.objectContaining({ sessionId: "00000000-0000-4000-8000-00000000c0de", kind: "planning", projectId: project.id, waveId: 1, label: "Plan wave 1" })]);
    } finally {
      restore();
    }
  });
});

describe("design-flow: plans that outlive the Design view", () => {
  function commanderWith(registry: AgentRegistry): Commander {
    return createCommander({
      store,
      registry,
      git: repos.gitFor,
      workers,
      enginePackFor: () => pack,
      claude: claude.resolver,
      logsDir: join(repos.root, "logs"),
      integrationRoot: join(repos.root, "integration"),
      now: clock,
    });
  }

  it("keeps one planning run per wave that a view can rejoin, with its recent events", async () => {
    await setup([structured(VALID_PLAN)]);
    const registry = new AgentRegistry();
    const c = commanderWith(registry);
    const seen: { agentId: string | null; events: number }[] = [];
    registry.onEvent((m) => {
      const [run] = c.planningRuns(project.id);
      if (m.event.kind === "result" && run) seen.push({ agentId: run.agentId, events: run.events.length });
    });

    const first = c.commanderPlan(project.id, 1);
    const again = c.commanderPlan(project.id, 1);
    expect(again).toBe(first);
    expect(c.planningRuns(project.id)).toMatchObject([{ projectId: project.id, waveN: 1, startedAt: clock().toISOString() }]);
    expect(c.planningRuns("other")).toEqual([]);
    const waited = c.waitForPlan(project.id, 1);
    const plan = await first;

    expect(await waited).toEqual(plan);
    expect(claude.calls()).toHaveLength(1);
    expect(seen[0]!.agentId).toMatch(/^commander-plan-/);
    expect(seen[0]!.events).toBeGreaterThanOrEqual(2); // init, text (and the result itself)
    expect(c.planningRuns(project.id)).toEqual([]);
    expect(await c.waitForPlan(project.id, 1)).toBeNull();
    expect(c.storedPlan(project.id, 1)).toEqual({ plan, launched: [] });
  });

  it("forgets a failed run so the wave can be planned again", async () => {
    await setup([{ isError: true, text: "boom" }, structured(VALID_PLAN)]);
    await expect(commander.commanderPlan(project.id, 1)).rejects.toThrow(/boom/);
    expect(commander.planningRuns(project.id)).toEqual([]);
    expect((await commander.commanderPlan(project.id, 1)).tasks).toHaveLength(3);
  });

  it("a stored plan loads after a restart, with its answers and launched tasks", async () => {
    await setup([structured(VALID_PLAN)]);
    const plan = await commander.commanderPlan(project.id, 1);
    commander.savePlanEdits({ ...plan, tasks: [], questions: plan.questions.map((q) => ({ ...q, pick: "No" })) });
    const restarted = commanderWith(new AgentRegistry());
    const stored = restarted.storedPlan(project.id, 1)!;
    expect(stored.plan.tasks).toHaveLength(3); // only answers are saved
    expect(stored.plan.questions.every((q) => q.pick === "No")).toBe(true);
    expect(restarted.storedPlan(project.id, 2)).toBeNull();

    await restarted.commanderLaunch(stored.plan);
    expect(restarted.storedPlan(project.id, 1)!.launched.length).toBeGreaterThan(0);
    expect(() => restarted.savePlanEdits(stored.plan)).toThrow(/running/);
  });
});
