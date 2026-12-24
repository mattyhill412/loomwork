import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AssetExportUpdate } from "@shared/wave6";
import { AssetsChannels, AssetsExportChannels } from "@shared/wave6";
import { AssetChangeChannels } from "@shared/wave7";
import { AssetCoverageChannels } from "@shared/wave17";
import { fakePack, makeRepos, type FakePack, type TestRepos } from "../commander/testkit";
import { createUnityBatchRunner, EXPORT_SCRIPT_PATH, exportUnityModels } from "../engines/unity/assetExport";
import { UnityGate } from "../engines/unity/gate";
import { MEMORY, openStore, type Project, type Store } from "../store";
import { readAssetFile, resolveAssetPath, AssetPathError } from "./file";
import { areaFor, classify, isSpriteMeta, parseMaterial, scanAssets, titleCase } from "./scan";
import { assetsWorktreeFor, createAssetsService, STAGE_EXPORTING, STAGE_PREPARING, type AssetsService, type ModelExporter } from "./service";
import { registerAssetsIpc } from "./ipc";

const temps: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "greenlight-assets-"));
  temps.push(d);
  return d;
};
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

function put(root: string, rel: string, content: string | Buffer = "x"): void {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), content);
}

const MAT = (color: string, texGuid?: string): string => `%YAML 1.1
--- !u!21 &2100000
Material:
  m_Name: Grass
  m_SavedProperties:
    serializedVersion: 3
    m_TexEnvs:
    - _BaseMap:
        m_Texture: {fileID: ${texGuid ? `2800000, guid: ${texGuid}, type: 3` : "0"}}
        m_Scale: {x: 1, y: 1}
    - _MainTex:
        m_Texture: {fileID: 0}
    m_Floats:
    - _Smoothness: 0.5
    m_Colors:
    - ${color}
    - _EmissionColor: {r: 0, g: 0, b: 0, a: 1}
`;
const TEX_GUID = "0123456789abcdef0123456789abcdef";

describe("classification and areas", () => {
  it("classifies by extension and skips code and text", () => {
    expect(classify("Frog.FBX")).toBe("model");
    expect(classify("a.glb")).toBe("model");
    expect(classify("grass.png")).toBe("texture");
    expect(classify("Grass.mat")).toBe("material");
    expect(classify("hit.ogg")).toBe("audio");
    expect(classify("Lamp.prefab")).toBe("prefab");
    expect(classify("Level1.unity")).toBe("scene");
    expect(classify("font.ttf")).toBe("other");
    for (const f of ["A.cs", "a.shader", "a.json", "README.md", "x.asmdef", "s.uss", "n.txt", "a.png.meta"]) expect(classify(f)).toBeNull();
  });

  it("groups by the folder under _Project/Art, _Project, then Assets", () => {
    expect(areaFor("_Project/Art/Enemies/Frog.fbx")).toBe("Enemies");
    expect(areaFor("_Project/Art/frog_boss/Frog.fbx")).toBe("Frog Boss");
    expect(areaFor("_Project/Materials/Grass.mat")).toBe("Materials");
    expect(areaFor("_Project/Art/logo.png")).toBe("Art");
    expect(areaFor("_Project/x.png")).toBe("Other");
    expect(areaFor("audio/sfx/hit.wav")).toBe("Audio");
    expect(areaFor("icon.png")).toBe("Other");
    expect(titleCase("UI")).toBe("UI");
  });

  it("detects sprites from the .meta", () => {
    expect(isSpriteMeta("TextureImporter:\n  textureType: 8\n  spriteMode: 1\n")).toBe(true);
    expect(isSpriteMeta("TextureImporter:\n  textureType: 0\n  spriteMode: 2\n")).toBe(true);
    expect(isSpriteMeta("TextureImporter:\n  textureType: 0\n  spriteMode: 0\n")).toBe(false);
    expect(isSpriteMeta("TextureImporter:\n  textureType: 80\n")).toBe(false);
  });

  it("parses _BaseColor (else _Color) and the texture GUID from .mat YAML", () => {
    expect(parseMaterial(MAT("_BaseColor: {r: 1, g: 0.5, b: 0, a: 1}", TEX_GUID))).toEqual({ color: "#ff8000", textureGuid: TEX_GUID });
    expect(parseMaterial(MAT("_Color: {r: 0.2, g: 0.4, b: 0.6, a: 1}"))).toEqual({ color: "#336699" });
    expect(parseMaterial(MAT("_BaseColor: {r: 2, g: -1, b: 1e-1, a: 1}")).color).toBe("#ff001a");
    expect(parseMaterial("nothing here")).toEqual({});
  });
});

