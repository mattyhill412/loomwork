import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NewProjectRun } from "@shared/wave12";
import { openStore, MEMORY, type Store } from "../store";
import { git, type GitClient } from "../git";
import { createUnityPack } from "../engines/unity";
import { UnityGate } from "../engines/unity/gate";
import { BEGIN_MARKER } from "../engines/unity/context";
import { SETTINGS_PREFIX } from "../projectSetup/service";
import { createNewProjectService, FIRST_COMMIT, LAST_LOCATION_KEY, RULES_COMMIT, type NewProjectDeps } from "./service";

const FAKE = join(__dirname, "fixtures", "fake-unity-create.mjs");
const GIT_ENV = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  GIT_CONFIG_NOSYSTEM: "1",
};
const EDITOR = { version: "6000.2.1f1", path: "C:/fake/6000.2.1f1/Editor/Unity.exe" };

let dir: string;
let store: Store;
let unityEnv: Record<string, string>;
let launches: string[][];

const gitAt = (p: string): GitClient => git(p, { env: GIT_ENV });

function service(over: Partial<NewProjectDeps> = {}) {
  return createNewProjectService({
    platform: "win32",
    store,
    packs: [createUnityPack({ editorRoots: [] })],
    listEditors: async () => [EDITOR],
    listTemplates: async () => [{ id: null, label: "Empty" }],
    unityCommand: () => ({ path: process.execPath, prefixArgs: [FAKE], env: { ...unityEnv } }),
    runProcess: (file, args, opts) => {
      launches.push(args);
      return import("../engines/unity/run").then((m) => m.spawnProcess(file, args, opts));
    },
    gate: new UnityGate({ freeMemory: () => 64 * 1024 ** 3 }),
    killImportWorkers: async () => {},
    documentsDir: join(dir, "Documents"),
    logsDir: join(dir, "logs"),
    git: gitAt,
    logPollMs: 20,
    quitGraceMs: 200,
    newId: () => "run1",
    ...over,
  });
}

