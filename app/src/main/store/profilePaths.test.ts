import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PROFILE_PATHS_REWRITTEN_KEY } from "@shared/wave14";
import { openDatabase } from "./db";
import { movePath, moveJsonText, rewriteStoredPathsOnce } from "./profilePaths";
import { DB_FILE, openStore } from "./index";

const OLD = "C:\\Users\\me\\AppData\\Roaming\\Greenlight Studio";
const NEW = "C:\\Users\\me\\AppData\\Roaming\\Loomwork";

describe("movePath", () => {
  it("moves paths inside the old profile, any case or slash", () => {
    expect(movePath(`${OLD}\\builds\\p\\1\\build.log`, OLD, NEW)).toBe(`${NEW}\\builds\\p\\1\\build.log`);
    expect(movePath(OLD, OLD, NEW)).toBe(NEW);
    expect(movePath("c:/users/me/appdata/roaming/greenlight studio/assets/x", OLD, NEW)).toBe(`${NEW}/assets/x`);
    expect(movePath(`${OLD}\\x`, `${OLD}\\`, NEW)).toBe(`${NEW}\\x`);
  });
  it("leaves everything else alone", () => {
    expect(movePath(`${OLD}2\\x`, OLD, NEW)).toBe(`${OLD}2\\x`);
    expect(movePath("D:\\games\\proj", OLD, NEW)).toBe("D:\\games\\proj");
    expect(movePath("short", OLD, NEW)).toBe("short");
  });
  it("moves strings nested in JSON, and reports no change as null", () => {
    expect(JSON.parse(moveJsonText(JSON.stringify({ a: [`${OLD}\\x`], n: 1 }), OLD, NEW)!)).toEqual({ a: [`${NEW}\\x`], n: 1 });
    expect(moveJsonText(JSON.stringify({ a: "D:\\x" }), OLD, NEW)).toBeNull();
    expect(moveJsonText("not json", OLD, NEW)).toBeNull();
  });
});

describe("rewriteStoredPathsOnce", () => {
  let root: string;
  let oldDir: string;
  let newDir: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "gl-profpaths-")); // fake %APPDATA%
    oldDir = join(root, "Greenlight Studio");
    newDir = join(root, "Loomwork");
    mkdirSync(newDir);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /** A DB as 0.9.5 left it in the old profile (already renamed to the new folder), with one row of each kind. */
  function seed(): { buildId: number; workerId: number } {
    const store = openStore(join(newDir, DB_FILE));
    const project = store.projects.create({ name: "Game", path: "D:\\games\\game", engine: "unity" });
    const b = store.db
      .prepare("INSERT INTO builds (project, status, output_path, exe_path, log_path, screenshots_json, started_at) VALUES (?, 'ok', ?, ?, ?, ?, 'now')")
      .run(project.id, join(oldDir, "builds", project.id, "1"), join(oldDir, "builds", project.id, "1", "Game.exe"), join(oldDir, "builds", project.id, "1", "build.log"), JSON.stringify([join(oldDir, "builds", project.id, "1", "shot-1.png")]));
    const w = store.db
      .prepare("INSERT INTO workers (slug, project, state, worktree) VALUES ('a', ?, 'done', ?)")
      .run(project.id, join(oldDir, "worktrees", project.id, "a"));
    store.db.prepare("INSERT INTO workers (slug, project, state, worktree) VALUES ('b', ?, 'done', ?)").run(project.id, "C:\\Users\\me\\gl-worktrees\\b");
    store.settings.set("commander.run.x", { logPath: join(oldDir, "agent-logs", "commander", "r.jsonl"), n: 2 });
    store.settings.set("worktreeRoot", "E:\\wt");
    store.close();
    mkdirSync(join(newDir, "assets", project.id), { recursive: true });
    writeFileSync(join(newDir, "assets", project.id, "last-export.json"), JSON.stringify({ ok: true, logPath: join(oldDir, "assets", project.id, "unity-export.log") }));
    return { buildId: Number(b.lastInsertRowid), workerId: Number(w.lastInsertRowid) };
  }

  it("rewrites every kind of stored path once, and leaves paths outside the profile alone", () => {
    const { buildId, workerId } = seed();
    const counts = rewriteStoredPathsOnce({ profileDir: newDir, dbPath: join(newDir, DB_FILE), from: oldDir, now: new Date("2026-12-10T00:00:00Z") });
    expect(counts).toEqual({ builds: 1, workers: 1, settings: 1, files: 1 });

    const store = openStore(join(newDir, DB_FILE));
    try {
      const b = store.db.prepare("SELECT * FROM builds WHERE id = ?").get(buildId) as Record<string, string>;
      const pid = store.projects.list()[0]!.id;
      expect(b["output_path"]).toBe(join(newDir, "builds", pid, "1"));
      expect(b["exe_path"]).toBe(join(newDir, "builds", pid, "1", "Game.exe"));
      expect(b["log_path"]).toBe(join(newDir, "builds", pid, "1", "build.log"));
      expect(JSON.parse(b["screenshots_json"]!)).toEqual([join(newDir, "builds", pid, "1", "shot-1.png")]);
      const w = store.db.prepare("SELECT worktree FROM workers WHERE id = ?").get(workerId) as { worktree: string };
      expect(w.worktree).toBe(join(newDir, "worktrees", pid, "a"));
      expect((store.db.prepare("SELECT worktree FROM workers WHERE slug = 'b'").get() as { worktree: string }).worktree).toBe("C:\\Users\\me\\gl-worktrees\\b");
      expect(store.settings.get("commander.run.x")).toEqual({ logPath: join(newDir, "agent-logs", "commander", "r.jsonl"), n: 2 });
      expect(store.settings.get("worktreeRoot")).toBe("E:\\wt");
      expect(store.settings.get(PROFILE_PATHS_REWRITTEN_KEY)).toMatchObject({ from: oldDir });
      const exp = JSON.parse(readFileSync(join(newDir, "assets", pid, "last-export.json"), "utf8")) as { logPath: string };
      expect(exp.logPath).toBe(join(newDir, "assets", pid, "unity-export.log"));
    } finally {
      store.close();
    }

    // Second launch: already done.
    expect(rewriteStoredPathsOnce({ profileDir: newDir, dbPath: join(newDir, DB_FILE), from: oldDir, now: new Date() })).toBeNull();
  });

  it("does nothing without a database", () => {
    expect(rewriteStoredPathsOnce({ profileDir: newDir, dbPath: join(newDir, DB_FILE), from: oldDir, now: new Date() })).toBeNull();
  });

  it("brings an older schema up to date before rewriting (same as the store would)", () => {
    openDatabase(join(newDir, DB_FILE)).close();
    expect(rewriteStoredPathsOnce({ profileDir: newDir, dbPath: join(newDir, DB_FILE), from: oldDir, now: new Date() })).toEqual({ builds: 0, workers: 0, settings: 0, files: 0 });
  });
});
