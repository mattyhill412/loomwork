// The builds table (v1 + v5 columns) as BuildInfo. This table is the source of truth for builds:
// releases reads it (through `buildsRepo(db).latest(projectId)` / `list`) to block a push after a failed build.
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { BuildInfo, BuildStatus, TestCounts } from "@shared/release";

interface Row {
  id: number;
  project: string;
  version: string | null;
  status: string;
  started_at: string;
  finished_at: string | null;
  commit: string | null;
  exe_path: string | null;
  size_bytes: number | null;
  tests_json: string | null;
  screenshots_json: string | null;
  error: string | null;
  log_path: string | null;
}

const STATUSES: readonly BuildStatus[] = ["queued", "running", "ok", "failed", "cancelled"];

/** v1 rows used "succeeded"; anything unknown reads as failed so it never counts as a good build. */
function status(s: string): BuildStatus {
  if (s === "succeeded") return "ok";
  return (STATUSES as readonly string[]).includes(s) ? (s as BuildStatus) : "failed";
}

function parse<T>(json: string | null, fallback: T): T {
  if (!json) return fallback;
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

function toInfo(r: Row): BuildInfo {
  const info: BuildInfo = {
    id: r.id,
    projectId: r.project,
    version: r.version,
    commit: r.commit ?? "",
    status: status(r.status),
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    screenshots: parse<string[]>(r.screenshots_json, []),
  };
  if (r.exe_path) info.exePath = r.exe_path;
  if (r.size_bytes !== null) info.sizeBytes = r.size_bytes;
  const tests = parse<{ edit?: TestCounts; play?: TestCounts } | null>(r.tests_json, null);
  if (tests) info.tests = tests;
  if (r.error) info.error = r.error;
  if (r.log_path) info.logPath = r.log_path;
  return info;
}

export interface BuildPatch {
  status?: BuildStatus;
  commit?: string;
  finishedAt?: string | null;
  exePath?: string | null;
  sizeBytes?: number | null;
  tests?: BuildInfo["tests"] | null;
  screenshots?: string[];
  error?: string | null;
  logPath?: string | null;
}

const COLS: Record<keyof BuildPatch, string> = {
  status: "status",
  commit: '"commit"',
  finishedAt: "finished_at",
  exePath: "exe_path",
  sizeBytes: "size_bytes",
  tests: "tests_json",
  screenshots: "screenshots_json",
  error: "error",
  logPath: "log_path",
};

export function buildsRepo(db: DatabaseSync, now: () => Date = () => new Date()) {
  const get = (id: number): BuildInfo | null => {
    const r = db.prepare("SELECT * FROM builds WHERE id = ?").get(id) as Row | undefined;
    return r ? toInfo(r) : null;
  };
  return {
    get,
    /** Newest first. */
    list(projectId: string): BuildInfo[] {
      return (db.prepare("SELECT * FROM builds WHERE project = ? ORDER BY id DESC").all(projectId) as unknown as Row[]).map(toInfo);
    },
    /** The newest finished-or-running build of any status, or null. */
    latest(projectId: string): BuildInfo | null {
      const r = db.prepare("SELECT * FROM builds WHERE project = ? ORDER BY id DESC LIMIT 1").get(projectId) as Row | undefined;
      return r ? toInfo(r) : null;
    },
    /** The newest ok build, or null. */
    latestOk(projectId: string): BuildInfo | null {
      const r = db
        .prepare("SELECT * FROM builds WHERE project = ? AND status IN ('ok', 'succeeded') ORDER BY id DESC LIMIT 1")
        .get(projectId) as Row | undefined;
      return r ? toInfo(r) : null;
    },
    create(projectId: string, version: string | null, commit = ""): BuildInfo {
      const res = db
        .prepare('INSERT INTO builds (project, version, status, target, started_at, "commit") VALUES (?, ?, ?, ?, ?, ?)')
        .run(projectId, version, "queued", "windows64", now().toISOString(), commit);
      return get(Number(res.lastInsertRowid))!;
    },
    update(id: number, patch: BuildPatch): BuildInfo {
      const sets: string[] = [];
      const params: SQLInputValue[] = [];
      for (const [k, v] of Object.entries(patch) as [keyof BuildPatch, unknown][]) {
        if (v === undefined) continue;
        sets.push(`${COLS[k]} = ?`);
        params.push(k === "tests" || k === "screenshots" ? (v === null ? null : JSON.stringify(v)) : (v as SQLInputValue));
      }
      if (sets.length) db.prepare(`UPDATE builds SET ${sets.join(", ")} WHERE id = ?`).run(...params, id);
      const b = get(id);
      if (!b) throw new Error(`Build ${id} not found.`);
      return b;
    },
    /** Builds left queued or running by an earlier run of the app (it closed mid-build). */
    unfinished(): BuildInfo[] {
      return (db.prepare("SELECT * FROM builds WHERE status IN ('queued', 'running') ORDER BY id").all() as unknown as Row[]).map(toInfo);
    },
  };
}

export type BuildsRepo = ReturnType<typeof buildsRepo>;
