// test-speed: the v7 migration, the test_runs repo, and tests:* IPC validation.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { TestSpeedChannels } from "@shared/wave9";
import { migrate, schemaVersion } from "../store/db";
import { migrations } from "../store/migrations";
import { MEMORY, openStore } from "../store";
import { testRunsRepo } from "./repo";
import { createTestSpeed, registerTestSpeedIpc } from "./ipc";

describe("migration v7", () => {
  it("adds test_runs on top of a v6 database, keeping its data", () => {
    const db = new DatabaseSync(":memory:");
    schemaVersion(db);
    for (let i = 0; i < 6; i++) db.exec(migrations[i]!);
    db.exec("DELETE FROM schema_version");
    db.prepare("INSERT INTO schema_version (version) VALUES (6)").run();
    db.prepare("INSERT INTO usage_runs (session_id, kind, started_at) VALUES ('s1', 'review', '2026-11-20')").run();
    expect(migrate(db)).toBe(migrations.length); // test-timings: v8 came later
    expect(migrations.length).toBeGreaterThanOrEqual(7);
    const cols = (db.prepare("PRAGMA table_info(test_runs)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(["project_id", "worker_id", "wave_id", "level", "tree_hash", "edit_passed", "play_passed", "duration_ms", "ok", "finished_at"]));
    expect(db.prepare("SELECT COUNT(*) AS n FROM usage_runs").get()).toEqual({ n: 1 });
    db.close();
  });
});

describe("test_runs repo", () => {
  const at = (n: number) => `2026-11-2${n}T10:00:00.000Z`;

  it("round-trips a run and finds a passing tree at an equal or higher level", () => {
    const store = openStore(MEMORY);
    const repo = testRunsRepo(store.db);
    const r = repo.add({
      projectId: "p", workerId: 3, waveId: 1, level: "quick", treeHash: "abc", edit: { passed: 5, failed: 0, skipped: 1 }, play: null,
      editMs: 1000, durationMs: 1500, ok: true, scope: "Frogs tests", finishedAt: at(1),
    });
    expect(r).toMatchObject({ id: 1, kind: "merge", level: "quick", edit: { passed: 5, failed: 0, skipped: 1 }, play: null, editMs: 1000, playMs: null, ok: true, merged: false, reused: false });
    repo.setMerged(r.id);
    expect(repo.list("p")[0].merged).toBe(true);
    expect(repo.passedTree("p", "abc", "minimal")?.id).toBe(1);
    expect(repo.passedTree("p", "abc", "quick")?.id).toBe(1);
    expect(repo.passedTree("p", "abc", "full")).toBeNull();
    expect(repo.passedTree("q", "abc", "minimal")).toBeNull();
    repo.add({ projectId: "p", level: "full", treeHash: "bad", durationMs: 1, ok: false, finishedAt: at(2) });
    expect(repo.passedTree("p", "bad", "minimal")).toBeNull();
    store.close();
  });

  it("the safety net counts merged runs below full (or failing) since the last full pass reached dev", () => {
    const store = openStore(MEMORY);
    const repo = testRunsRepo(store.db);
    const merged = (level: "full" | "quick" | "minimal", ok = true) => repo.setMerged(repo.add({ projectId: "p", level, durationMs: 1, ok, finishedAt: at(1) }).id);
    expect(repo.safetyNet("p")).toEqual({ mergesSinceFull: 0, lastFullAt: null });
    merged("quick");
    merged("minimal");
    repo.add({ projectId: "p", level: "quick", durationMs: 1, ok: true, finishedAt: at(1) }); // held back: not merged, not counted
    expect(repo.safetyNet("p").mergesSinceFull).toBe(2);
    merged("full");
    expect(repo.safetyNet("p")).toEqual({ mergesSinceFull: 0, lastFullAt: at(1) });
    merged("full", false); // forced in with failures
    merged("quick");
    expect(repo.safetyNet("p").mergesSinceFull).toBe(2);
    repo.add({ projectId: "p", kind: "dev", level: "full", durationMs: 1, ok: true, finishedAt: at(3) });
    expect(repo.safetyNet("p")).toEqual({ mergesSinceFull: 0, lastFullAt: at(3) });
    store.close();
  });

  it("full runs over time and the last full run's slowest tests", () => {
    const store = openStore(MEMORY);
    const repo = testRunsRepo(store.db);
    repo.add({ projectId: "p", level: "full", edit: { passed: 1, failed: 0, skipped: 0 }, editMs: 10, durationMs: 100, ok: true, slowest: [{ name: "A", seconds: 3, mode: "play" }], finishedAt: at(1) });
    repo.add({ projectId: "p", level: "quick", edit: { passed: 1, failed: 0, skipped: 0 }, durationMs: 5, ok: true, finishedAt: at(2) });
    repo.add({ projectId: "p", level: "full", reused: true, durationMs: 0, ok: true, finishedAt: at(3) });
    repo.add({ projectId: "p", level: "full", play: { passed: 2, failed: 0, skipped: 0 }, playMs: 20, durationMs: 200, ok: true, slowest: [{ name: "B", seconds: 4, mode: "play" }], finishedAt: at(4) });
    expect(repo.fullRuns("p").map((r) => r.durationMs)).toEqual([100, 200]);
    expect(repo.lastFullSlowest("p")).toEqual([{ name: "B", seconds: 4, mode: "play" }]);
    expect(repo.lastFull("p")?.play).toEqual({ passed: 2, failed: 0, skipped: 0 });
    store.close();
  });
});

describe("tests:* IPC", () => {
  it("validates arguments and stores the project default", async () => {
    const store = openStore(MEMORY);
    const p = store.projects.create({ name: "G", path: "C:/g", engine: "unity" });
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    const api = createTestSpeed(store, {
      testLevelChoice: () => ({ level: "full", levels: ["full", "minimal"] }),
      runAllTestsOnDev: async () => {
        throw new Error("no");
      },
    });
    registerTestSpeedIpc({ handle: (c, l) => void handlers.set(c, l) }, api);
    const call = (c: string, ...a: unknown[]) => handlers.get(c)!(null, ...a);
    expect(await call(TestSpeedChannels.defaultGet, p.id)).toBe("full");
    expect(await call(TestSpeedChannels.defaultSet, p.id, "quick")).toBe("quick");
    expect(await call(TestSpeedChannels.defaultGet, p.id)).toBe("quick");
    expect(() => call(TestSpeedChannels.defaultSet, p.id, "turbo")).toThrow(/full, quick or minimal/);
    expect(() => call(TestSpeedChannels.choice, p.id, -1)).toThrow(/workerId/);
    await expect(api.testRuns("missing")).rejects.toThrow(/not found/);
    expect(await call(TestSpeedChannels.safetyNet, p.id)).toEqual({ mergesSinceFull: 0, lastFullAt: null });
    store.close();
  });
});
