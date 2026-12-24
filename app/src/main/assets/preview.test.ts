// asset-edit: before/after previews of a quick change, against temp git repos and a fake Unity.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AssetChangeChannels } from "@shared/wave7";
import { fakePack, makeRepos, type FakePack, type TestRepos } from "../commander/testkit";
import { createUnityBatchRunner, EXPORT_SCRIPT_PATH, exportUnityModels } from "../engines/unity/assetExport";
import { UnityGate } from "../engines/unity/gate";
import { MEMORY, openStore, type Project, type Store, type Worker } from "../store";
import { AssetPathError, resolveAssetPath } from "./file";
import { registerAssetsIpc } from "./ipc";
import { assetsWorktreeFor, createAssetsService, type AssetsService, type ModelExporter } from "./service";

const fixture = join(__dirname, "..", "engines", "unity", "fixtures", "fake-unity-export.mjs");

interface Record {
  argv: string[];
  scriptExists: boolean;
}

describe("assetsPreviewChange", () => {
  let repos: TestRepos;
  let store: Store;
  let project: Project;
  let pack: FakePack;
  let service: AssetsService;
  let record: string;
  let records: Record[];
  let worker: Worker;
  let worktree: string;
  let exporterCalls: number;

  afterEach(() => {
    store?.close();
    repos?.cleanup();
  });

  async function setup(opts: { library?: boolean } = {}): Promise<void> {
    repos = await makeRepos();
    await repos.commit(repos.main, "ProjectSettings/ProjectVersion.txt", "m_EditorVersion: 6000.0.23f1\n");
    await repos.commit(repos.main, "Assets/_Project/Materials/Grass.mat", "m_Colors:\n    - _BaseColor: {r: 1, g: 0, b: 0, a: 1}\n");
    await repos.commit(repos.main, "Assets/_Project/Art/frog.png", "png before");
    store = openStore(MEMORY);
    project = store.projects.create({ name: "Game", path: repos.main.repoPath, engine: "unity" });
    pack = fakePack(repos);

    // The quick change's own copy: a task branch worktree, as the worker manager makes one.
    worktree = join(repos.root, "wt", project.id, "edit-frog-greener");
    await repos.main.run(["worktree", "add", "-q", "-b", "task/edit-frog-greener", worktree, "dev"]);
    const wg = repos.gitFor(worktree);
    await repos.commit(wg, "Assets/_Project/Materials/Grass.mat", "m_Colors:\n    - _BaseColor: {r: 0, g: 1, b: 0, a: 1}\n");
    await repos.commit(wg, "Assets/_Project/Art/frog.png", "png after");
    await repos.commit(wg, "Assets/fake-model.txt", "+greener");
    if (opts.library !== false) mkdirSync(join(worktree, "Library"), { recursive: true });
    worker = store.workers.create({ project: project.id, slug: "edit-frog-greener", branch: "task/edit-frog-greener", worktree, state: "running" });
    worker = store.workers.update(worker.id, { state: "done" });

    record = join(repos.root, "record.json");
    records = [];
    exporterCalls = 0;
    const run = createUnityBatchRunner({
      platform: "win32",
      unityCommand: { path: process.execPath, prefixArgs: [fixture], env: { FAKE_EXPORT_RECORD: record } },
      gate: new UnityGate({ freeMemory: () => 64 * 1024 ** 3 }),
      gitDirs: [],
      killImportWorkers: async () => {},
    });
    const exporter: ModelExporter = async (wt, out, signal, only) => {
      exporterCalls++;
      const r = await exportUnityModels(wt, out, run, { signal, only, isEditorOpen: () => false, platform: "win32" });
      records.push(JSON.parse(readFileSync(record, "utf8")) as Record);
      return r;
    };
    service = createAssetsService({
      store,
      enginePackFor: () => pack,
      worktreeRoot: join(repos.root, "wt"),
      assetsDir: join(repos.root, "userData", "assets"),
      git: repos.gitFor,
      exporter,
      now: () => new Date("2026-11-20T12:00:00Z"),
    });
  }

  const argAfter = (r: Record, flag: string): string | undefined => r.argv[r.argv.indexOf(flag) + 1];
  const text = async (rel: string): Promise<string> => Buffer.from((await service.file(project.id, rel)).bytes!).toString();

  it("exports one model from the worker's copy, uses the dev export as before, and cleans up", async () => {
    await setup();
    expect((await service.export(project.id)).ok).toBe(true);
    records.length = 0;

    const r = await service.previewChange(project.id, worker.id, "export/Enemies-Frog Boss.glb");
    expect(r).toMatchObject({
      ok: true,
      before: `preview/${worker.id}/before/Enemies-Frog Boss.glb`,
      after: `preview/${worker.id}/after/Enemies-Frog Boss.glb`,
    });
    // One Unity run, in the worker's worktree, filtered to the model's provider key.
    expect(records).toHaveLength(1);
    expect(argAfter(records[0], "-projectPath")).toBe(worktree);
    expect(argAfter(records[0], "-loomworkOnly")).toBe("Enemies/Frog Boss");
    expect(argAfter(records[0], "-loomworkOutput")).toBe(join(service.previewDir(project.id), String(worker.id), "after"));
    expect(records[0].scriptExists).toBe(true);

    expect(await text(r.after!)).toBe("glTF fake+greener");
    expect(await text(r.before!)).toBe("glTF fake");
    // Only the matching model was exported.
    expect(existsSync(join(service.previewDir(project.id), String(worker.id), "after", "Barn-Flag.glb"))).toBe(false);

    // The script is gone and the worker's copy is unchanged.
    expect(existsSync(join(worktree, EXPORT_SCRIPT_PATH))).toBe(false);
    expect(existsSync(join(worktree, "Assets", "Editor"))).toBe(false);
    expect((await repos.gitFor(worktree).run(["status", "--porcelain", "--untracked-files=no"])).trim()).toBe("");
    expect(pack.prepared).toEqual([expect.objectContaining({ worktree: assetsWorktreeFor(join(repos.root, "wt"), project.id) })]);
  });

  it("exports the before from dev in _assets when there's no export yet, and seeds a missing Library/", async () => {
    await setup({ library: false });
    const r = await service.previewChange(project.id, worker.id, "export/Enemies-Frog Boss.glb");
    expect(r.ok).toBe(true);
    expect(records.map((x) => argAfter(x, "-projectPath"))).toEqual([worktree, assetsWorktreeFor(join(repos.root, "wt"), project.id)]);
    expect(records.every((x) => argAfter(x, "-loomworkOnly") === "Enemies-Frog Boss")).toBe(true);
    expect(await text(r.before!)).toBe("glTF fake");
    expect(await text(r.after!)).toBe("glTF fake+greener");
    expect(pack.prepared.map((x) => x.worktree)).toContain(worktree);
  });

  it("copies materials and images from dev and the worker's copy without Unity", async () => {
    await setup();
    const mat = await service.previewChange(project.id, worker.id, "Assets/_Project/Materials/Grass.mat");
    expect(mat).toMatchObject({ ok: true, count: 2, before: `preview/${worker.id}/before/Grass.mat`, after: `preview/${worker.id}/after/Grass.mat` });
    expect(await text(mat.before!)).toContain("r: 1, g: 0");
    expect(await text(mat.after!)).toContain("r: 0, g: 1");
    const png = await service.previewChange(project.id, worker.id, "Assets/_Project/Art/frog.png");
    expect(await text(png.after!)).toBe("png after");
    expect(await text(png.before!)).toBe("png before");
    expect(exporterCalls).toBe(0);
  });

  it("says when the worker's copy no longer has the file", async () => {
    await setup();
    writeFileSync(join(repos.main.repoPath, "Assets", "only-on-dev.png"), "x");
    const r = await service.previewChange(project.id, worker.id, "Assets/only-on-dev.png");
    expect(r.ok).toBe(false);
    expect(r.before).toBe(`preview/${worker.id}/before/only-on-dev.png`);
    expect(r.error).toMatch(/doesn't have this file/);
  });

  it("refuses unknown or busy workers and paths outside the project", async () => {
    await setup();
    await expect(service.previewChange(project.id, 999, "Assets/x.png")).rejects.toThrow(/isn't part of this project/);
    const other = store.projects.create({ name: "Other", path: join(repos.root, "other"), engine: "unity" });
    await expect(service.previewChange(other.id, worker.id, "Assets/x.png")).rejects.toThrow(/isn't part of this project/);
    store.workers.update(worker.id, { state: "running" });
    await expect(service.previewChange(project.id, worker.id, "Assets/x.png")).rejects.toThrow(/still working/);
    store.workers.update(worker.id, { state: "done" });
    for (const bad of ["Assets/../secret.txt", "ProjectSettings/x", "export/../x.glb", "export/sub/x.glb", "preview/1/x"]) {
      await expect(service.previewChange(project.id, worker.id, bad), bad).rejects.toThrow(AssetPathError);
    }
  });
});

describe("assetsFile and preview paths", () => {
  it("serves preview/<workerId>/... only when there's a preview folder, and refuses escapes", async () => {
    const repos = await makeRepos();
    try {
      const preview = join(repos.root, "preview");
      mkdirSync(join(preview, "4", "after"), { recursive: true });
      writeFileSync(join(preview, "4", "after", "m.glb"), "glb");
      expect(resolveAssetPath(repos.root, null, "preview/4/after/m.glb", preview)).toBe(join(preview, "4", "after", "m.glb"));
      expect(() => resolveAssetPath(repos.root, null, "preview/4/after/m.glb")).toThrow(AssetPathError);
      for (const bad of ["preview/../secret.txt", "preview/4/../../x", "preview", "preview/", "preview\\..\\x"]) {
        expect(() => resolveAssetPath(repos.root, null, bad, preview), bad).toThrow(AssetPathError);
      }
    } finally {
      repos.cleanup();
    }
  });
});

describe("previewChange IPC", () => {
  it("registers assets:previewChange and checks the worker id", async () => {
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    const svc = { previewChange: async (...a: unknown[]) => calls.push(a) } as unknown as AssetsService;
    registerAssetsIpc({ handle: (c, l) => handlers.set(c, l) }, svc);
    await handlers.get(AssetChangeChannels.preview)!({}, "p1", 3, "export/a.glb");
    expect(calls).toEqual([["p1", 3, "export/a.glb"]]);
    expect(() => handlers.get(AssetChangeChannels.preview)!({}, "p1", "3", "export/a.glb")).toThrow(/workerId/);
  });
});
