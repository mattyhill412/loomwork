// Unity on a Mac: every run is refused with one note, before any process, copy or script.
import { existsSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { UNITY_ON_MAC_NOTE } from "@shared/wave16";
import { createAssetsService } from "../../assets";
import { createBuildService } from "../../builds";
import { createCommander } from "../../commander/commander";
import type { WorkerManager } from "../../contracts";
import type { GitClient } from "../../git";
import { createNewProjectService } from "../../newProject/service";
import { MEMORY, openStore } from "../../store";
import { createUnityBatchRunner, exportUnityModels } from "./assetExport";
import { createUnityPack } from "./index";

const temp = (): string => mkdtempSync(join(tmpdir(), "loomwork-mac-"));
const never = () => vi.fn(async () => { throw new Error("must not run"); });

describe("Unity on a Mac", () => {
  it("the pack refuses check, tests and builds, and seeds nothing", async () => {
    const runProcess = never();
    const robocopy = never();
    const pack = createUnityPack({ platform: "darwin", runProcess, robocopy, unityCommand: { path: "unity" }, isEditorOpen: () => { throw new Error("must not look"); } });
    const p = temp();
    mkdirSync(join(p, "Library"));
    expect(pack.runRefusal!()).toBe(UNITY_ON_MAC_NOTE);
    expect(await pack.check(p)).toMatchObject({ ok: false, headline: UNITY_ON_MAC_NOTE });
    expect(await pack.runTests(p, "edit")).toMatchObject({ ok: false, headline: UNITY_ON_MAC_NOTE });
    expect(await pack.buildPlayer!(p, join(p, "out"))).toEqual({ ok: false, error: UNITY_ON_MAC_NOTE });
    await pack.prepareWorktree(p, temp());
    expect(readdirSync(p)).toEqual(["Library"]);
    expect(runProcess).not.toHaveBeenCalled();
    expect(robocopy).not.toHaveBeenCalled();
    expect(createUnityPack({ platform: "win32" }).runRefusal!()).toBeNull();
  });

  it("a model export is refused before its script is written", async () => {
    const p = temp();
    const run = never();
    expect(await exportUnityModels(p, join(p, "out"), run, { platform: "darwin" })).toMatchObject({ ok: false, error: UNITY_ON_MAC_NOTE });
    expect(readdirSync(p)).toEqual([]);
    await expect(createUnityBatchRunner({ platform: "darwin", unityCommand: { path: "unity" }, runProcess: never() })(p, [])).rejects.toThrow(UNITY_ON_MAC_NOTE);
  });

  it("services refuse before touching git", async () => {
    const store = openStore(MEMORY);
    const root = temp();
    const project = store.projects.create({ name: "Game", path: join(root, "game"), engine: "unity" });
    const pack = createUnityPack({ platform: "darwin" });
    const git = vi.fn((): GitClient => { throw new Error("must not use git"); });
    try {
      const builds = createBuildService({ store, enginePackFor: () => pack, integrationRoot: root, buildsDir: join(root, "builds"), git });
      builds.start(project.id);
      await builds.idle(project.id);
      expect(builds.list(project.id)[0]).toMatchObject({ status: "failed", error: UNITY_ON_MAC_NOTE });

      const assets = createAssetsService({ store, enginePackFor: () => pack, worktreeRoot: root, assetsDir: join(root, "assets"), git });
      expect(await assets.export(project.id)).toMatchObject({ ok: false, error: UNITY_ON_MAC_NOTE });

      const workers = { list: () => [], get: () => undefined } as unknown as WorkerManager;
      const commander = createCommander({ store, registry: { start: () => { throw new Error("must not start"); } }, git, workers, enginePackFor: () => pack, claude: never(), logsDir: root, integrationRoot: root });
      await expect(commander.runAllTestsOnDev(project.id)).rejects.toThrow(UNITY_ON_MAC_NOTE);

      const location = join(root, "new");
      const created = createNewProjectService({ store, packs: [pack], platform: "darwin", listEditors: never(), listTemplates: async () => [], documentsDir: root, logsDir: root });
      await expect(created.create({ name: "Pond", location, engine: "unity", editorVersion: "6000.0.1f1", template: null })).rejects.toThrow(UNITY_ON_MAC_NOTE);
      expect(existsSync(location)).toBe(false);
      expect(git).not.toHaveBeenCalled();
    } finally {
      store.close();
    }
  });
});
