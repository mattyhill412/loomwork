import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BuildInfo } from "@shared/release";
import type { CheckSummary } from "@shared/wave";
import { failedRun, fakePack, makeRepos, passedRun, type FakePack, type TestRepos } from "../commander/testkit";
import type { PlayerBuildOptions, PlayerBuildResult } from "../contracts";
import { MEMORY, openStore, type Project, type Store } from "../store";
import { migrate, schemaVersion } from "../store/db";
import { migrations } from "../store/migrations";
import { buildsRepo } from "./repo";
import { createBuildService, NO_BUILD_MESSAGE, type BuildService } from "./service";
import { startOptions, registerBuildsIpc } from "./ipc";
import type { ScreenshotCapturer } from "./screenshots";

type BuildPack = FakePack & {
  buildPlayer: (projectPath: string, outDir: string, opts?: PlayerBuildOptions) => Promise<PlayerBuildResult>;
  calls: string[];
  /** Set to make the next step hang until cancelled. */
  hang?: "edit" | "build";
  buildResult?: PlayerBuildResult;
};

let repos: TestRepos;
let store: Store;
let project: Project;
let pack: BuildPack;
let service: BuildService;
let updates: BuildInfo[];
let launched: string[];
let shown: string[];

const waitAbort = (signal?: AbortSignal): Promise<void> =>
  new Promise((r) => (signal?.aborted ? r() : signal?.addEventListener("abort", () => r(), { once: true })));

function makePack(): BuildPack {
  const base = fakePack(repos) as BuildPack;
  base.calls = [];
  base.tests = (mode) => passedRun(mode, mode === "edit" ? 12 : 4);
  const runTests = base.runTests.bind(base);
  base.runTests = async (path, mode, o): Promise<CheckSummary> => {
    base.calls.push(`test:${mode}`);
    if (base.hang === mode) {
      await waitAbort(o?.signal);
      return { ok: false, headline: "Cancelled", errors: [{ message: "The Unity run was cancelled." }] };
    }
    return runTests(path, mode, o);
  };
  base.buildPlayer = async (path, outDir, o) => {
    base.calls.push(`build:${path}`);
    if (base.hang === "build") {
      await waitAbort(o?.signal);
      return { ok: false, error: "Cancelled" };
    }
    if (base.buildResult) return base.buildResult;
    mkdirSync(join(outDir, "Game_Data"), { recursive: true });
    writeFileSync(join(outDir, "Game.exe"), "12345");
    writeFileSync(join(outDir, "Game_Data", "a.bin"), "1234567890");
    const logPath = join(path, "Logs", "greenlight-build.log");
    mkdirSync(join(path, "Logs"), { recursive: true });
    writeFileSync(logPath, "unity says ok\n");
    return { ok: true, exePath: join(outDir, "Game.exe"), logPath };
  };
  return base;
}

