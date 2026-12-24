// test-timings: every test's time per recorded run (test_case_times, migration v8) and the Test times queries.
import type { DatabaseSync } from "node:sqlite";
import type { TestRunResult } from "@shared/wave";
import {
  areaOf,
  fixtureOf,
  TEST_SLOWER_FACTOR,
  TEST_SLOWER_MIN_GROWTH_SEC,
  TEST_SLOWER_RECENT_RUNS,
  TEST_TIMES_KEEP_RUNS,
  type SlowerTest,
  type SlowTestTime,
  type TestCaseOutcome,
  type TestPlatform,
  type TestTimeGroup,
  type TestTimesRun,
  type TestTrend,
} from "@shared/wave11";
import type { TestFixtureTime, TestTimesWithFixtures } from "@shared/wave12";

export interface CaseTime {
  platform: TestPlatform;
  name: string;
  seconds: number;
  outcome: TestCaseOutcome;
}

/** Every test case (with its time) from a run's results. Failing and flaky lists win over "passed". */
export function caseTimesOf(results: TestRunResult[] | undefined): CaseTime[] {
  const out: CaseTime[] = [];
  for (const r of results ?? []) {
    const platform: TestPlatform = r.mode === "edit" ? "EditMode" : "PlayMode";
    const failing = new Set([...(r.failing ?? []), ...(r.summary.failedTests ?? [])].filter((n) => !(r.flaky ?? []).includes(n)));
    const flaky = new Set(r.flaky ?? []);
    for (const d of r.summary.durations ?? []) {
      const outcome: TestCaseOutcome = flaky.has(d.name) ? "flaky" : failing.has(d.name) ? "failed" : "passed";
      out.push({ platform, name: d.name, seconds: Number.isFinite(d.seconds) ? Math.max(0, d.seconds) : 0, outcome });
    }
  }
  return out;
}

/** Stores a run's case times, then keeps only the newest `keep` runs with times for that run's project. */
export function recordCaseTimes(db: DatabaseSync, runId: number, cases: CaseTime[], keep = TEST_TIMES_KEEP_RUNS): void {
  if (!cases.length) return;
  const ins = db.prepare("INSERT INTO test_case_times (run_id, platform, name, fixture, seconds, outcome) VALUES (?, ?, ?, ?, ?, ?)");
  db.exec("SAVEPOINT case_times"); // a savepoint, so this also works inside a caller's transaction
  try {
    for (const c of cases) ins.run(runId, c.platform, c.name, fixtureOf(c.name), c.seconds, c.outcome);
    db.exec("RELEASE case_times");
  } catch (err) {
    db.exec("ROLLBACK TO case_times");
    db.exec("RELEASE case_times");
    throw err;
  }
  const row = db.prepare("SELECT project_id FROM test_runs WHERE id = ?").get(runId) as { project_id: string } | undefined;
  if (row) pruneCaseTimes(db, row.project_id, keep);
}

/** Drops case times for all but the newest `keep` runs (that have times) of a project. The test_runs rows stay. */
export function pruneCaseTimes(db: DatabaseSync, projectId: string, keep = TEST_TIMES_KEEP_RUNS): void {
  db.prepare(
    `DELETE FROM test_case_times WHERE run_id IN (
       SELECT r.id FROM test_runs r
       WHERE r.project_id = ? AND EXISTS (SELECT 1 FROM test_case_times c WHERE c.run_id = r.id)
       ORDER BY r.id DESC LIMIT -1 OFFSET ?)`,
  ).run(projectId, keep);
}

interface CaseRow {
  run_id: number;
  platform: string;
  name: string;
  fixture: string;
  seconds: number;
}

export function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

const platformOf = (p: string): TestPlatform => (p === "PlayMode" ? "PlayMode" : "EditMode");
const keyOf = (r: { platform: string; name: string }): string => `${r.platform}\u0000${r.name}`;
const round = (n: number): number => Math.round(n * 1000) / 1000;

function groups(rows: CaseRow[], by: (r: CaseRow) => string): TestTimeGroup[] {
  const m = new Map<string, TestTimeGroup>();
  for (const r of rows) {
    const k = by(r);
    const g = m.get(k) ?? { name: k, seconds: 0, tests: 0 };
    g.seconds += r.seconds;
    g.tests++;
    m.set(k, g);
  }
  return [...m.values()].map((g) => ({ ...g, seconds: round(g.seconds) })).sort((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name));
}