describe("scanAssets", () => {
  function project(): string {
    const p = temp();
    put(p, "Assets/_Project/Art/Enemies/Frog.fbx", "fbx");
    put(p, "Assets/_Project/Art/Enemies/frog.png", "png");
    put(p, "Assets/_Project/Art/Enemies/frog.png.meta", `fileFormatVersion: 2\nguid: ${TEX_GUID}\nTextureImporter:\n  textureType: 8\n  spriteMode: 1\n`);
    put(p, "Assets/_Project/Art/Enemies/frog.fbx.meta", "guid: ffffffffffffffffffffffffffffffff\n");
    put(p, "Assets/_Project/Materials/Grass.mat", MAT("_BaseColor: {r: 0, g: 1, b: 0, a: 1}", TEX_GUID));
    put(p, "Assets/_Project/Materials/Plain.mat", MAT("_Color: {r: 1, g: 1, b: 1, a: 1}", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"));
    put(p, "Assets/_Project/Scripts/Frog.cs", "class Frog {}");
    put(p, "Assets/Audio/hit.wav", "wav");
    put(p, "Assets/.hidden/secret.png", "png");
    put(p, "Assets/Samples~/s.png", "png");
    put(p, "Assets/Scenes/Level1.unity", "scene");
    put(p, "Library/huge.png", "not scanned");
    return p;
  }

  it("lists the project's art with kinds, areas, sprites, colours and resolved textures", async () => {
    const p = project();
    const idx = await scanAssets({ projectId: "p1", projectRoot: p, exportDir: null, now: () => new Date("2026-11-20T10:00:00Z") });
    expect(idx.hasAssetsFolder).toBe(true);
    expect(idx.truncated).toBe(false);
    expect(idx.root).toBe(p);
    expect(idx.scannedAt).toBe("2026-11-20T10:00:00.000Z");
    const by = Object.fromEntries(idx.assets.map((a) => [a.path, a]));
    expect(Object.keys(by).sort()).toEqual([
      "Assets/Audio/hit.wav",
      "Assets/Scenes/Level1.unity",
      "Assets/_Project/Art/Enemies/Frog.fbx",
      "Assets/_Project/Art/Enemies/frog.png",
      "Assets/_Project/Materials/Grass.mat",
      "Assets/_Project/Materials/Plain.mat",
    ]);
    expect(by["Assets/_Project/Art/Enemies/Frog.fbx"]).toMatchObject({ kind: "model", area: "Enemies", ext: "fbx", name: "Frog", sizeBytes: 3, source: "file" });
    expect(by["Assets/_Project/Art/Enemies/frog.png"].kind).toBe("sprite");
    expect(by["Assets/_Project/Materials/Grass.mat"]).toMatchObject({ kind: "material", area: "Materials", color: "#00ff00", texture: "Assets/_Project/Art/Enemies/frog.png" });
    expect(by["Assets/_Project/Materials/Plain.mat"].texture).toBeUndefined();
    expect(by["Assets/Audio/hit.wav"]).toMatchObject({ kind: "audio", area: "Audio" });
    expect(idx.areas).toEqual(["Audio", "Enemies", "Materials", "Scenes"]);
  });

  it("stops at the file limit and says so", async () => {
    const p = project();
    const idx = await scanAssets({ projectId: "p1", projectRoot: p, exportDir: null, maxFiles: 2 });
    expect(idx.truncated).toBe(true);
    expect(idx.assets).toHaveLength(2);
  });

  it("handles a project with no Assets folder", async () => {
    const idx = await scanAssets({ projectId: "p1", projectRoot: temp(), exportDir: null });
    expect(idx).toMatchObject({ hasAssetsFolder: false, assets: [], areas: [], truncated: false });
  });

  it("merges exported models from the manifest", async () => {
    const p = project();
    const exp = temp();
    put(exp, "Enemies-Frog Boss.glb", "glb");
    writeFileSync(
      join(exp, "manifest.json"),
      JSON.stringify([
        { name: "Frog Boss", area: "Enemies", file: "Enemies-Frog Boss.glb", triangles: 1200, materials: 3, source: "code" },
        { name: "Gone", area: "Enemies", file: "gone.glb", triangles: 1, materials: 1, source: "code" },
      ]),
    );
    const idx = await scanAssets({ projectId: "p1", projectRoot: p, exportDir: exp });
    const m = idx.assets.find((a) => a.source === "export");
    expect(m).toMatchObject({ path: "export/Enemies-Frog Boss.glb", kind: "model", area: "Enemies", triangles: 1200, materialCount: 3, exportSource: "code", ext: "glb" });
    expect(idx.assets.filter((a) => a.source === "export")).toHaveLength(1);
  });
});

describe("assetsFile path safety", () => {
  function setup(): { p: string; exp: string } {
    const p = temp();
    put(p, "Assets/a.png", "png!");
    put(p, "secret.txt", "secret");
    put(p, "ProjectSettings/ProjectSettings.asset", "x");
    const exp = temp();
    put(exp, "m.glb", "glb");
    return { p, exp };
  }

  it("reads files inside Assets and the export folder", async () => {
    const { p, exp } = setup();
    const f = await readAssetFile(p, exp, "Assets/a.png");
    expect(f).toMatchObject({ path: "Assets/a.png", mime: "image/png", sizeBytes: 4 });
    expect(Buffer.from(f.bytes!).toString()).toBe("png!");
    expect((await readAssetFile(p, exp, "export/m.glb")).mime).toBe("model/gltf-binary");
    expect((await readAssetFile(p, exp, "Assets\\a.png")).sizeBytes).toBe(4);
  });

  it("refuses .., absolute paths and anything outside Assets", () => {
    const { p, exp } = setup();
    for (const bad of [
      "Assets/../secret.txt",
      "Assets/sub/../../secret.txt",
      "../secret.txt",
      "secret.txt",
      "ProjectSettings/ProjectSettings.asset",
      join(p, "Assets", "a.png"),
      "C:/Windows/win.ini",
      "/etc/passwd",
      "\\\\server\\share\\x",
      "Assets",
      "Assets/",
      "export/../x",
      "",
      "Assets/a.png\0",
    ]) {
      expect(() => resolveAssetPath(p, exp, bad), bad).toThrow(AssetPathError);
    }
    expect(() => resolveAssetPath(p, null, "export/m.glb")).toThrow(AssetPathError);
    expect(() => resolveAssetPath(p, exp, 42)).toThrow(AssetPathError);
  });

  it("refuses a link inside Assets that points outside", () => {
    const { p } = setup();
    const outside = temp();
    put(outside, "x.png", "x");
    try {
      symlinkSync(outside, join(p, "Assets", "linked"), "junction");
    } catch {
      return; // links not allowed on this machine
    }
    expect(() => resolveAssetPath(p, null, "Assets/linked/x.png")).toThrow(AssetPathError);
  });

  it("returns tooLarge instead of bytes over the limit", async () => {
    const { p, exp } = setup();
    const f = await readAssetFile(p, exp, "Assets/a.png", 3);
    expect(f).toEqual({ path: "Assets/a.png", mime: "image/png", sizeBytes: 4, tooLarge: true });
  });

  it("says when the file is gone", async () => {
    const { p } = setup();
    await expect(readAssetFile(p, null, "Assets/nope.png")).rejects.toThrow(/doesn't exist/);
  });
});

// ---------- the export service, against temp git repos and a fake Unity ----------

const fixture = join(__dirname, "..", "engines", "unity", "fixtures", "fake-unity-export.mjs");

describe("model export", () => {
  let repos: TestRepos;
  let store: Store;
  let project: Project;
  let pack: FakePack;
  let updates: AssetExportUpdate[];
  let service: AssetsService;
  let record: string;

  afterEach(() => {
    store?.close();
    repos?.cleanup();
  });

  async function setup(env: Record<string, string> = {}, exporter?: ModelExporter): Promise<void> {
    repos = await makeRepos();
    await repos.commit(repos.main, "ProjectSettings/ProjectVersion.txt", "m_EditorVersion: 6000.0.23f1\n");
    await repos.commit(repos.main, "Assets/_Project/Art/Enemies/frog.png", "png");
    store = openStore(MEMORY);
    project = store.projects.create({ name: "Game", path: repos.main.repoPath, engine: "unity" });
    pack = fakePack(repos);
    updates = [];
    record = join(repos.root, "record.json");
    const run = createUnityBatchRunner({
      platform: "win32",
      unityCommand: { path: process.execPath, prefixArgs: [fixture], env: { FAKE_EXPORT_RECORD: record, ...env } },
      gate: new UnityGate({ freeMemory: () => 64 * 1024 ** 3 }),
      gitDirs: [],
    });
    service = createAssetsService({
      store,
      enginePackFor: () => pack,
      worktreeRoot: join(repos.root, "wt"),
      assetsDir: join(repos.root, "userData", "assets"),
      git: repos.gitFor,
      exporter: exporter ?? ((wt, out, signal) => exportUnityModels(wt, out, run, { signal, isEditorOpen: () => false, platform: "win32" })),
      emit: (u) => updates.push(u),
      now: () => new Date("2026-11-20T12:00:00Z"),
    });
  }

  const assetsPath = (): string => assetsWorktreeFor(join(repos.root, "wt"), project.id);

  it("exports in its own _assets worktree, removes the script, and merges the models into the index", async () => {
    await setup();
    const head = await repos.main.revParse("HEAD");
    const r = await service.export(project.id);
    expect(r).toMatchObject({ ok: true, count: 2, finishedAt: "2026-11-20T12:00:00.000Z" });

    const rec = JSON.parse(readFileSync(record, "utf8"));
    expect(rec.scriptExists).toBe(true);
    expect(rec.argv[rec.argv.indexOf("-projectPath") + 1]).toBe(assetsPath());
    // The script is never written into the main checkout, and is gone from _assets afterwards.
    expect(existsSync(join(repos.main.repoPath, "Assets", "Editor"))).toBe(false);
    expect(existsSync(join(assetsPath(), EXPORT_SCRIPT_PATH))).toBe(false);
    expect(existsSync(join(assetsPath(), "Assets", "Editor"))).toBe(false);
    expect(existsSync(join(repos.root, "wt", project.id, "_integrate"))).toBe(false);
    expect(await repos.gitFor(assetsPath()).revParse("HEAD")).toBe(head);
    expect((await repos.gitFor(assetsPath()).run(["status", "--porcelain", "--untracked-files=no"])).trim()).toBe("");

    expect(updates.map((u) => u.stage ?? "done")).toEqual([STAGE_PREPARING, STAGE_EXPORTING, "done"]);
    expect(updates.at(-1)!.done).toEqual(r);

    const idx = await service.index(project.id);
    expect(idx.lastExport).toEqual(r);
    expect(idx.exporting).toBe(false);
    const exported = idx.assets.filter((a) => a.source === "export");
    expect(exported.map((a) => [a.path, a.area])).toEqual([
      ["export/Enemies-Frog Boss.glb", "Enemies"],
      ["export/Barn-Flag.glb", "Barn"],
    ]);
    // Provenance from the manifest: which GreenlightAssets() method and key built each model.
    expect(exported[0]).toMatchObject({ provider: "Game.Models.GreenlightAssets", providerKey: "Enemies/Frog Boss" });
    expect(exported[1].provider).toBeUndefined();

    expect(idx.areas).toEqual(["Barn", "Enemies"]);
    const f = await service.file(project.id, "export/Enemies-Frog Boss.glb");
    expect(Buffer.from(f.bytes!).toString()).toBe("glTF fake");
  });

  it("seeds Library/ from _integrate when it has one, and only when _assets has none", async () => {
    await setup();
    const integrate = join(repos.root, "wt", project.id, "_integrate");
    mkdirSync(join(integrate, "Library"), { recursive: true });
    await service.export(project.id);
    expect(pack.prepared).toEqual([{ main: integrate, worktree: assetsPath() }]);

    mkdirSync(join(assetsPath(), "Library"), { recursive: true });
    await service.export(project.id);
    expect(pack.prepared).toHaveLength(1);
  });

  it("seeds from the main checkout when there's no merge copy yet", async () => {
    await setup();
    await service.export(project.id);
    expect(pack.prepared).toEqual([{ main: project.path, worktree: assetsPath() }]);
  });

  it("reports a failure in plain words", async () => {
    await setup({ FAKE_EXPORT_RESULT: "fail" });
    const r = await service.export(project.id);
    expect(r).toMatchObject({ ok: false, count: 0, error: "Unity couldn't export the models: boom" });
    expect(r.logPath).toMatch(/loomwork-asset-export\.log$/);
    expect(updates.at(-1)!.done).toEqual(r);
    expect((await service.index(project.id)).lastExport).toEqual(r);
    expect(existsSync(join(assetsPath(), EXPORT_SCRIPT_PATH))).toBe(false);
  });

  it("passes on the note when Loomwork had to close Unity after the export (unity-sturdy)", async () => {
    await setup({}, async (wt, out) => {
      writeFileSync(join(out, "manifest.json"), "[]");
      return { ok: true, count: 0, logPath: join(wt, "log"), note: "Unity finished but didn't close; Loomwork closed it." };
    });
    const r = await service.export(project.id);
    expect(r).toMatchObject({ ok: true, note: "Unity finished but didn't close; Loomwork closed it." });
    expect((await service.index(project.id)).lastExport?.note).toBe("Unity finished but didn't close; Loomwork closed it.");
  });

  it("keeps the old models when a later export fails", async () => {
    let fail = false;
    await setup({}, async (wt, out) => {
      if (fail) return { ok: false, count: 0, error: "nope", logPath: join(wt, "log") };
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "a.glb"), "a");
      writeFileSync(join(out, "manifest.json"), JSON.stringify([{ name: "A", area: "Props", file: "a.glb", triangles: 1, materials: 1, source: "code" }]));
      return { ok: true, count: 1, logPath: join(wt, "log") };
    });
    await service.export(project.id);
    fail = true;
    expect((await service.export(project.id)).error).toBe("nope");
    expect((await service.index(project.id)).assets.some((a) => a.path === "export/a.glb")).toBe(true);
  });

  it("lists the models an export left out, and the code it doesn't show", async () => {
    await setup({ FAKE_EXPORT_RESULT: "some-failed" });
    const cs = (name: string): string => `static class ${name}Builder { public static GameObject Build() { return GameObject.CreatePrimitive(0); } }`;
    put(project.path, "Assets/Scripts/Enemies/Frog.cs", cs("Frog"));
    put(project.path, "Assets/Scripts/Enemies/Newt.cs", cs("Newt"));
    put(project.path, "Assets/Scripts/Props/Barrel.cs", cs("Barrel"));
    const before = await service.coverage(project.id);
    expect(before).toMatchObject({ aboutMissing: 3, hasProvider: false, readyToExport: false, truncated: false });
    put(project.path, "Assets/Editor/Models.cs", "static class Models { public static object LoomworkAssets() { return NewtBuilder.Build(); } }");
    expect(await service.coverage(project.id)).toMatchObject({ aboutMissing: 2, hasProvider: true, readyToExport: true });

    expect(await service.export(project.id)).toMatchObject({ ok: true, count: 2, failed: 1 });
    expect((await service.index(project.id)).exportFailures).toEqual([
      { key: "Props/Barrel", source: "code", reason: "NullReferenceException: no lid", provider: "Game.Models.LoomworkAssets" },
    ]);
    // "Frog Boss" is exported, the barrel failed (it's listed with its reason) and the provider has the newt.
    expect(await service.coverage(project.id)).toMatchObject({ missing: [], aboutMissing: 0, readyToExport: false });
  });

  it("joins a running export instead of starting a second one", async () => {
    let calls = 0;
    let release!: () => void;
    let started!: () => void;
    const inExporter = new Promise<void>((r) => (started = r));
    await setup({}, async (_wt, out) => {
      calls++;
      started();
      await new Promise<void>((r) => (release = r));
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "manifest.json"), "[]");
      return { ok: true, count: 0, logPath: "" };
    });
    const a = service.export(project.id);
    const b = service.export(project.id);
    expect(b).toBe(a);
    expect((await service.index(project.id)).exporting).toBe(true);
    await inExporter;
    release();
    expect(await a).toMatchObject({ ok: true, count: 0 });
    expect(calls).toBe(1);
  });

  it("refuses projects that aren't Unity, and unknown projects", async () => {
    await setup();
    const other = store.projects.create({ name: "Other", path: temp(), engine: "unknown" });
    expect((await service.export(other.id)).error).toBe("Loomwork can only export models from Unity projects.");
    expect((await service.export("nope")).error).toMatch(/not found/);
  });
});

describe("registerAssetsIpc", () => {
  it("registers the channels and checks arguments", async () => {
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    const svc = {
      index: async (id: string) => calls.push(["index", id]),
      file: async (id: string, p: string) => calls.push(["file", id, p]),
      export: async (id: string) => calls.push(["export", id]),
      exportDir: () => "",
    } as unknown as AssetsService;
    registerAssetsIpc({ handle: (c, l) => handlers.set(c, l) }, svc);
    expect([...handlers.keys()].sort()).toEqual([AssetsChannels.file, AssetsChannels.index, AssetsExportChannels.export, AssetChangeChannels.preview, AssetCoverageChannels.coverage].sort());
    await handlers.get(AssetsChannels.file)!({}, "p1", "Assets/a.png");
    await handlers.get(AssetsExportChannels.export)!({}, "p1");
    expect(calls).toEqual([["file", "p1", "Assets/a.png"], ["export", "p1"]]);
    expect(() => handlers.get(AssetsChannels.index)!({}, 5)).toThrow(/projectId/);
  });
});
