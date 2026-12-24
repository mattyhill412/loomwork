// unity-settings: the `unity.parallelTests` setting is read live at each merge and run-all; deps.parallelTests=false
// still wins. Temp repos, the fake claude and a fake engine pack: never the real claude or Unity.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PlannedTask } from "@shared/wave";
import { UNITY_PARALLEL_TESTS_KEY } from "@shared/wave10";
import { AgentRegistry } from "../agents/registry";
import { parallelTestsFromSettings } from "../engines/unity/settingsIpc";
import { MEMORY, openStore, type Project, type Store } from "../store";
import { createCommander, type Commander } from "./commander";
import { fakePack, fakeWorkers, passedRun, makeRepos, REVIEW_MERGE, scriptedClaude, structured, task, type FakePack, type FakeWorkers, type TestRepos } from "./testkit";

let repos: TestRepos;
let store: Store;
let project: Project;
let pack: FakePack;
let workers: FakeWorkers;
let commander: Commander;

const clock = () => new Date("2026-11-22T12:00:00.000Z");
const PLAN = { tasks: [task("frogs"), task("crabs")], checks: [], questions: [] };

async function setup(opts: { parallelDep?: boolean } = {}) {
  repos = await makeRepos({ versions: ["v0.1.0"] });
  store = openStore(MEMORY, { now: clock });
  project = store.projects.create({ name: "Game", path: repos.main.repoPath, engine: "unity" });
  pack = fakePack(repos);
  (pack as unknown as { parallelTestSlots: () => number }).parallelTestSlots = () => 2;
  pack.tests = (mode) => passedRun(mode, 3);
  workers = fakeWorkers(repos, async (t: PlannedTask, wt) => void (await repos.commit(wt, `Assets/Scripts/${t.slug}/file.cs`, `${t.slug}\n`)));
  const scratch = join(repos.root, "claude");
  mkdirSync(scratch);
  const claude = scriptedClaude(scratch, [structured(PLAN), structured(REVIEW_MERGE), structured(REVIEW_MERGE)]);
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
    ...(opts.parallelDep === undefined ? {} : { parallelTests: opts.parallelDep }),
    parallelTestsSetting: () => parallelTestsFromSettings((k) => store.settings.get(k)),
  });
  commander.wavesSaveDoc(project.id, 1, "Frogs and crabs.");
  const plan = await commander.commanderPlan(project.id, 1);
  await commander.commanderLaunch(plan);
}

afterEach(() => {
  if (store) store.close();
  if (repos) repos.cleanup();
  store = undefined as unknown as Store;
  repos = undefined as unknown as TestRepos;
});

/** Where each mode's tests ran: the play run lands in `_integrate-play` when the second copy is used. */
const playPath = () => pack.testRuns.find((r) => r.mode === "play")?.path ?? "";
const usedSecondCopy = () => /_integrate-play/.test(playPath());

describe("unity.parallelTests in the commander", () => {
  it("uses the second copy when the setting is missing, and again when it's 'true'", async () => {
    await setup();
    await commander.commanderIntegrate(workers.finish("frogs").id);
    expect(usedSecondCopy()).toBe(true);
    pack.testRuns.length = 0;
    store.settings.set(UNITY_PARALLEL_TESTS_KEY, "true");
    await commander.runAllTestsOnDev(project.id);
    expect(usedSecondCopy()).toBe(true);
  });

  it("skips the second copy when the setting is off, read live at each merge and run-all", async () => {
    await setup();
    store.settings.set(UNITY_PARALLEL_TESTS_KEY, "false");
    await commander.commanderIntegrate(workers.finish("frogs").id);
    expect(playPath()).not.toBe("");
    expect(usedSecondCopy()).toBe(false);
    pack.testRuns.length = 0;
    await commander.runAllTestsOnDev(project.id);
    expect(usedSecondCopy()).toBe(false);
    store.settings.set(UNITY_PARALLEL_TESTS_KEY, null); // back on, no restart
    pack.testRuns.length = 0;
    await commander.commanderIntegrate(workers.finish("crabs").id);
    expect(usedSecondCopy()).toBe(true);
  });

  it("deps.parallelTests=false still wins over the setting being on", async () => {
    await setup({ parallelDep: false });
    store.settings.set(UNITY_PARALLEL_TESTS_KEY, "true");
    await commander.commanderIntegrate(workers.finish("frogs").id);
    expect(playPath()).not.toBe("");
    expect(usedSecondCopy()).toBe(false);
    pack.testRuns.length = 0;
    await commander.runAllTestsOnDev(project.id);
    expect(usedSecondCopy()).toBe(false);
  });
});