/** Fixture groups with their platform (the one with more time, if a class runs in both) and average per test. */
export function fixtureGroups(rows: CaseRow[]): TestFixtureTime[] {
  const byPlatform = new Map<string, Map<TestPlatform, number>>();
  for (const r of rows) {
    const m = byPlatform.get(r.fixture) ?? new Map<TestPlatform, number>();
    const p = platformOf(r.platform);
    m.set(p, (m.get(p) ?? 0) + r.seconds);
    byPlatform.set(r.fixture, m);
  }
  return groups(rows, (r) => r.fixture).map((g) => {
    const m = [...(byPlatform.get(g.name) ?? new Map<TestPlatform, number>())].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return { ...g, platform: m[0]?.[0] ?? "EditMode", avgSec: g.tests ? round(g.seconds / g.tests) : 0 };
  });
}

/** A test's latest time against the median of its earlier times: up/down past 1.2× and 0.2 s, else flat. */
function trendOf(latest: number, earlier: number[]): TestTrend | null {
  if (!earlier.length) return null;
  const before = median(earlier);
  if (latest > before * 1.2 && latest - before >= 0.2) return "up";
  if (latest < before / 1.2 && before - latest >= 0.2) return "down";
  return "flat";
}

/** Tests whose median over the last 3 runs is over 1.5× their earlier median, and at least 0.5 s more. Needs 4+ runs. */
export function slowerTests(runIds: number[], rows: CaseRow[]): SlowerTest[] {
  if (runIds.length <= TEST_SLOWER_RECENT_RUNS) return [];
  const recent = new Set(runIds.slice(-TEST_SLOWER_RECENT_RUNS));
  const byTest = new Map<string, { row: CaseRow; before: number[]; after: number[] }>();
  for (const r of rows) {
    const k = keyOf(r);
    const t = byTest.get(k) ?? { row: r, before: [], after: [] };
    (recent.has(r.run_id) ? t.after : t.before).push(r.seconds);
    if (r.run_id >= t.row.run_id) t.row = r;
    byTest.set(k, t);
  }
  const out: SlowerTest[] = [];
  for (const t of byTest.values()) {
    if (!t.before.length || !t.after.length) continue;
    const beforeSec = median(t.before);
    const afterSec = median(t.after);
    if (afterSec > beforeSec * TEST_SLOWER_FACTOR && afterSec - beforeSec >= TEST_SLOWER_MIN_GROWTH_SEC) {
      out.push({ name: t.row.name, fixture: t.row.fixture, platform: platformOf(t.row.platform), beforeSec: round(beforeSec), afterSec: round(afterSec) });
    }
  }
  return out.sort((a, b) => b.afterSec - b.beforeSec - (a.afterSec - a.beforeSec) || a.name.localeCompare(b.name));
}

/** Everything the Test times section shows, from full (not reused) runs that recorded per-test times. */
export function testTimes(db: DatabaseSync, projectId: string, top = 20): TestTimesWithFixtures {
  const runs = (
    db
      .prepare(
        `SELECT r.id AS runId, r.finished_at AS finishedAt, r.duration_ms AS durationMs, SUM(c.seconds) AS seconds, COUNT(*) AS tests
         FROM test_runs r JOIN test_case_times c ON c.run_id = r.id
         WHERE r.project_id = ? AND r.level = 'full' AND r.reused = 0
         GROUP BY r.id ORDER BY r.id ASC`,
      )
      .all(projectId) as unknown as TestTimesRun[]
  ).map((r) => ({ runId: r.runId, finishedAt: r.finishedAt, durationMs: r.durationMs, seconds: round(r.seconds), tests: r.tests }));
  if (!runs.length) return { runs: [], slowest: [], fixtures: [], areas: [], slower: [] };
  const rows = db
    .prepare(
      `SELECT c.run_id, c.platform, c.name, c.fixture, c.seconds FROM test_case_times c JOIN test_runs r ON r.id = c.run_id
       WHERE r.project_id = ? AND r.level = 'full' AND r.reused = 0 ORDER BY c.run_id ASC`,
    )
    .all(projectId) as unknown as CaseRow[];
  const latestId = runs[runs.length - 1]!.runId;
  const latest = rows.filter((r) => r.run_id === latestId);
  const earlier = new Map<string, number[]>();
  for (const r of rows) {
    if (r.run_id === latestId) continue;
    const k = keyOf(r);
    const times = earlier.get(k);
    if (times) times.push(r.seconds);
    else earlier.set(k, [r.seconds]);
  }
  const slowest: SlowTestTime[] = [...latest]
    .sort((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name))
    .slice(0, top)
    .map((r) => ({ name: r.name, fixture: r.fixture, platform: platformOf(r.platform), seconds: round(r.seconds), trend: trendOf(r.seconds, earlier.get(keyOf(r)) ?? []) }));
  return {
    runs,
    slowest,
    fixtures: fixtureGroups(latest).slice(0, top),
    areas: groups(latest, (r) => areaOf(r.name)),
    slower: slowerTests(
      runs.map((r) => r.runId),
      rows,
    ).slice(0, top),
  };
}