const fakeCapturer: ScreenshotCapturer = async (exe, outDir, { log }) => {
  pack.calls.push(`shots:${exe}`);
  mkdirSync(outDir, { recursive: true });
  const files = [1, 2].map((i) => join(outDir, `shot-${i}.png`));
  for (const f of files) writeFileSync(f, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  log("captured");
  return files;
};

async function setup(capturer: ScreenshotCapturer | null = fakeCapturer): Promise<void> {
  repos = await makeRepos();
  store = openStore(MEMORY);
  project = store.projects.create({ name: "Game", path: repos.main.repoPath, engine: "unity" });
  pack = makePack();
  updates = [];
  launched = [];
  shown = [];
  service = createBuildService({
    store,
    enginePackFor: () => pack,
    integrationRoot: join(repos.root, "wt"),
    buildsDir: join(repos.root, "builds"),
    git: repos.gitFor,
    capturer,
    emit: (b) => updates.push(b),
    launch: (exe) => launched.push(exe),
    showItem: (p) => shown.push(p),
  });
}

afterEach(() => {
  store?.close();
  repos?.cleanup();
  store = undefined as unknown as Store;
  repos = undefined as unknown as TestRepos;
});

const integratePath = (): string => join(repos.root, "wt", project.id, "_integrate");

describe("build pipeline", () => {
  it("tests EditMode, then PlayMode, then builds and screenshots in the integration worktree", async () => {
    await setup();
    const head = await repos.main.revParse("HEAD");
    const queued = service.start(project.id);
    expect(queued.status).toBe("queued");
    await service.idle(project.id);

    expect(pack.calls).toEqual(["test:edit", "test:play", `build:${integratePath()}`, expect.stringMatching(/^shots:.*Game\.exe$/)]);
    expect(pack.testRuns.every((r) => r.path === integratePath() && r.head === head)).toBe(true);
    const [b] = service.list(project.id);
    expect(b).toMatchObject({
      status: "ok",
      commit: head,
      exePath: join(repos.root, "builds", project.id, String(b.id), "player", "Game.exe"),
      sizeBytes: 15,
      tests: { edit: { passed: 12, failed: 0, skipped: 0 }, play: { passed: 4, failed: 0, skipped: 0 } },
    });
    expect(b.screenshots).toHaveLength(2);
    expect(b.finishedAt).not.toBeNull();
    expect(b.stage).toBeUndefined();
    expect(readFileSync(b.logPath!, "utf8")).toMatch(/Build OK/);
    expect(existsSync(join(repos.root, "builds", project.id, String(b.id), "unity-build.log"))).toBe(true);

    // Live stages, in order, then the final ok.
    const seen = updates.map((u) => u.stage ?? u.status).filter((s, i, a) => s !== a[i - 1]);
    expect(seen).toEqual(["queued", "preparing", "testing-edit", "testing-play", "building", "screenshots", "ok"]);
    // The main checkout was never built in.
    expect(pack.calls.some((c) => c.includes(repos.main.repoPath + ":"))).toBe(false);
  });

  it("a failing test run fails the build with a plain reason and doesn't build", async () => {
    await setup();
    pack.tests = (mode) => (mode === "edit" ? failedRun("edit", ["Foo.Bar", "Foo.Baz"], 8) : passedRun("play"));
    service.start(project.id);
    await service.idle(project.id);
    const [b] = service.list(project.id);
    expect(b.status).toBe("failed");
    expect(b.error).toBe("The EditMode tests didn't pass, so the game wasn't built: 2 EditMode tests failed (Foo.Bar, Foo.Baz).");
    expect(b.tests?.edit).toEqual({ passed: 8, failed: 2, skipped: 0 });
    expect(pack.calls).toEqual(["test:edit"]);
  });

  it("no tests of a kind isn't a failure", async () => {
    await setup();
    pack.tests = (mode) =>
      mode === "play" ? { ok: false, headline: "No PlayMode tests ran", errors: [], tests: { passed: 0, failed: 0, skipped: 0 } } : passedRun("edit");
    service.start(project.id);
    await service.idle(project.id);
    expect(service.list(project.id)[0].status).toBe("ok");
  });

  it("runTests: false skips the tests; a version tags the build", async () => {
    await setup();
    service.start(project.id, { runTests: false, version: "v0.5.0" });
    await service.idle(project.id);
    const [b] = service.list(project.id);
    expect(b).toMatchObject({ status: "ok", version: "v0.5.0" });
    expect(b.tests).toBeUndefined();
    expect(pack.calls[0]).toMatch(/^build:/);
  });

  it("a failed player build is failed with the pack's error", async () => {
    await setup();
    pack.buildResult = { ok: false, error: "The game has 1 compile error: A.cs: nope" };
    service.start(project.id, { runTests: false });
    await service.idle(project.id);
    expect(service.list(project.id)[0]).toMatchObject({ status: "failed", error: "The game has 1 compile error: A.cs: nope" });
  });

  it("screenshot failures keep the build ok", async () => {
    await setup(async () => {
      throw new Error("The game never opened a window.");
    });
    service.start(project.id, { runTests: false });
    await service.idle(project.id);
    const [b] = service.list(project.id);
    expect(b).toMatchObject({ status: "ok", screenshots: [] });
    expect(readFileSync(b.logPath!, "utf8")).toMatch(/No screenshots: The game never opened a window/);
  });

  it("an engine without buildPlayer fails plainly", async () => {
    await setup();
    (pack as Partial<BuildPack>).buildPlayer = undefined;
    service.start(project.id, { runTests: false });
    await service.idle(project.id);
    expect(service.list(project.id)[0].error).toMatch(/can't build games for this project's engine/);
  });

  it("leaves the integration worktree clean on detached dev", async () => {
    await setup();
    const original = pack.buildPlayer;
    pack.buildPlayer = async (path, out, o) => {
      writeFileSync(join(path, "README.md"), "changed by unity\n");
      return original(path, out, o);
    };
    service.start(project.id, { runTests: false });
    await service.idle(project.id);
    const wt = repos.gitFor(integratePath());
    expect(readFileSync(join(integratePath(), "README.md"), "utf8")).toBe("line one\nline two\n");
    expect((await wt.exec(["symbolic-ref", "-q", "HEAD"])).code).not.toBe(0);
  });
});

/** Waits for a condition instead of a fixed sleep: git worktree setup is much slower when the whole suite runs in parallel. */
async function until(cond: () => boolean, ms = 20_000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting for the build to reach the expected state");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("queueing and cancel", () => {
  it("runs one build at a time per project, in order", async () => {
    await setup(null);
    pack.hang = "edit";
    const a = service.start(project.id);
    const b = service.start(project.id, { runTests: false });
    await until(() => service.list(project.id).find((x) => x.id === a.id)?.stage === "testing-edit");
    expect(service.list(project.id).map((x) => [x.id, x.status])).toEqual([
      [b.id, "queued"],
      [a.id, "running"],
    ]);
    expect(service.list(project.id).find((x) => x.id === a.id)!.stage).toBe("testing-edit");
    await service.cancel(a.id);
    await service.idle(project.id);
    expect(service.list(project.id).map((x) => x.status)).toEqual(["ok", "cancelled"]);
  });

  it("cancelling a queued build skips it", async () => {
    await setup(null);
    pack.hang = "build";
    const a = service.start(project.id, { runTests: false });
    const b = service.start(project.id, { runTests: false });
    await service.cancel(b.id);
    await until(() => pack.calls.some((c) => c.startsWith("build:")));
    await service.cancel(a.id);
    await service.idle(project.id);
    expect(service.list(project.id).map((x) => x.status)).toEqual(["cancelled", "cancelled"]);
    expect(pack.calls.filter((c) => c.startsWith("build:"))).toHaveLength(1);
  });

  it("cancelling a running player build marks it cancelled", async () => {
    await setup(null);
    pack.hang = "build";
    const a = service.start(project.id, { runTests: false });
    await until(() => updates.at(-1)?.stage === "building");
    await service.cancel(a.id);
    await service.idle(project.id);
    expect(service.list(project.id)[0]).toMatchObject({ status: "cancelled" });
    expect(updates.at(-1)?.status).toBe("cancelled");
  });

  it("marks builds left running by an earlier session as failed", async () => {
    await setup(null);
    const repo = buildsRepo(store.db);
    const stuck = repo.create(project.id, null);
    repo.update(stuck.id, { status: "running" });
    createBuildService({ store, enginePackFor: () => pack, integrationRoot: repos.root, buildsDir: repos.root });
    expect(repo.get(stuck.id)).toMatchObject({ status: "failed", error: "Loomwork closed before this build finished." });
  });
});

