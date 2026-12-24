import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Channels, PolishChannels } from "@shared/ipc";
import { detectProject, parseUnityProductName, parseUnityVersion, titleFromFolder } from "./detect";
import { MEMORY, openStore, type Store } from "./index";
import { registerStoreIpc, type IpcMainLike } from "./ipc";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gl-detect-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function makeUnityProject(name = "MyUnityGame", version = "6000.0.32f1"): string {
  const dir = join(root, name);
  mkdirSync(join(dir, "ProjectSettings"), { recursive: true });
  writeFileSync(
    join(dir, "ProjectSettings", "ProjectVersion.txt"),
    `m_EditorVersion: ${version}\r\nm_EditorVersionWithRevision: ${version} (abcdef123456)\r\n`,
  );
  return dir;
}

describe("detectProject", () => {
  it("recognises a Unity project and its editor version", async () => {
    const dir = makeUnityProject();
    expect(await detectProject(dir + "/")).toEqual({
      name: "MyUnityGame",
      path: dir,
      engine: "unity",
      engineVersion: "6000.0.32f1",
    });
  });

  it("falls back to unknown for a non-Unity folder", async () => {
    const dir = join(root, "plain-folder");
    mkdirSync(join(dir, "src"), { recursive: true });
    expect(await detectProject(dir)).toEqual({ name: "Plain Folder", path: dir, engine: "unknown", engineVersion: null });
  });

  it("names a Unity project after its productName", async () => {
    const dir = makeUnityProject("my_unity_game");
    writeFileSync(
      join(dir, "ProjectSettings", "ProjectSettings.asset"),
      "%YAML 1.1\nPlayerSettings:\n  companyName: Unity Technologies\n  productName: Pocket Orchard\r\n  defaultScreenWidth: 1024\n",
    );
    expect((await detectProject(dir)).name).toBe("Pocket Orchard");
  });

  it("titles the folder name when there's no productName", async () => {
    expect((await detectProject(makeUnityProject("pocket_orchard"))).name).toBe("Pocket Orchard");
    const blank = makeUnityProject("tide-pool");
    writeFileSync(join(blank, "ProjectSettings", "ProjectSettings.asset"), "PlayerSettings:\n  productName: \n");
    expect((await detectProject(blank)).name).toBe("Tide Pool");
  });

  it("parses productName and titles folder names", () => {
    expect(parseUnityProductName("  productName: 'Crab Quest'\n")).toBe("Crab Quest");
    expect(parseUnityProductName("  companyName: X\n")).toBeNull();
    expect(titleFromFolder("pocket_orchard")).toBe("Pocket Orchard");
    expect(titleFromFolder("MyUnityGame")).toBe("MyUnityGame");
    expect(titleFromFolder("___")).toBe("___");
  });

  it("rejects a missing folder or a file", async () => {
    await expect(detectProject(join(root, "nope"))).rejects.toThrow(/Not a folder/);
    writeFileSync(join(root, "f.txt"), "");
    await expect(detectProject(join(root, "f.txt"))).rejects.toThrow(/Not a folder/);
  });

  it("parses m_EditorVersion and ignores the revision line", () => {
    expect(parseUnityVersion("m_EditorVersionWithRevision: 1 (x)\nm_EditorVersion: 2022.3.10f1\n")).toBe("2022.3.10f1");
    expect(parseUnityVersion("garbage")).toBeNull();
  });
});

describe("registerStoreIpc", () => {
  let store: Store;
  const handlers = new Map<string, (e: unknown, ...args: unknown[]) => unknown>();
  const fakeIpc: IpcMainLike = { handle: (ch, fn) => void handlers.set(ch, fn) };
  const call = async (ch: string, ...args: unknown[]) => handlers.get(ch)!({}, ...args);

  beforeEach(() => {
    handlers.clear();
    store = openStore(MEMORY);
    registerStoreIpc(store, fakeIpc);
  });
  afterEach(() => store.close());

  it("registers every store channel", () => {
    expect([...handlers.keys()].sort()).toEqual(
      [
        Channels.projectsList,
        Channels.projectsAdd,
        Channels.projectsRemove,
        Channels.projectsTouch,
        Channels.settingsGet,
        Channels.settingsSet,
        PolishChannels.projectsRename,
        PolishChannels.worktreeRootInfo,
      ].sort(),
    );
  });

  it("adds a detected project, rejects the duplicate, touches and removes", async () => {
    const dir = makeUnityProject("Game");
    const added = (await call(Channels.projectsAdd, dir)) as { id: string; engine: string; name: string };
    expect(added).toMatchObject({ name: "Game", engine: "unity" });
    await expect(call(Channels.projectsAdd, dir.toUpperCase())).rejects.toThrow(/already in Loomwork/);
    expect(await call(Channels.projectsList)).toHaveLength(1);

    const touched = (await call(Channels.projectsTouch, added.id)) as { lastOpenedAt: string | null };
    expect(touched.lastOpenedAt).not.toBeNull();

    expect(await call(Channels.projectsRemove, added.id)).toBe(true);
    expect(await call(Channels.projectsList)).toEqual([]);
  });

  it("renames a project", async () => {
    const added = (await call(Channels.projectsAdd, makeUnityProject("Game"))) as { id: string };
    expect(await call(PolishChannels.projectsRename, added.id, "  Crab Quest ")).toMatchObject({ id: added.id, name: "Crab Quest" });
    expect(await call(Channels.projectsList)).toMatchObject([{ name: "Crab Quest" }]);
    await expect(call(PolishChannels.projectsRename, added.id, "  ")).rejects.toThrow(/non-empty/);
    await expect(call(PolishChannels.projectsRename, "nope", "X")).rejects.toThrow();
  });

  it("validates arguments", async () => {
    await expect(call(Channels.projectsAdd, "")).rejects.toThrow(/non-empty/);
    await expect(call(Channels.settingsGet, 42)).rejects.toThrow(/non-empty/);
  });

  it("gets and sets settings", async () => {
    await call(Channels.settingsSet, "editor.unityPath", "C:/Unity/6000/Editor/Unity.exe");
    expect(await call(Channels.settingsGet, "editor.unityPath")).toBe("C:/Unity/6000/Editor/Unity.exe");
    expect(await call(Channels.settingsGet, "nope")).toBeNull();
  });
});

describe("worktreeRootInfo", () => {
  const handlers = new Map<string, (e: unknown, ...args: unknown[]) => unknown>();
  const fakeIpc: IpcMainLike = { handle: (ch, fn) => void handlers.set(ch, fn) };
  let store: Store;
  beforeEach(() => {
    handlers.clear();
    store = openStore(MEMORY);
    registerStoreIpc(store, fakeIpc, { homedir: () => "C:\\Users\\me", isDir: () => false });
  });
  afterEach(() => store.close());
  const info = async () => handlers.get(PolishChannels.worktreeRootInfo)!({});

  it("reports the default, then the user's folder", async () => {
    const def = join("C:\\Users\\me", "loomwork-worktrees"); // profile-move: fresh installs (no gl-worktrees folder)
    expect(await info()).toEqual({ current: def, isDefault: true, defaultPath: def });
    store.settings.set("worktreeRoot", "E:\\w");
    expect(await info()).toEqual({ current: "E:\\w", isDefault: false, defaultPath: def });
    store.settings.set("worktreeRoot", null);
    expect(await info()).toMatchObject({ isDefault: true });
  });
});
