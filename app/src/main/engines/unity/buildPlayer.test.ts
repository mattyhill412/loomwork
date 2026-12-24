import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createUnityPack, type UnityPackOptions } from "./index";
import { BUILD_METHOD, BUILD_SCRIPT_PATH, exeNameFor, readProductName, summarizeBuild, writeBuildScript } from "./buildPlayer";
import { UnityGate } from "./gate";

const fixture = join(__dirname, "fixtures", "fake-unity-build.mjs");
const temp = (): string => mkdtempSync(join(tmpdir(), "loomwork-unitybuild-"));

function unityProject(productName: string | null = "Pocket Orchard"): string {
  const dir = temp();
  mkdirSync(join(dir, "ProjectSettings"), { recursive: true });
  writeFileSync(join(dir, "ProjectSettings", "ProjectVersion.txt"), "m_EditorVersion: 6000.0.23f1\n");
  if (productName !== null) {
    writeFileSync(join(dir, "ProjectSettings", "ProjectSettings.asset"), `PlayerSettings:\n  companyName: Me\n  productName: ${productName}\n`);
  }
  mkdirSync(join(dir, "Assets"), { recursive: true });
  return dir;
}

function fakePack(env: Record<string, string>, extra: UnityPackOptions = {}) {
  return createUnityPack({
    platform: "win32",
    unityCommand: { path: process.execPath, prefixArgs: [fixture], env },
    gate: new UnityGate({ freeMemory: () => 64 * 1024 ** 3 }),
    gitDirs: [],
    isEditorOpen: () => false,
    ...extra,
  });
}

describe("product name and exe name", () => {
  it("reads productName and turns it into the exe name", async () => {
    expect(await readProductName(unityProject("Pocket Orchard"))).toBe("Pocket Orchard");
    expect(await readProductName(unityProject(null))).toBeNull();
    expect(exeNameFor("Pocket Orchard")).toBe("PocketOrchard.exe");
    expect(exeNameFor('Bad: "Name"?')).toBe("BadName.exe");
    expect(exeNameFor(null)).toBe("Game.exe");
  });
});

describe("writeBuildScript", () => {
  it("removes the script, its .meta and a folder it created", async () => {
    const p = unityProject();
    const cleanup = await writeBuildScript(p);
    expect(readFileSync(join(p, BUILD_SCRIPT_PATH), "utf8")).toContain("BuildPipeline.BuildPlayer");
    writeFileSync(join(p, BUILD_SCRIPT_PATH) + ".meta", "x");
    writeFileSync(join(p, "Assets", "Editor.meta"), "x");
    await cleanup();
    expect(existsSync(join(p, "Assets", "Editor"))).toBe(false);
    expect(existsSync(join(p, "Assets", "Editor.meta"))).toBe(false);
  });

  it("keeps an existing Assets/Editor folder and its other files", async () => {
    const p = unityProject();
    mkdirSync(join(p, "Assets", "Editor"));
    writeFileSync(join(p, "Assets", "Editor", "Mine.cs"), "mine");
    const cleanup = await writeBuildScript(p);
    await cleanup();
    expect(readFileSync(join(p, "Assets", "Editor", "Mine.cs"), "utf8")).toBe("mine");
    expect(existsSync(join(p, BUILD_SCRIPT_PATH))).toBe(false);
  });
});

describe("summarizeBuild", () => {
  it("reports compile errors, the tagged reason, or a missing exe", () => {
    expect(summarizeBuild("", 0, true, "l").ok).toBe(true);
    expect(summarizeBuild("A.cs(1,1): error CS0103: nope\n", 1, false, "l").headline).toBe("The game has 1 compile error");
    expect(summarizeBuild("[LoomworkBuild] Failed: no scenes\n", 1, false, "l").errors[0].message).toBe("Failed: no scenes");
    expect(summarizeBuild("", 0, false, "l").headline).toMatch(/didn't produce/);
  });
});

describe("pack.buildPlayer (fake Unity)", () => {
  it("runs -executeMethod with the script present, then cleans it up", async () => {
    const p = unityProject();
    const out = join(temp(), "player");
    const record = join(temp(), "rec.json");
    const res = await fakePack({ FAKE_BUILD_RESULT: "ok", FAKE_BUILD_RECORD: record }).buildPlayer!(p, out);
    expect(res).toMatchObject({ ok: true, exePath: join(out, "PocketOrchard.exe") });
    expect(existsSync(res.exePath!)).toBe(true);
    const rec = JSON.parse(readFileSync(record, "utf8"));
    expect(rec.scriptExists).toBe(true);
    expect(rec.script).toContain("StandaloneWindows64");
    expect(rec.script).toContain("EditorBuildSettings.scenes");
    expect(rec.argv).toEqual(expect.arrayContaining(["-batchmode", "-quit", "-executeMethod", BUILD_METHOD, "-buildTarget", "Win64"]));
    expect(rec.argv[rec.argv.indexOf("-projectPath") + 1]).toBe(p);
    expect(existsSync(join(p, "Assets", "Editor"))).toBe(false);
    expect(existsSync(join(p, BUILD_SCRIPT_PATH) + ".meta")).toBe(false);
  });

  it("returns a plain error on failure and still cleans up", async () => {
    const p = unityProject();
    const res = await fakePack({ FAKE_BUILD_RESULT: "compile" }).buildPlayer!(p, join(temp(), "player"));
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/compile error/);
    expect(res.logPath).toBe(join(p, "Logs", "loomwork-build.log"));
    expect(existsSync(join(p, BUILD_SCRIPT_PATH))).toBe(false);
  });

  it("never writes the script into a project an editor has open", async () => {
    const p = unityProject();
    const res = await fakePack({}, { isEditorOpen: () => true }).buildPlayer!(p, join(temp(), "player"));
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Unity Editor has/);
    expect(existsSync(join(p, "Assets", "Editor"))).toBe(false);
  });

  it("is cancelled by the signal and cleans up", async () => {
    const p = unityProject();
    const ac = new AbortController();
    const pending = fakePack({ FAKE_BUILD_HANG: "1" }).buildPlayer!(p, join(temp(), "player"), { signal: ac.signal });
    setTimeout(() => ac.abort(), 300);
    const res = await pending;
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/cancelled/i) });
    expect(existsSync(join(p, BUILD_SCRIPT_PATH))).toBe(false);
  });
});
