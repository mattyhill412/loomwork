// test-timings: the v8 migration, recording case times from parsed results, pruning and the Test times queries.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { TestRunResult } from "@shared/wave";
import { areaOf, fixtureOf, splitTestName, TestTimesChannels } from "@shared/wave11";
import { summarizeTests } from "../engines/unity/parse";
import { migrate, schemaVersion } from "../store/db";
import { migrations } from "../store/migrations";
import { MEMORY, openStore, type Store } from "../store";
import { testRunsRepo } from "./repo";
import { caseTimesOf, median, pruneCaseTimes, testTimes, type CaseTime } from "./times";
import { createTestTimes, registerTestTimesIpc } from "./timesIpc";

const at = (n: number) => `2026-11-${String(n).padStart(2, "0")}T10:00:00.000Z`;

function xml(cases: { name: string; seconds: number; result?: string }[]): string {
  const body = cases
    .map((c) =>
      c.result === "Failed"
        ? `<test-case fullname="${c.name}" result="Failed" duration="${c.seconds}"><failure><message><![CDATA[boom]]></message></failure></test-case>`
        : `<test-case fullname="${c.name}" result="${c.result ?? "Passed"}" duration="${c.seconds}" />`,
    )
    .join("\r\n");
  const failed = cases.filter((c) => c.result === "Failed").length;
  return `<?xml version="1.0"?>\r\n<test-run total="${cases.length}" passed="${cases.length - failed}" failed="${failed}" skipped="0" duration="9"><test-suite>${body}</test-suite></test-run>`;
}

const result = (mode: "edit" | "play", cases: { name: string; seconds: number; result?: string }[], extra: Partial<TestRunResult> = {}): TestRunResult => ({
  mode,
  summary: summarizeTests(mode, "", xml(cases), 0),
  flaky: [],
  failing: [],
  ...extra,
});

/** Adds a full run with these case times (all EditMode, passed). */
function fullRun(store: Store, project: string, n: number, cases: Record<string, number>, over: { level?: "full" | "quick"; reused?: boolean } = {}) {
  const list: CaseTime[] = Object.entries(cases).map(([name, seconds]) => ({ platform: "EditMode", name, seconds, outcome: "passed" }));
  return testRunsRepo(store.db).add({
    projectId: project, level: over.level ?? "full", reused: over.reused, edit: { passed: list.length, failed: 0, skipped: 0 },
    durationMs: 1000 * n, ok: true, cases: list, finishedAt: at(n),
  });
}

