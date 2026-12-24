import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, schemaVersion } from "./db";
import { migrations } from "./migrations";
import { DuplicateProjectError, MEMORY, NotFoundError, openStore, type Store } from "./index";

let t = Date.parse("2026-01-01T00:00:00Z");
const clock = () => new Date((t += 1000));

let store: Store;
beforeEach(() => {
  store = openStore(MEMORY, { now: clock });
});
afterEach(() => store.close());

const tables = (db: DatabaseSync) =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map(
    (r) => r.name,
  );

describe("migrations", () => {
  it("migrates an empty database to the latest version", () => {
    const db = new DatabaseSync(":memory:");
    expect(schemaVersion(db)).toBe(0);
    expect(migrate(db)).toBe(migrations.length);
    expect(schemaVersion(db)).toBe(migrations.length);
    expect(tables(db)).toEqual(
      expect.arrayContaining(["projects", "waves", "ideas", "questions", "workers", "builds", "settings", "schema_version"]),
    );
    db.close();
  });

  it("is idempotent and keeps data across reopen of a file DB", () => {
    const dir = mkdtempSync(join(tmpdir(), "gl-store-"));
    try {
      const file = join(dir, "nested", "greenlight.db");
      const a = openStore(file);
      a.settings.set("theme", "dark");
      a.close();
      const b = openStore(file);
      expect(schemaVersion(b.db)).toBe(migrations.length);
      expect(b.settings.get("theme")).toBe("dark");
      b.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a database from a newer app", () => {
    const db = new DatabaseSync(":memory:");
    migrate(db);
    db.exec(`UPDATE schema_version SET version = ${migrations.length + 1}`);
    expect(() => migrate(db)).toThrow(/newer than this app/);
    db.close();
  });
});

describe("projects", () => {
  it("creates, lists, updates, touches and removes", () => {
    const a = store.projects.create({ name: "Alpha", path: "C:/games/alpha", engine: "unity", engineVersion: "6000.0.1f1" });
    const b = store.projects.create({ name: "Beta", path: "C:/games/beta/", engine: "unknown" });
    expect(a.id).toMatch(/[0-9a-f-]{36}/);
    expect(a.engineVersion).toBe("6000.0.1f1");
    expect(b.path.endsWith("beta")).toBe(true);
    expect(b.lastOpenedAt).toBeNull();
    // Newest added first while nothing has been opened.
    expect(store.projects.list().map((p) => p.name)).toEqual(["Beta", "Alpha"]);

    const touched = store.projects.touch(a.id);
    expect(touched.lastOpenedAt).not.toBeNull();
    expect(store.projects.list().map((p) => p.name)).toEqual(["Alpha", "Beta"]);

    expect(store.projects.update(b.id, { name: "Beta 2" }).name).toBe("Beta 2");
    expect(() => store.projects.update("nope", { name: "x" })).toThrow(NotFoundError);

    expect(store.projects.remove(a.id)).toBe(true);
    expect(store.projects.remove(a.id)).toBe(false);
    expect(store.projects.list().map((p) => p.id)).toEqual([b.id]);
  });

  it("rejects a duplicate path (trailing slash and case ignored)", () => {
    store.projects.create({ name: "Alpha", path: "C:/games/alpha", engine: "unknown" });
    expect(() => store.projects.create({ name: "Again", path: "C:/GAMES/alpha/", engine: "unknown" })).toThrow(
      DuplicateProjectError,
    );
    expect(store.projects.getByPath("c:/games/ALPHA")?.name).toBe("Alpha");
    expect(store.projects.list()).toHaveLength(1);
  });

  it("removing a project cascades to its records", () => {
    const p = store.projects.create({ name: "A", path: "C:/a", engine: "unknown" });
    store.waves.create({ project: p.id });
    store.ideas.create({ project: p.id, text: "x" });
    store.workers.create({ project: p.id, slug: "s" });
    store.projects.remove(p.id);
    expect(store.waves.list(p.id)).toEqual([]);
    expect(store.ideas.list(p.id)).toEqual([]);
    expect(store.workers.list(p.id)).toEqual([]);
  });
});

describe("per-project repositories", () => {
  let pid: string;
  beforeEach(() => {
    pid = store.projects.create({ name: "P", path: "C:/p", engine: "unknown" }).id;
  });

  it("waves: auto-numbered from 0, update status/commit", () => {
    const w0 = store.waves.create({ project: pid, designText: "doc" });
    const w1 = store.waves.create({ project: pid, status: "planned" });
    expect([w0.n, w1.n]).toEqual([0, 1]);
    expect(w0).toMatchObject({ status: "draft", designText: "doc", shippedAt: null, commit: null });
    const shipped = store.waves.update(pid, 0, { status: "shipped", shippedAt: "2026-02-01T00:00:00.000Z", commit: "abc123" });
    expect(shipped).toMatchObject({ status: "shipped", commit: "abc123" });
    expect(store.waves.list(pid).map((w) => w.status)).toEqual(["shipped", "planned"]);
    expect(() => store.waves.update(pid, 9, { status: "running" })).toThrow(NotFoundError);
    expect(() => store.waves.create({ project: "missing" })).toThrow(/FOREIGN KEY/);
  });

  it("ideas: create, list by wave, update", () => {
    const i1 = store.ideas.create({ project: pid, text: "double jump" });
    store.ideas.create({ project: pid, wave: 1, text: "boss fight" });
    expect(i1).toMatchObject({ status: "open", wave: null });
    expect(store.ideas.list(pid)).toHaveLength(2);
    expect(store.ideas.list(pid, 1).map((i) => i.text)).toEqual(["boss fight"]);
    expect(store.ideas.update(i1.id, { status: "accepted", wave: 1 })).toMatchObject({ status: "accepted", wave: 1 });
    expect(store.ideas.list(pid, 1)).toHaveLength(2);
  });

  it("questions: create, list, answer", () => {
    const q = store.questions.create({ project: pid, wave: 0, text: "2D or 3D?" });
    expect(q).toMatchObject({ answer: null, answeredAt: null });
    const a = store.questions.answer(q.id, "2D");
    expect(a.answer).toBe("2D");
    expect(a.answeredAt).not.toBeNull();
    expect(store.questions.list(pid, 0)).toEqual([a]);
    expect(store.questions.update(q.id, { text: "2D or 3D? (art)" }).text).toBe("2D or 3D? (art)");
  });

  it("workers: create, list, update, unique slug per project", () => {
    const w = store.workers.create({ project: pid, wave: 1, slug: "player-move", branch: "task/player-move" });
    expect(w).toMatchObject({ state: "queued", bump: null, worktree: null });
    const done = store.workers.update(w.id, {
      state: "done",
      finishedAt: "2026-02-01T00:00:00.000Z",
      bump: "minor",
      why: "new movement system",
    });
    expect(done).toMatchObject({ state: "done", bump: "minor", why: "new movement system" });
    expect(store.workers.getBySlug(pid, "player-move")?.id).toBe(w.id);
    expect(store.workers.list(pid, 1)).toHaveLength(1);
    expect(() => store.workers.create({ project: pid, slug: "player-move" })).toThrow(/UNIQUE/);
    expect(() => store.workers.update(999, { state: "failed" })).toThrow(NotFoundError);
  });

  it("builds: create, list newest first, update", () => {
    const b1 = store.builds.create({ project: pid, version: "0.1.0", target: "win64" });
    const b2 = store.builds.create({ project: pid, version: "0.1.1" });
    expect(b1).toMatchObject({ status: "running", finishedAt: null });
    expect(store.builds.list(pid).map((b) => b.id)).toEqual([b2.id, b1.id]);
    const ok = store.builds.update(b1.id, { status: "succeeded", outputPath: "C:/out", log: "ok" });
    expect(ok).toMatchObject({ status: "succeeded", outputPath: "C:/out", log: "ok" });
  });
});

describe("settings", () => {
  it("stores JSON values, overwrites and deletes", () => {
    expect(store.settings.get("missing")).toBeNull();
    store.settings.set("workers.max", 4);
    store.settings.set("ui", { theme: "dark", panes: [1, 2] });
    expect(store.settings.get("workers.max")).toBe(4);
    expect(store.settings.get("ui")).toEqual({ theme: "dark", panes: [1, 2] });
    store.settings.set("workers.max", 2);
    expect(store.settings.get("workers.max")).toBe(2);
    store.settings.set("ui", null);
    expect(store.settings.all()).toEqual({ "workers.max": 2 });
  });
});
