// test-speed: the test_runs table (migration v7). One row per tested merge, and per "Run all tests on dev".
import type { DatabaseSync } from "node:sqlite";
import { recordCaseTimes, type CaseTime } from "./times"; // test-timings
import { isTestLevel, levelCovers, type SlowTest, type TestCounts, type TestLevel, type TestRunRecord, type TestSafetyNet } from "@shared/wave9";

export interface NewTestRun {
  projectId: string;
  workerId?: number | null;
  waveId?: number | null;
  kind?: "merge" | "dev";
  label?: string | null;
  level: TestLevel;
  treeHash?: string | null;
  edit?: TestCounts | null;
  play?: TestCounts | null;
  editMs?: number | null;
  playMs?: number | null;
  durationMs: number;
  ok: boolean;
  merged?: boolean;
  reused?: boolean;
  scope?: string | null;
  slowest?: SlowTest[];
  finishedAt: string;
  /** test-timings: every test's time in this run (stored in test_case_times; ignored for reused runs). */
  cases?: CaseTime[];
}

interface Row {
  id: number;
  project_id: string;
  worker_id: number | null;
  wave_id: number | null;
  kind: string;
  label: string | null;
  level: string;
  tree_hash: string | null;
  edit_passed: number | null;
  edit_failed: number | null;
  edit_skipped: number | null;
  play_passed: number | null;
  play_failed: number | null;
  play_skipped: number | null;
  edit_ms: number | null;
  play_ms: number | null;
  duration_ms: number;
  ok: number;
  merged: number;
  reused: number;
  scope: string | null;
  slowest_json: string | null;
  finished_at: string;
}

const counts = (p: number | null, f: number | null, s: number | null): TestCounts | null =>
  p === null && f === null && s === null ? null : { passed: p ?? 0, failed: f ?? 0, skipped: s ?? 0 };

function toRecord(r: Row): TestRunRecord {
  return {
    id: r.id,
    projectId: r.project_id,
    workerId: r.worker_id,
    waveId: r.wave_id,
    kind: r.kind === "dev" ? "dev" : "merge",
    label: r.label,
    level: isTestLevel(r.level) ? r.level : "full",
    treeHash: r.tree_hash,
    edit: counts(r.edit_passed, r.edit_failed, r.edit_skipped),
    play: counts(r.play_passed, r.play_failed, r.play_skipped),
    editMs: r.edit_ms,
    playMs: r.play_ms,
    durationMs: r.duration_ms,
    ok: r.ok === 1,
    merged: r.merged === 1,
    reused: r.reused === 1,
    scope: r.scope,
    finishedAt: r.finished_at,
  };
}

export interface TestRunsRepo {
  add(run: NewTestRun): TestRunRecord;
  setMerged(id: number): void;
  /** Newest first. */
  list(projectId: string, limit?: number): TestRunRecord[];
  /** The newest passing run of this exact tree at `level` or higher, if any (for skipping an exact re-test). */
  passedTree(projectId: string, treeHash: string, level: TestLevel): TestRunRecord | null;
  /** The newest full run that ran PlayMode (for "214 of 884"). */
  lastFull(projectId: string): TestRunRecord | null;
  safetyNet(projectId: string): TestSafetyNet;
  /** Full runs that actually ran tests, oldest first. */
  fullRuns(projectId: string, limit?: number): TestRunRecord[];
  /** The slowest tests stored with the newest full run that has them. */
  lastFullSlowest(projectId: string): SlowTest[];
}

