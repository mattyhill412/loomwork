// run-all-progress: the stages and platform rows of "Run all tests on dev". Temp repos and a fake engine pack:
// never the real claude or Unity.
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RunAllProgress } from "@shared/wave10";
import { AgentRegistry } from "../agents/registry";
import { MEMORY, openStore, type Project, type Store } from "../store";
import { createCommander, type Commander } from "./commander";
import { registerRunAllProgressIpc } from "./runAllProgressIpc";
import { createRunAllHub } from "./runAllProgress";
import { failedRun, fakePack, fakeWorkers, makeRepos, passedRun, type FakePack, type TestRepos } from "./testkit";

let repos: TestRepos;
let store: Store;
let project: Project;
let pack: FakePack;
let commander: Commander;
let pushed: RunAllProgress[];

const clock = () => new Date("2026-11-22T12:00:00.000Z");

async function setup(opts: { parallel?: boolean; slots?: number } = {}) {
  repos = await makeRepos({ versions: ["v0.1.0"] });
  store = openStore(MEMORY, { now: clock });
  project = store.projects.create({ name: "Game", path: repos.main.repoPath, engine: "unity" });
  pack = fakePack(repos);
  pack.tests = (mode) => passedRun(mode, mode === "edit" ? 20 : 8);
  if (opts.slots !== undefined) pack.parallelTestSlots = () => opts.slots!;
  pushed = [];
  commander = createCommander({
    store,
    registry: new AgentRegistry(),
    git: repos.gitFor,
    workers: fakeWorkers(repos),
    enginePackFor: () => pack,
    claude: async () => {
      throw new Error("no claude in these tests");
    },
    logsDir: join(repos.root, "logs"),
    integrationRoot: join(repos.root, "integration"),
    now: clock,
    parallelTests: opts.parallel ?? false,
    onProgress: (p) => pushed.push(p),
  });
}

afterEach(() => {
  if (store) store.close();
  if (repos) repos.cleanup();
  store = undefined as unknown as Store;
  repos = undefined as unknown as TestRepos;
});

const steps = (p: RunAllProgress | null) => (p?.steps ?? []).map((s) => [s.stage, s.state]);
/** Each distinct `stage` in push order. */
const stageOrder = () => pushed.map((p) => p.stage).filter((s, i, a) => s !== a[i - 1]);

describe("Run all tests on dev: stages", () => {
  it("one copy: latest dev, compiling, EditMode, PlayMode, reading, done", async () => {
    await setup();
    const rec = await commander.runAllTestsOnDev(project.id);
    expect(rec.ok).toBe(true);
    expect(stageOrder()).toEqual(["latest-dev", "compiling", "edit-tests", "play-tests", "reading", "done"]);
    const p = commander.runAllProgress(project.id)!;
    expect(steps(p)).toEqual([
      ["latest-dev", "done"],
      ["compiling", "done"],
      ["edit-tests", "done"],
      ["play-tests", "done"],
      ["reading", "done"],
    ]);
    expect(p.stage).toBe("done");
    expect(p.finishedAt).toBe("2026-11-22T12:00:00.000Z");
    expect(p.platforms?.editMode).toMatchObject({ state: "done", passed: 20, failed: 0 });
    expect(p.platforms?.playMode).toMatchObject({ state: "done", passed: 8, failed: 0 });
    // while EditMode ran, PlayMode was still waiting
    const mid = pushed.find((x) => x.stage === "edit-tests")!;
    expect(mid.platforms?.editMode?.state).toBe("running");
    expect(mid.platforms?.playMode?.state).toBe("waiting");
  });

  it("two copies: the second copy is prepared, then both modes run at once", async () => {
    await setup({ parallel: true, slots: 2 });
    await commander.runAllTestsOnDev(project.id);
    expect(stageOrder()).toEqual(["latest-dev", "compiling", "second-copy", "edit-tests", "play-tests", "reading", "done"]);
    expect(steps(commander.runAllProgress(project.id)).map((s) => s[0])).toEqual(["latest-dev", "compiling", "second-copy", "edit-tests", "play-tests", "reading"]);
    const both = pushed.find((x) => x.stage === "play-tests")!;
    expect(both.platforms?.editMode?.state).toBe("running");
    expect(both.platforms?.playMode?.state).toBe("running");
  });

  it("no second copy stage when there's only one free slot", async () => {
    await setup({ parallel: true, slots: 1 });
    await commander.runAllTestsOnDev(project.id);
    expect(stageOrder()).not.toContain("second-copy");
  });
});

