// profile-move: after the profile folder moved from %APPDATA%\Greenlight Studio to %APPDATA%\Loomwork, absolute paths the
// app stored that point into the old folder are rewritten to the new one, once. Kinds found:
// - builds rows: output_path, exe_path, log_path and screenshots_json (`<userData>/builds/<project>/<id>/...`);
// - workers rows: worktree (very old installs kept worktrees under `<userData>/worktrees`);
// - settings values (any JSON value holding such a path, for example run records and notes);
// - files: `<userData>/assets/<project>/last-export.json` (its logPath points into `<userData>/assets`).
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { PROFILE_PATHS_REWRITTEN_KEY } from "@shared/wave14";
import { openDatabase, transaction } from "./db";

const norm = (p: string): string => p.replace(/\//g, "\\").toLowerCase();
const trimSep = (p: string): string => p.replace(/[\\/]+$/, "");

/** `p` moved from under `from` to under `to`, or `p` unchanged when it isn't inside `from`. Case- and slash-insensitive. */
export function movePath(p: string, from: string, to: string): string {
  const f = trimSep(from);
  if (!f || p.length < f.length || norm(p.slice(0, f.length)) !== norm(f)) return p;
  const rest = p.slice(f.length);
  if (rest !== "" && rest[0] !== "\\" && rest[0] !== "/") return p; // "...\Greenlight Studio2" is another folder
  return trimSep(to) + rest;
}

/** Every string inside a JSON value moved with `movePath`. */
export function moveJsonPaths(value: unknown, from: string, to: string): unknown {
  if (typeof value === "string") return movePath(value, from, to);
  if (Array.isArray(value)) return value.map((v) => moveJsonPaths(v, from, to));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, moveJsonPaths(v, from, to)]));
  return value;
}

/** JSON text with its paths moved, or null when nothing changed (or it isn't JSON). */
export function moveJsonText(text: string, from: string, to: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const out = JSON.stringify(moveJsonPaths(parsed, from, to));
  return out === JSON.stringify(parsed) ? null : out;
}

export interface PathRewriteCounts {
  builds: number;
  workers: number;
  settings: number;
  files: number;
}

const hasTable = (db: DatabaseSync, name: string): boolean =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);

/** Rewrites the stored paths in the DB (builds, workers, settings). Returns how many rows changed. Run it in a transaction. */
export function rewriteDbPaths(db: DatabaseSync, from: string, to: string): Omit<PathRewriteCounts, "files"> {
  const counts = { builds: 0, workers: 0, settings: 0 };
  if (hasTable(db, "builds")) {
    type B = { id: number; output_path: string | null; exe_path: string | null; log_path: string | null; screenshots_json: string | null };
    const rows = db.prepare("SELECT id, output_path, exe_path, log_path, screenshots_json FROM builds").all() as unknown as B[];
    const update = db.prepare("UPDATE builds SET output_path = ?, exe_path = ?, log_path = ?, screenshots_json = ? WHERE id = ?");
    for (const r of rows) {
      const mv = (p: string | null): string | null => (p === null ? null : movePath(p, from, to));
      const shots = r.screenshots_json === null ? null : (moveJsonText(r.screenshots_json, from, to) ?? r.screenshots_json);
      const next = [mv(r.output_path), mv(r.exe_path), mv(r.log_path), shots] as const;
      if (next[0] === r.output_path && next[1] === r.exe_path && next[2] === r.log_path && next[3] === r.screenshots_json) continue;
      update.run(next[0], next[1], next[2], next[3], r.id);
      counts.builds++;
    }
  }
  if (hasTable(db, "workers")) {
    const rows = db.prepare("SELECT id, worktree FROM workers WHERE worktree IS NOT NULL").all() as { id: number; worktree: string }[];
    const update = db.prepare("UPDATE workers SET worktree = ? WHERE id = ?");
    for (const r of rows) {
      const next = movePath(r.worktree, from, to);
      if (next === r.worktree) continue;
      update.run(next, r.id);
      counts.workers++;
    }
  }
  if (hasTable(db, "settings")) {
    const rows = db.prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[];
    const update = db.prepare("UPDATE settings SET value = ? WHERE key = ?");
    for (const r of rows) {
      const next = moveJsonText(r.value, from, to);
      if (next === null) continue;
      update.run(next, r.key);
      counts.settings++;
    }
  }
  return counts;
}

/** Rewrites the paths in the profile's own JSON files (assets' last-export.json). Returns how many files changed. */
export function rewriteProfileFiles(profileDir: string, from: string, to: string): number {
  const assets = join(profileDir, "assets");
  let changed = 0;
  let projects: string[];
  try {
    projects = readdirSync(assets);
  } catch {
    return 0;
  }
  for (const id of projects) {
    const file = join(assets, id, "last-export.json");
    if (!existsSync(file)) continue;
    try {
      const next = moveJsonText(readFileSync(file, "utf8"), from, to);
      if (next === null) continue;
      writeFileSync(file, next, "utf8");
      changed++;
    } catch {
      /* one unreadable file doesn't stop the rest */
    }
  }
  return changed;
}

/**
 * Once per move: rewrites every stored path from `from` (the old profile) to `profileDir` (the new one), in the profile's
 * files and in its database at `dbPath`. Returns the counts, or null when it already ran (or there's no database yet).
 * Files go first, then the DB with its done-flag in the same transaction, so a crash part way just runs it again.
 */
export function rewriteStoredPathsOnce(opts: { profileDir: string; dbPath: string; from: string; now: Date }): PathRewriteCounts | null {
  if (!existsSync(opts.dbPath)) return null;
  const db = openDatabase(opts.dbPath);
  try {
    if (db.prepare("SELECT 1 FROM settings WHERE key = ?").get(PROFILE_PATHS_REWRITTEN_KEY)) return null;
    const files = rewriteProfileFiles(opts.profileDir, opts.from, opts.profileDir);
    const counts = transaction(db, () => {
      const c = rewriteDbPaths(db, opts.from, opts.profileDir);
      db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(
        PROFILE_PATHS_REWRITTEN_KEY,
        JSON.stringify({ from: opts.from, at: opts.now.toISOString() }),
      );
      return c;
    });
    return { ...counts, files };
  } finally {
    db.close();
  }
}