const request = (over: Record<string, unknown> = {}) => ({
  name: "Tide Pool",
  location: join(dir, "games"),
  engine: "unity",
  editorVersion: EDITOR.version,
  template: null,
  ...over,
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gl-newproj-"));
  store = openStore(MEMORY);
  unityEnv = {};
  launches = [];
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("new project", () => {
  it("runs every step in order and ends registered on dev with main behind it", async () => {
    const svc = service();
    const seen: string[] = [];
    svc.onUpdate((r) => {
      const running = r.steps.find((s) => s.state === "running");
      if (running && seen[seen.length - 1] !== running.id) seen.push(running.id);
    });
    const started = await svc.create(request({ designDoc: "Crabs build sandcastles." }));
    expect(started.path).toBe(join(dir, "games", "Tide Pool"));
    const run = await svc.settled(started.id);
    expect(run.status).toBe("done");
    expect(seen).toEqual(["folder", "unity", "ignore", "git", "rules", "register"]);
    expect(run.steps.every((s) => s.state === "done" && s.startedAt && s.finishedAt)).toBe(true);

    // Unity was asked to create the project in batch mode, with a log outside the folder.
    const args = launches[0]!;
    expect(args).toEqual(expect.arrayContaining(["-batchmode", "-quit", "-createProject", run.path, "-logFile"]));
    expect(args[args.indexOf("-logFile") + 1]!.startsWith(join(dir, "logs"))).toBe(true);

    // .gitignore / .gitattributes
    expect(readFileSync(join(run.path, ".gitignore"), "utf8")).toMatch(/\/\[Ll\]ibrary\//);
    expect(readFileSync(join(run.path, ".gitattributes"), "utf8")).toMatch(/\*\.unity text/);

    // git: on dev, main one commit behind (the rules commit), Library not committed.
    const g = gitAt(run.path);
    expect((await g.run(["rev-parse", "--abbrev-ref", "HEAD"])).trim()).toBe("dev");
    expect((await g.run(["log", "--format=%s", "main"])).trim()).toBe(FIRST_COMMIT);
    expect((await g.run(["log", "--format=%s", "dev"])).trim().split(/\r?\n/)).toEqual([RULES_COMMIT, FIRST_COMMIT]);
    expect((await g.run(["rev-list", "--count", "dev..main"])).trim()).toBe("0");
    const files = await g.run(["ls-files"]);
    expect(files).toContain("ProjectSettings/ProjectVersion.txt");
    expect(files).toContain("CLAUDE.md");
    expect(files).not.toContain("Library/");
    expect((await g.run(["status", "--porcelain"])).trim()).toBe("");

    // CLAUDE.md has Greenlight's rules
    expect(readFileSync(join(run.path, "CLAUDE.md"), "utf8")).toContain(BEGIN_MARKER);

    // registered and selected (touched), design doc seeded into wave 1, setup will open
    expect(run.project).toMatchObject({ name: "Tide Pool", engine: "unity", engineVersion: "6000.2.1f1" });
    expect(run.project!.lastOpenedAt).not.toBeNull();
    expect(store.projects.list()[0]!.id).toBe(run.project!.id);
    expect(store.waves.get(run.project!.id, 1)?.designText).toBe("Crabs build sandcastles.");
    expect(store.settings.get(SETTINGS_PREFIX + run.project!.id)).toMatchObject({ status: "not-started" });
    expect(store.settings.get(LAST_LOCATION_KEY)).toBe(join(dir, "games"));
  });

  it("passes the chosen template to Unity", async () => {
    const svc = service();
    const run = await svc.settled((await svc.create(request({ template: "C:/t/com.unity.template.urp-blank-17.2.6.tgz" }))).id);
    expect(run.status).toBe("done");
    expect(launches[0]).toEqual(expect.arrayContaining(["-cloneFromTemplate", "C:/t/com.unity.template.urp-blank-17.2.6.tgz"]));
  });

  it("refuses a folder that exists and isn't empty", async () => {
    const target = join(dir, "games", "Tide Pool");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "notes.txt"), "mine");
    const svc = service();
    const check = await svc.checkPath(join(dir, "games"), "Tide Pool");
    expect(check).toMatchObject({ ok: false, path: target });
    expect(check.problem).toMatch(/isn't empty/);
    await expect(svc.create(request())).rejects.toThrow(/isn't empty/);
    expect(launches).toHaveLength(0);
    expect(readFileSync(join(target, "notes.txt"), "utf8")).toBe("mine");
  });

  it("accepts an existing empty folder and checks names", async () => {
    mkdirSync(join(dir, "games", "Tide Pool"), { recursive: true });
    const svc = service();
    expect((await svc.checkPath(join(dir, "games"), "Tide Pool")).ok).toBe(true);
    expect(await svc.checkPath(join(dir, "games"), "  ")).toMatchObject({ ok: false, problem: "Give the project a name." });
    expect((await svc.checkPath(join(dir, "games"), 'Crab: "Wars"?')).folderName).toBe("Crab Wars");
  });

  it("refuses to create when no editor is installed", async () => {
    const svc = service({ listEditors: async () => [] });
    const opts = await svc.options();
    expect(opts.editors).toEqual([]);
    expect(opts.defaultEditor).toBeNull();
    await expect(svc.create(request())).rejects.toThrow(/Install Unity with Unity Hub first/);
    await expect(service().create(request({ editorVersion: "2022.3.1f1" }))).rejects.toThrow(/isn't installed/);
    expect(launches).toHaveLength(0);
  });

  it("lists engines from the registry and remembers the last location", async () => {
    const svc = service();
    const opts = await svc.options();
    expect(opts.engines).toEqual([{ id: "unity", label: "Unity" }]);
    expect(opts.defaultLocation).toBe(join(dir, "Documents", "Loomwork Projects"));
    store.settings.set(LAST_LOCATION_KEY, "E:\\Games");
    expect((await svc.options()).defaultLocation).toBe("E:\\Games");
  });

  it("keeps Documents\\Greenlight Projects as the default where 0.9.5 made it", async () => {
    mkdirSync(join(dir, "Documents", "Greenlight Projects"), { recursive: true });
    expect((await service().options()).defaultLocation).toBe(join(dir, "Documents", "Greenlight Projects"));
  });

  it("shows Unity's log tail on failure, then retries from the failed step", async () => {
    const log = join(dir, "canned.log");
    writeFileSync(log, "Starting Unity\nLicense error: no seat\n");
    unityEnv = { FAKE_UNITY_EXIT: "1", FAKE_UNITY_LOG: log };
    const svc = service();
    const failed = await svc.settled((await svc.create(request())).id);
    expect(failed.status).toBe("failed");
    expect(failed.steps.map((s) => s.state)).toEqual(["done", "failed", "pending", "pending", "pending", "pending"]);
    expect(failed.steps[1]!.error).toMatch(/exit code 1/);
    expect(failed.logTail).toContain("License error: no seat");
    expect(failed.project).toBeNull();

    unityEnv = {};
    const retried = await svc.retry(failed.id);
    expect(retried.status).toBe("running");
    expect(retried.steps[0]!.state).toBe("done"); // the folder step isn't run again
    const done = await svc.settled(failed.id);
    expect(done.status).toBe("done");
    expect(done.logTail).toBeNull();
    expect(launches).toHaveLength(2);
    expect(store.projects.list()).toHaveLength(1);
  });

  it("says what to do when Unity has no active licence, and still shows the log", async () => {
    const log = join(dir, "canned.log");
    writeFileSync(log, "No valid Unity Editor license found. Please activate your license.\n");
    unityEnv = { FAKE_UNITY_EXIT: "198", FAKE_UNITY_LOG: log };
    const svc = service();
    const run = await svc.settled((await svc.create(request())).id);
    expect(run.steps[1]!.error).toBe("Unity has no active licence on this computer. Open Unity Hub, sign in and leave it open, then try again.");
    expect(run.logTail).toContain("No valid Unity Editor license found");
  });

  it("fails when Unity exits cleanly but made no project", async () => {
    unityEnv = { FAKE_UNITY_NO_PROJECT: "1" };
    const svc = service();
    const run = await svc.settled((await svc.create(request())).id);
    expect(run.steps[1]).toMatchObject({ state: "failed", error: "Unity finished but didn't create the project." });
  });

  it("stops a Unity that runs past the time limit", async () => {
    unityEnv = { FAKE_UNITY_HANG: "1" };
    const svc = service({ timeoutMs: () => 300 });
    const run = await svc.settled((await svc.create(request())).id);
    expect(run.steps[1]!.error).toMatch(/didn't finish creating the project/);
  });

  it("deletes a failed run's folder", async () => {
    unityEnv = { FAKE_UNITY_EXIT: "1" };
    const svc = service();
    const failed = await svc.settled((await svc.create(request())).id);
    expect(existsSync(failed.path)).toBe(true);
    const updates: NewProjectRun[] = [];
    svc.onUpdate((r) => updates.push(r));
    const deleted = await svc.deleteFolder(failed.id);
    expect(deleted.status).toBe("deleted");
    expect(existsSync(failed.path)).toBe(false);
    expect(existsSync(join(dir, "games"))).toBe(true);
    expect(updates.at(-1)?.status).toBe("deleted");
    await expect(svc.retry(failed.id)).rejects.toThrow(/Only a failed project/);
  });

  it("won't delete or retry a run that is still going or done", async () => {
    const svc = service();
    const started = await svc.create(request());
    await expect(svc.deleteFolder(started.id)).rejects.toThrow(/Only a failed/);
    await svc.settled(started.id);
    await expect(svc.deleteFolder(started.id)).rejects.toThrow(/Only a failed/);
    await expect(svc.retry(started.id)).rejects.toThrow(/Only a failed/);
  });
});