describe("migration v8", () => {
  it("adds test_case_times on top of a v7 database, keeping its runs, deleted with their run", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    schemaVersion(db);
    for (let i = 0; i < 7; i++) db.exec(migrations[i]!);
    db.exec("DELETE FROM schema_version");
    db.prepare("INSERT INTO schema_version (version) VALUES (7)").run();
    db.prepare("INSERT INTO test_runs (project_id, level, ok, finished_at) VALUES ('p', 'full', 1, 'x')").run();
    expect(migrate(db)).toBe(8);
    expect(migrations).toHaveLength(8);
    const cols = (db.prepare("PRAGMA table_info(test_case_times)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(["run_id", "platform", "name", "fixture", "seconds", "outcome"]);
    const idx = (db.prepare("PRAGMA index_list(test_case_times)").all() as { name: string }[]).map((i) => i.name).sort();
    expect(idx).toEqual(["test_case_times_name", "test_case_times_run"]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM test_runs").get()).toEqual({ n: 1 });
    db.prepare("INSERT INTO test_case_times VALUES (1, 'EditMode', 'A.B', 'A', 1, 'passed')").run();
    expect(() => db.prepare("INSERT INTO test_case_times VALUES (99, 'EditMode', 'A.B', 'A', 1, 'passed')").run()).toThrow();
    db.prepare("DELETE FROM test_runs WHERE id = 1").run();
    expect(db.prepare("SELECT COUNT(*) AS n FROM test_case_times").get()).toEqual({ n: 0 });
    db.close();
  });
});

describe("test names", () => {
  it("finds the fixture and area, keeping parameters with dots whole", () => {
    expect(splitTestName('G.Tests.Ball.RollTests.Rolls(1.5f,"a.b")')).toEqual(["G", "Tests", "Ball", "RollTests", 'Rolls(1.5f,"a.b")']);
    expect(fixtureOf("PocketOrchard.Tests.Player.MoveTests.Jumps")).toBe("PocketOrchard.Tests.Player.MoveTests");
    expect(areaOf("PocketOrchard.Tests.Player.MoveTests.Jumps")).toBe("Player");
    expect(areaOf("PocketOrchard.Tests.Player.Sub.MoveTests.Jumps")).toBe("Player");
    expect(areaOf("Game.Combat.HitTests.Hits")).toBe("Game.Combat"); // no "Tests" segment: the namespace
    expect(areaOf("PocketOrchard.Tests.MoveTests.Jumps")).toBe("PocketOrchard.Tests"); // nothing after Tests
    expect(areaOf("MoveTests.Jumps")).toBe("Other");
    expect(fixtureOf("Lonely")).toBe("Lonely");
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
});

describe("recording from parsed results", () => {
  it("turns NUnit results (with durations) into case times with outcomes", () => {
    const results = [
      result("edit", [{ name: "G.Tests.Ui.MenuTests.Opens", seconds: 0.25 }, { name: "G.Tests.Ui.MenuTests.Closes", seconds: 0.5, result: "Failed" }], {
        failing: ["G.Tests.Ui.MenuTests.Closes"],
      }),
      result("play", [{ name: "G.Tests.Player.MoveTests.Jumps", seconds: 3.5, result: "Failed" }], { flaky: ["G.Tests.Player.MoveTests.Jumps"] }),
    ];
    const cases = caseTimesOf(results);
    expect(cases).toEqual([
      { platform: "EditMode", name: "G.Tests.Ui.MenuTests.Opens", seconds: 0.25, outcome: "passed" },
      { platform: "EditMode", name: "G.Tests.Ui.MenuTests.Closes", seconds: 0.5, outcome: "failed" },
      { platform: "PlayMode", name: "G.Tests.Player.MoveTests.Jumps", seconds: 3.5, outcome: "flaky" },
    ]);
    expect(caseTimesOf(undefined)).toEqual([]);

    const store = openStore(MEMORY);
    const run = testRunsRepo(store.db).add({ projectId: "p", level: "full", durationMs: 5000, ok: false, cases, finishedAt: at(1) });
    const rows = store.db.prepare("SELECT run_id, platform, name, fixture, seconds, outcome FROM test_case_times ORDER BY rowid").all();
    expect(rows).toEqual(cases.map((c) => ({ run_id: run.id, ...c, fixture: fixtureOf(c.name) })));
    // a reused run (tests skipped) stores no times
    testRunsRepo(store.db).add({ projectId: "p", level: "full", reused: true, durationMs: 0, ok: true, cases, finishedAt: at(2) });
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM test_case_times").get()).toEqual({ n: 3 });
    store.close();
  });
});

describe("pruning", () => {
  it("keeps the case times of the newest 30 runs per project, and leaves other projects alone", () => {
    const store = openStore(MEMORY);
    for (let n = 1; n <= 32; n++) fullRun(store, "p", n, { "A.T.x": n });
    fullRun(store, "q", 1, { "A.T.x": 1 });
    const runs = store.db.prepare("SELECT DISTINCT c.run_id AS id FROM test_case_times c JOIN test_runs r ON r.id = c.run_id WHERE r.project_id = 'p' ORDER BY id").all() as { id: number }[];
    expect(runs).toHaveLength(30);
    expect(runs[0]!.id).toBe(3);
    expect(store.db.prepare("SELECT COUNT(*) AS n FROM test_runs").get()).toEqual({ n: 33 }); // the runs themselves stay
    expect(testTimes(store.db, "q").runs).toHaveLength(1);
    pruneCaseTimes(store.db, "p", 2);
    expect(testTimes(store.db, "p").runs.map((r) => r.runId)).toEqual([31, 32]);
    store.close();
  });
});

describe("Test times queries", () => {
  it("is empty with no recorded times", () => {
    const store = openStore(MEMORY);
    testRunsRepo(store.db).add({ projectId: "p", level: "full", durationMs: 1, ok: true, finishedAt: at(1) });
    expect(testTimes(store.db, "p")).toEqual({ runs: [], slowest: [], fixtures: [], areas: [], slower: [] });
    store.close();
  });

  it("slowest tests and fixtures of the latest full run, time by area, suite time per run", () => {
    const store = openStore(MEMORY);
    fullRun(store, "p", 1, { "G.Tests.Player.Move.Jump": 1, "G.Tests.Player.Move.Run": 2, "G.Tests.Ui.Menu.Open": 3 });
    fullRun(store, "p", 2, { "G.Tests.Player.Move.Jump": 5 }, { level: "quick" }); // not a full run: ignored
    fullRun(store, "p", 3, { "G.Tests.Player.Move.Jump": 4, "G.Tests.Player.Move.Run": 2, "G.Tests.Ui.Menu.Open": 1, "G.Tests.Ui.Menu.New": 0.5 });
    const t = testTimes(store.db, "p");
    expect(t.runs).toEqual([
      { runId: 1, finishedAt: at(1), seconds: 6, durationMs: 1000, tests: 3 },
      { runId: 3, finishedAt: at(3), seconds: 7.5, durationMs: 3000, tests: 4 },
    ]);
    expect(t.slowest).toEqual([
      { name: "G.Tests.Player.Move.Jump", fixture: "G.Tests.Player.Move", platform: "EditMode", seconds: 4, trend: "up" },
      { name: "G.Tests.Player.Move.Run", fixture: "G.Tests.Player.Move", platform: "EditMode", seconds: 2, trend: "flat" },
      { name: "G.Tests.Ui.Menu.Open", fixture: "G.Tests.Ui.Menu", platform: "EditMode", seconds: 1, trend: "down" },
      { name: "G.Tests.Ui.Menu.New", fixture: "G.Tests.Ui.Menu", platform: "EditMode", seconds: 0.5, trend: null },
    ]);
    expect(t.fixtures).toEqual([
      { name: "G.Tests.Player.Move", seconds: 6, tests: 2, platform: "EditMode", avgSec: 3 },
      { name: "G.Tests.Ui.Menu", seconds: 1.5, tests: 2, platform: "EditMode", avgSec: 0.75 },
    ]);
    expect(t.areas).toEqual([
      { name: "Player", seconds: 6, tests: 2 },
      { name: "Ui", seconds: 1.5, tests: 2 },
    ]);
    expect(t.slower).toEqual([]); // only 2 full runs
    store.close();
  });

  it("gives each fixture its platform (the one with more time) and its average per test", () => {
    const store = openStore(MEMORY);
    const cases: CaseTime[] = [
      { platform: "PlayMode", name: "G.Tests.Player.Dash.A", seconds: 3, outcome: "passed" },
      { platform: "PlayMode", name: "G.Tests.Player.Dash.B", seconds: 1, outcome: "failed" },
      { platform: "EditMode", name: "G.Tests.Both.Mix.A", seconds: 0.5, outcome: "passed" },
      { platform: "PlayMode", name: "G.Tests.Both.Mix.B", seconds: 1.5, outcome: "passed" },
      { platform: "EditMode", name: "G.Tests.Ui.Menu.A", seconds: 0.25, outcome: "passed" },
    ];
    testRunsRepo(store.db).add({ projectId: "p", level: "full", durationMs: 1000, ok: true, cases, finishedAt: at(1) });
    expect(testTimes(store.db, "p").fixtures).toEqual([
      { name: "G.Tests.Player.Dash", seconds: 4, tests: 2, platform: "PlayMode", avgSec: 2 },
      { name: "G.Tests.Both.Mix", seconds: 2, tests: 2, platform: "PlayMode", avgSec: 1 },
      { name: "G.Tests.Ui.Menu", seconds: 0.25, tests: 1, platform: "EditMode", avgSec: 0.25 },
    ]);
    store.close();
  });

  it("caps the slowest list at 20", () => {
    const store = openStore(MEMORY);
    fullRun(store, "p", 1, Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`N.Tests.A.F.t${i}`, i])));
    const t = testTimes(store.db, "p");
    expect(t.slowest).toHaveLength(20);
    expect(t.slowest[0]!.seconds).toBe(24);
    store.close();
  });

  describe("getting slower", () => {
    const runsOf = (store: Store, series: Record<string, number>[]) => series.forEach((c, i) => fullRun(store, "p", i + 1, c));

    it("needs at least 4 runs", () => {
      const store = openStore(MEMORY);
      runsOf(store, [{ "A.T.slow": 1 }, { "A.T.slow": 5 }, { "A.T.slow": 5 }]);
      expect(testTimes(store.db, "p").slower).toEqual([]);
      store.close();
    });

    it("flags a recent median over 1.5× the earlier median with 0.5 s growth", () => {
      const store = openStore(MEMORY);
      runsOf(store, [
        { "A.T.slow": 1, "A.T.small": 0.1, "A.T.steady": 2, "A.T.new": 0, "A.T.spike": 1 },
        { "A.T.slow": 1.2, "A.T.small": 0.1, "A.T.steady": 2, "A.T.spike": 1 },
        { "A.T.slow": 3, "A.T.small": 0.4, "A.T.steady": 2.2, "A.T.spike": 9, "A.T.new": 3 },
        { "A.T.slow": 3.1, "A.T.small": 0.5, "A.T.steady": 2.1, "A.T.spike": 1, "A.T.new": 3 },
        { "A.T.slow": 2.9, "A.T.small": 0.4, "A.T.steady": 2.3, "A.T.spike": 1, "A.T.new": 3 },
      ]);
      const slower = testTimes(store.db, "p").slower;
      // small: 4× but only +0.3 s. steady: +0.2 s and under 1.5×. spike: one slow run, median unchanged.
      // new: before median is 0 (run 1) → 3 s now, counts.
      expect(slower).toEqual([
        { name: "A.T.new", fixture: "A.T", platform: "EditMode", beforeSec: 0, afterSec: 3 },
        { name: "A.T.slow", fixture: "A.T", platform: "EditMode", beforeSec: 1.1, afterSec: 3 },
      ]);
      store.close();
    });

    it("skips tests with no earlier runs or not in the last 3", () => {
      const store = openStore(MEMORY);
      runsOf(store, [{ "A.T.gone": 1 }, { "A.T.gone": 1 }, { "A.T.fresh": 9 }, { "A.T.fresh": 9 }, { "A.T.fresh": 9 }]);
      expect(testTimes(store.db, "p").slower).toEqual([]);
      store.close();
    });
  });
});

describe("tests:times IPC", () => {
  it("validates the project id and answers for a known project", async () => {
    const store = openStore(MEMORY);
    const p = store.projects.create({ name: "G", path: "C:/g", engine: "unity" });
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    const api = createTestTimes(store);
    registerTestTimesIpc({ handle: (c, l) => void handlers.set(c, l) }, api);
    const call = (...a: unknown[]) => handlers.get(TestTimesChannels.get)!(null, ...a);
    expect(() => call("")).toThrow(/projectId/);
    await expect(api.testTimes("missing")).rejects.toThrow(/not found/);
    expect(await call(p.id)).toEqual({ runs: [], slowest: [], fixtures: [], areas: [], slower: [] });
    store.close();
  });
});
