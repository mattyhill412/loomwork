// wip-commits: the commander's integrate flow squashes a worker's "wip:" checkpoints before merging.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentRegistry } from "../agents/registry";
import { squashBranchName } from "../git/squash";
import { MEMORY, openStore, type Project, type Store } from "../store";
import { createCommander, type Commander } from "./commander";
import { fakePack, fakeWorkers, makeRepos, REVIEW_MERGE, scriptedClaude, structured, VALID_PLAN, type FakeWorkers, type TestRepos } from "./testkit";

let repos: TestRepos;
let store: Store;
let project: Project;
let workers: FakeWorkers;
let commander: Commander;

async function setup(): Promise<void> {
  repos = await makeRepos({ versions: ["v0.3.0"] });
  store = openStore(MEMORY, { now: () => new Date("2026-11-20T12:00:00.000Z") });
  project = store.projects.create({ name: "Game", path: repos.main.repoPath, engine: "unity" });
  const pack = fakePack(repos, ["src/alpha/file.txt", "src/beta/file.txt"]);
  workers = fakeWorkers(repos, async (t, wt) => {
    if (t.slug === "alpha") {
      await repos.commit(wt, "src/alpha/file.txt", "half\n", "wip: start alpha");
      await repos.commit(wt, "src/alpha/file.txt", "alpha work\n", "Add alpha");
      await repos.commit(wt, "src/alpha/more.txt", "more\n", "wip: more alpha");
    } else {
      await repos.commit(wt, `src/${t.slug}/file.txt`, `${t.slug} work\n`, `Add ${t.slug}`);
    }
  });
  const scratch = join(repos.root, "claude");
  mkdirSync(scratch);
  const claude = scriptedClaude(scratch, [structured(VALID_PLAN), structured(REVIEW_MERGE), structured(REVIEW_MERGE)]);
  commander = createCommander({
    store,
    registry: new AgentRegistry(),
    git: repos.gitFor,
    workers,
    enginePackFor: () => pack,
    claude: claude.resolver,
    logsDir: join(repos.root, "logs"),
    integrationRoot: join(repos.root, "integration"),
    now: () => new Date("2026-11-20T12:00:00.000Z"),
  });
  commander.wavesSaveDoc(project.id, 1, "Wave 1: alpha and beta.");
  await commander.commanderLaunch(await commander.commanderPlan(project.id, 1));
}

const subjects = async (range: string): Promise<string[]> =>
  (await repos.main.run(["log", "--format=%s", range, "--"])).split(/\r?\n/).filter(Boolean);

afterEach(() => {
  store?.close();
  repos?.cleanup();
});

describe("integrate with wip checkpoints", () => {
  it("merges a wip branch as one clean commit plus the merge commit, leaving the task branch alone", async () => {
    await setup();
    const tip = await repos.main.revParse("task/alpha");
    const taskTree = (await repos.main.run(["rev-parse", "task/alpha^{tree}"])).trim();
    const before = await repos.main.revParse("dev");

    const out = await commander.commanderIntegrate(workers.finish("alpha").id);
    expect(out.merged).toBe(true);
    expect(await subjects(`${before}..dev`)).toEqual(["Merge task/alpha", "Add alpha"]);
    expect((await repos.main.run(["rev-parse", "dev^2^{tree}"])).trim()).toBe(taskTree);
    expect((await repos.main.run(["show", "dev:src/alpha/more.txt"])).trim()).toBe("more");

    // The task branch and the worker's worktree are untouched; the temp branch is gone.
    expect(await repos.main.revParse("task/alpha")).toBe(tip);
    expect(await repos.gitFor(join(repos.root, "wt", "alpha")).revParse("HEAD")).toBe(tip);
    expect(await repos.main.branchExists(squashBranchName("alpha"))).toBe(false);
    // Removal's "merged" check still passes.
    expect(await repos.main.isMerged("task/alpha", "dev")).toBe(true);
    expect(workers.bySlug("alpha").state).toBe("merged");
  });

  it("merges a branch without wip commits exactly as before", async () => {
    await setup();
    await commander.commanderIntegrate(workers.finish("alpha").id);
    const tip = await repos.main.revParse("task/beta");
    const before = await repos.main.revParse("dev");
    const out = await commander.commanderIntegrate(workers.finish("beta").id);
    expect(out.merged).toBe(true);
    expect(await repos.main.revParse("dev^2")).toBe(tip);
    expect(await subjects(`${before}..dev`)).toEqual(["Merge task/beta", "Add beta"]);
  });
});