describe("play latest, screenshots, show in folder", () => {
  it("rejects when there's no ok build", async () => {
    await setup();
    await expect(service.playLatest(project.id)).rejects.toThrow(NO_BUILD_MESSAGE);
    pack.buildResult = { ok: false, error: "nope" };
    service.start(project.id, { runTests: false });
    await service.idle(project.id);
    await expect(service.playLatest(project.id)).rejects.toThrow(NO_BUILD_MESSAGE);
    expect(launched).toEqual([]);
  });

  it("launches the newest ok build, even after a later failure", async () => {
    await setup();
    service.start(project.id, { runTests: false });
    await service.idle(project.id);
    const ok = service.list(project.id)[0];
    pack.buildResult = { ok: false, error: "nope" };
    service.start(project.id, { runTests: false });
    await service.idle(project.id);
    await service.playLatest(project.id);
    expect(launched).toEqual([ok.exePath]);
    await service.play(ok.id);
    expect(launched).toEqual([ok.exePath, ok.exePath]);
    await expect(service.play(service.list(project.id)[0].id)).rejects.toThrow(/Only finished, successful builds/);
  });

  it("serves recorded screenshots as data URLs and shows the exe in its folder", async () => {
    await setup();
    service.start(project.id, { runTests: false });
    await service.idle(project.id);
    const [b] = service.list(project.id);
    expect(await service.screenshot(b.id, 0)).toBe("data:image/png;base64,iVBORw==");
    await expect(service.screenshot(b.id, 5)).rejects.toThrow(/doesn't exist/);
    await service.showInFolder(b.id);
    expect(shown).toEqual([b.exePath]);
  });
});

describe("ipc", () => {
  it("validates options and registers every channel", async () => {
    expect(startOptions(undefined)).toEqual({});
    expect(startOptions({ runTests: false })).toEqual({ runTests: false });
    expect(() => startOptions({ runTests: "yes" })).toThrow(/boolean/);
    expect(() => startOptions({ other: 1 })).toThrow(/Unknown/);
    const channels: string[] = [];
    registerBuildsIpc({ handle: (c) => void channels.push(c) }, {} as BuildService);
    expect(channels).toEqual([
      "builds:list", "builds:start", "builds:cancel", "builds:playLatest", "builds:screenshot", "builds:showInFolder", "builds:play",
    ]);
  });
});

describe("migration v5", () => {
  it("adds the build columns to a v4 database and keeps its rows", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    schemaVersion(db);
    for (const m of migrations.slice(0, 4)) db.exec(m);
    db.exec("INSERT INTO schema_version (version) VALUES (4)");
    db.exec("INSERT INTO projects (id, name, path, engine, added_at) VALUES ('p1', 'Game', 'C:\\g', 'unity', '2026-01-01')");
    db.exec("INSERT INTO builds (project, status, started_at) VALUES ('p1', 'succeeded', '2026-01-02')");
    expect(migrate(db)).toBe(migrations.length);
    const cols = (db.prepare("PRAGMA table_info(builds)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(["commit", "exe_path", "size_bytes", "tests_json", "screenshots_json", "error", "log_path", "log"]));
    const repo = buildsRepo(db);
    expect(repo.list("p1")).toEqual([
      { id: 1, projectId: "p1", version: null, commit: "", status: "ok", startedAt: "2026-01-02", finishedAt: null, screenshots: [] },
    ]);
    const b = repo.update(1, { tests: { edit: { passed: 1, failed: 0, skipped: 0 } }, screenshots: ["a.png"], sizeBytes: 9 });
    expect(b).toMatchObject({ tests: { edit: { passed: 1, failed: 0, skipped: 0 } }, screenshots: ["a.png"], sizeBytes: 9 });
    db.close();
  });
});