describe("Run all tests on dev: failures", () => {
  it("a compile failure marks Compiling and skips both platforms", async () => {
    await setup();
    pack.result = { ok: false, headline: "2 compile errors", errors: [{ message: "x" }] };
    const rec = await commander.runAllTestsOnDev(project.id);
    expect(rec.ok).toBe(false);
    const p = commander.runAllProgress(project.id)!;
    expect(steps(p)).toEqual([["latest-dev", "done"], ["compiling", "failed"]]);
    expect(p).toMatchObject({ stage: "failed", detail: "2 compile errors" });
    expect(p.platforms?.editMode?.state).toBe("skipped");
    expect(p.platforms?.playMode?.state).toBe("skipped");
  });

  it("failing PlayMode tests mark the PlayMode stage, not EditMode", async () => {
    await setup();
    pack.tests = (mode) => (mode === "play" ? failedRun("play", ["G.Tests.X.Y"], 7) : passedRun(mode, 20));
    await commander.runAllTestsOnDev(project.id);
    const p = commander.runAllProgress(project.id)!;
    expect(steps(p)).toEqual([
      ["latest-dev", "done"],
      ["compiling", "done"],
      ["edit-tests", "done"],
      ["play-tests", "failed"],
      ["reading", "done"],
    ]);
    expect(p.stage).toBe("failed");
    expect(p.platforms?.playMode).toMatchObject({ state: "failed", passed: 7, failed: 1 });
    expect(p.platforms?.editMode?.state).toBe("done");
  });

  it("failing EditMode skips PlayMode", async () => {
    await setup();
    pack.tests = (mode) => (mode === "edit" ? failedRun("edit", ["G.E"]) : passedRun(mode));
    await commander.runAllTestsOnDev(project.id);
    const p = commander.runAllProgress(project.id)!;
    expect(steps(p).map((s) => s[0])).not.toContain("play-tests");
    expect(p.platforms?.editMode?.state).toBe("failed");
    expect(p.platforms?.playMode).toMatchObject({ state: "skipped", detail: "Skipped: EditMode failed" });
  });

  it("an error marks the stage it happened in", async () => {
    await setup();
    pack.check = async () => {
      throw new Error("Unity crashed");
    };
    await expect(commander.runAllTestsOnDev(project.id)).rejects.toThrow("Unity crashed");
    const p = commander.runAllProgress(project.id)!;
    expect(steps(p)).toEqual([["latest-dev", "done"], ["compiling", "failed"]]);
    expect(p).toMatchObject({ stage: "failed", detail: "Unity crashed" });
  });

  it("flaky failures that pass on a rerun end done", async () => {
    await setup();
    pack.tests = (mode, filter) => (mode === "edit" && !filter ? failedRun("edit", ["G.Flaky"]) : passedRun(mode));
    const rec = await commander.runAllTestsOnDev(project.id);
    expect(rec.ok).toBe(true);
    const p = commander.runAllProgress(project.id)!;
    expect(p.platforms?.editMode?.state).toBe("done");
    expect(p.stage).toBe("done");
  });
});

describe("Run all tests on dev: counts and state", () => {
  it("passes the engine's live counts through, and never invents any", async () => {
    await setup();
    const seen: (RunAllProgress["platforms"] | undefined)[] = [];
    const own = pack.runTests.bind(pack);
    pack.runTests = async (path, mode, o) => {
      seen.push(commander.runAllProgress(project.id)?.platforms);
      if (mode === "play") o?.onProgress?.({ passed: 3, failed: 0, skipped: 0, total: 8 });
      seen.push(commander.runAllProgress(project.id)?.platforms);
      return own(path, mode, o);
    };
    await commander.runAllTestsOnDev(project.id);
    expect(seen[0]?.editMode).toEqual({ state: "running", startedAt: "2026-11-22T12:00:00.000Z" }); // no count yet
    expect(seen[3]?.playMode).toMatchObject({ state: "running", passed: 3, total: 8 });
  });

  it("keeps the last run's progress for a view that comes back, and refuses a second run at once", async () => {
    await setup();
    expect(commander.runAllProgress(project.id)).toBeNull();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const own = pack.runTests.bind(pack);
    pack.runTests = async (path, mode, o) => {
      if (mode === "edit") await gate;
      return own(path, mode, o);
    };
    const run = commander.runAllTestsOnDev(project.id);
    while (commander.runAllProgress(project.id)?.stage !== "edit-tests") await new Promise((r) => setTimeout(r, 5));
    // "remount": a fresh read mid-run gets the same state
    expect(commander.runAllProgress(project.id)).toEqual(pushed[pushed.length - 1]);
    await expect(commander.runAllTestsOnDev(project.id)).rejects.toThrow(/already running/);
    release();
    await run;
    expect(commander.runAllProgress(project.id)?.stage).toBe("done");
  });

  it("the IPC get handler and push go to every open window", async () => {
    await setup();
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    const sent: [string, unknown][] = [];
    const win = { isDestroyed: () => false, webContents: { send: (c: string, p: unknown) => sent.push([c, p]) } };
    const off = registerRunAllProgressIpc({ handle: (c, l) => handlers.set(c, l) }, commander, { getAllWindows: () => [win] });
    await commander.runAllTestsOnDev(project.id);
    off();
    expect(sent.length).toBeGreaterThan(3);
    expect(sent.every(([c]) => c === "testing:runAllProgress")).toBe(true);
    expect((handlers.get("testing:runAllProgressGet")!(null, project.id) as RunAllProgress).stage).toBe("done");
    expect(() => handlers.get("testing:runAllProgressGet")!(null, "")).toThrow();
  });

  it("a broken listener doesn't break the run", () => {
    const hub = createRunAllHub(clock, () => {
      throw new Error("boom");
    });
    const t = hub.start("p");
    t.stage("compiling");
    t.finish(true);
    expect(hub.get("p")?.stage).toBe("done");
    expect(hub.running("p")).toBe(false);
  });
});