export function testRunsRepo(db: DatabaseSync): TestRunsRepo {
  const one = (sql: string, ...args: (string | number)[]): Row | undefined => db.prepare(sql).get(...args) as Row | undefined;
  const all = (sql: string, ...args: (string | number)[]): Row[] => db.prepare(sql).all(...args) as unknown as Row[];

  return {
    add(run) {
      const res = db
        .prepare(
          `INSERT INTO test_runs (project_id, worker_id, wave_id, kind, label, level, tree_hash,
             edit_passed, edit_failed, edit_skipped, play_passed, play_failed, play_skipped,
             edit_ms, play_ms, duration_ms, ok, merged, reused, scope, slowest_json, finished_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          run.projectId,
          run.workerId ?? null,
          run.waveId ?? null,
          run.kind ?? "merge",
          run.label ?? null,
          run.level,
          run.treeHash ?? null,
          run.edit?.passed ?? null,
          run.edit?.failed ?? null,
          run.edit?.skipped ?? null,
          run.play?.passed ?? null,
          run.play?.failed ?? null,
          run.play?.skipped ?? null,
          run.editMs ?? null,
          run.playMs ?? null,
          Math.round(run.durationMs),
          run.ok ? 1 : 0,
          run.merged ? 1 : 0,
          run.reused ? 1 : 0,
          run.scope ?? null,
          run.slowest?.length ? JSON.stringify(run.slowest) : null,
          run.finishedAt,
        );
      const id = Number(res.lastInsertRowid);
      if (!run.reused && run.cases?.length) recordCaseTimes(db, id, run.cases); // test-timings
      return toRecord(one("SELECT * FROM test_runs WHERE id = ?", id)!);
    },

    setMerged(id) {
      db.prepare("UPDATE test_runs SET merged = 1 WHERE id = ?").run(id);
    },

    list(projectId, limit = 100) {
      return all("SELECT * FROM test_runs WHERE project_id = ? ORDER BY id DESC LIMIT ?", projectId, limit).map(toRecord);
    },

    passedTree(projectId, treeHash, level) {
      const rows = all("SELECT * FROM test_runs WHERE project_id = ? AND tree_hash = ? AND ok = 1 ORDER BY id DESC", projectId, treeHash);
      const hit = rows.map(toRecord).find((r) => levelCovers(r.level, level));
      return hit ?? null;
    },

    lastFull(projectId) {
      const r = one(
        "SELECT * FROM test_runs WHERE project_id = ? AND level = 'full' AND reused = 0 AND play_passed IS NOT NULL ORDER BY id DESC LIMIT 1",
        projectId,
      );
      return r ? toRecord(r) : null;
    },

    safetyNet(projectId) {
      // dev passed every test at its last passing full run that reached dev: a merged full merge, or a dev run.
      const last = one(
        "SELECT * FROM test_runs WHERE project_id = ? AND level = 'full' AND ok = 1 AND (kind = 'dev' OR merged = 1) ORDER BY id DESC LIMIT 1",
        projectId,
      );
      const since = last?.id ?? 0;
      const row = db
        .prepare(
          "SELECT COUNT(*) AS n FROM test_runs WHERE project_id = ? AND id > ? AND kind = 'merge' AND merged = 1 AND (level != 'full' OR ok = 0)",
        )
        .get(projectId, since) as { n: number };
      return { mergesSinceFull: row.n, lastFullAt: last?.finished_at ?? null };
    },

    fullRuns(projectId, limit = 30) {
      return all(
        "SELECT * FROM test_runs WHERE project_id = ? AND level = 'full' AND reused = 0 AND (edit_passed IS NOT NULL OR play_passed IS NOT NULL) ORDER BY id DESC LIMIT ?",
        projectId,
        limit,
      )
        .map(toRecord)
        .reverse();
    },

    lastFullSlowest(projectId) {
      const r = one(
        "SELECT slowest_json FROM test_runs WHERE project_id = ? AND level = 'full' AND slowest_json IS NOT NULL ORDER BY id DESC LIMIT 1",
        projectId,
      );
      if (!r?.slowest_json) return [];
      try {
        const v = JSON.parse(r.slowest_json) as SlowTest[];
        return Array.isArray(v) ? v : [];
      } catch {
        return [];
      }
    },
  };
}
