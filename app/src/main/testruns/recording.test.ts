// test-timings: merges and "Run all tests on dev" record every test's time (commander call sites, fakes only).
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PlannedTask } from "@shared/wave";
import { AgentRegistry } from "../agents/registry";
import { MEMORY, openStore, type Project, type Store } from "../store";
import { createCommander, type Commander } from "../commander/commander";
import { fakePack, fakeWorkers, makeRepos, passedRun, REVIEW_MERGE, scriptedClaude, structured, task, type FakePack, type FakeWorkers, type TestRepos } from "../commander/testkit";
import { testTimes } from "./times";

let repos: TestRepos;
let store: Store;
let project: Project;
let pack: FakePack;
let workers: FakeWorkers;
let commander: Commander;
const clock = () => new Date("2026-11-21T12:00:00.000Z");

async function setup() {
  repos = await makeRepos({ versions: ["v0.1.0"] });
  store = openStore(MEMORY, { now: clock });
  project = store.projects.create({ name: "Game", path: repos.main.repoPath, engine: "unity" });
  pack = fakePack(repos);
  pack.tests = (mode) =>
    mode === "edit"
      ? { ...passedRun("edit", 1), durations: [{ name: "G.Tests.Ui.MenuTests.Opens", seconds: 0.2 }] }
      : { ...passedRun("play", 2), durations: [{ name: "G.Tests.Player.MoveTests.Jumps", seconds: 4 }, { name: "G.Tests.Player.MoveTests.Runs", seconds: 1 }] };
  workers = fakeWorkers(repos, async (t: PlannedTask, wt) => void (await repos.commit(wt, `Assets/Scripts/${t.slug}/file.cs`, `${t.slug}\n`)));
  const scratch = join(repos.root, "claude");
  mkdirSync(scratch);
  const claude = scriptedClaude(scratch, [structured({ tasks: [task("frogs")], checks: [], questions: [] }), structured(REVIEW_MERGE)]);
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
    parallelTests: false,
  });
  commander.wavesSaveDoc(project.id, 1, "Frogs.");
  await commander.commanderLaunch(await commander.commanderPlan(project.id, 1));
}

afterEach(() => {
  if (store) store.close();
  if (repos) repos.cleanup();
  store = undefined as unknown as Store;
  repos = undefined as unknown as TestRepos;
});

const caseRows = () => store.db.prepare("SELECT run_id, platform, name, fixture, seconds, outcome FROM test_case_times ORDER BY run_id, name").all();

describe("recording test times", () => {
  it("a full merge and Run all tests on dev both store every case", async () => {
    await setup();
    await commander.commanderIntegrate(workers.finish("frogs").id, { testLevel: "full" });
    expect(caseRows()).toEqual([
      { run_id: 1, platform: "PlayMode", name: "G.Tests.Player.MoveTests.Jumps", fixture: "G.Tests.Player.MoveTests", seconds: 4, outcome: "passed" },
      { run_id: 1, platform: "PlayMode", name: "G.Tests.Player.MoveTests.Runs", fixture: "G.Tests.Player.MoveTests", seconds: 1, outcome: "passed" },
      { run_id: 1, platform: "EditMode", name: "G.Tests.Ui.MenuTests.Opens", fixture: "G.Tests.Ui.MenuTests", seconds: 0.2, outcome: "passed" },
    ]);
    const rec = await commander.runAllTestsOnDev(project.id);
    expect(rec.kind).toBe("dev");
    expect(caseRows().filter((r) => (r as { run_id: number }).run_id === rec.id)).toHaveLength(3);
    const t = testTimes(store.db, project.id);
    expect(t.runs.map((r) => r.seconds)).toEqual([5.2, 5.2]);
    expect(t.areas.map((a) => a.name)).toEqual(["Player", "Ui"]);
    expect(t.slowest[0]).toMatchObject({ name: "G.Tests.Player.MoveTests.Jumps", trend: "flat" });
  });
});
