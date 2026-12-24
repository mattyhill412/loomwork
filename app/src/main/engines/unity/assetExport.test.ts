import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createUnityBatchRunner,
  EXPORT_METHOD,
  EXPORT_SCRIPT,
  EXPORT_SCRIPT_PATH,
  exportArgs,
  exportFailure,
  exportUnityModels,
  PROVIDER_METHOD,
  readFailures,
  readManifest,
  writeExportScript,
} from "./assetExport";
import { UnityGate } from "./gate";
import { CLOSED_BY_GREENLIGHT } from "./guard";

const fixture = join(__dirname, "fixtures", "fake-unity-export.mjs");
const temp = (): string => mkdtempSync(join(tmpdir(), "loomwork-assetexport-"));

function unityProject(): string {
  const dir = temp();
  mkdirSync(join(dir, "ProjectSettings"), { recursive: true });
  writeFileSync(join(dir, "ProjectSettings", "ProjectVersion.txt"), "m_EditorVersion: 6000.0.23f1\n");
  mkdirSync(join(dir, "Assets"), { recursive: true });
  return dir;
}

const fakeRun = (env: Record<string, string>, timeoutMs?: number, killed: number[] = []) =>
  createUnityBatchRunner({
    platform: "win32",
    unityCommand: { path: process.execPath, prefixArgs: [fixture], env },
    gate: new UnityGate({ freeMemory: () => 64 * 1024 ** 3 }),
    gitDirs: [],
    timeoutMs,
    quitGraceMs: 100,
    logPollMs: 20,
    killImportWorkers: async (pid) => void killed.push(pid),
  });

describe("the export script", () => {
  it("finds LoomworkAssets() providers by reflection and writes GLB + manifest", () => {
    expect(PROVIDER_METHOD).toBe("LoomworkAssets");
    expect(EXPORT_SCRIPT).toContain("type.GetMethod(name, BindingFlags.Public | BindingFlags.Static, null, Type.EmptyTypes, null)");
    expect(EXPORT_SCRIPT).toContain("IEnumerable<KeyValuePair<string, GameObject>>");
    expect(EXPORT_SCRIPT).toContain("AppDomain.CurrentDomain.GetAssemblies()");
    expect(EXPORT_SCRIPT).toContain("namespace Loomwork");
    expect(EXPORT_SCRIPT).toContain("public static class LoomworkAssetExport");
    expect(EXPORT_SCRIPT).toContain('"-loomworkOutput"');
    expect(EXPORT_SCRIPT).toContain("manifest.json");
    expect(EXPORT_SCRIPT).toContain("0x46546C67u"); // "glTF" magic
    expect(EXPORT_SCRIPT).toContain("BakeMesh");
    expect(EXPORT_SCRIPT).toContain("EditorBuildSettings.scenes");
    expect(EXPORT_SCRIPT).toContain("PrefabUtility.InstantiatePrefab");
    // Unity 6.x turned GetInstanceID into a compile error.
    expect(EXPORT_SCRIPT).not.toMatch(/\.GetInstanceID\(/);
    expect(EXPORT_SCRIPT).not.toContain("${");
  });

  // project-contract: games written for 0.9.5 still have GreenlightAssets(); a class with both uses only LoomworkAssets().
  it("looks for LoomworkAssets() first, then the old GreenlightAssets(), once per class", () => {
    expect(EXPORT_SCRIPT).toContain('foreach (var name in new[] { "LoomworkAssets", "GreenlightAssets" })');
    expect(EXPORT_SCRIPT).toContain("if (m != null && wanted.Any(w => w.IsAssignableFrom(m.ReturnType))) return m;");
    expect(EXPORT_SCRIPT).toContain("MethodInfo method = Provider(type, builders, built);");
    expect(EXPORT_SCRIPT).not.toMatch(/GetMethod\("(Loomwork|Greenlight)Assets"/);
  });

  it("can export only one model, and records which provider and key made each model", () => {
    expect(EXPORT_SCRIPT).toContain('Array.IndexOf(args, "-loomworkOnly")');
    expect(EXPORT_SCRIPT).toContain("static bool Wanted(string area, string name, string key)");
    expect(EXPORT_SCRIPT).toContain('Wanted(area, name, key) && Export(go, area, name, "code", outDir, entries, used, provider, key)');
    expect(EXPORT_SCRIPT).toContain("Wanted(AreaFor(path), prefab.name, null)");
    expect(EXPORT_SCRIPT).toContain("Wanted(area, root.name, null)");
    expect(EXPORT_SCRIPT).toContain('string provider = type.FullName + "." + method.Name;');
    expect(EXPORT_SCRIPT).toContain('",\\"provider\\":" + Esc(e.provider) + ",\\"providerKey\\":" + Esc(e.providerKey ?? "")');
  });

  it("builds each model of a Func provider on its own, and records failures with their key and reason", () => {
    expect(EXPORT_SCRIPT).toContain("typeof(IEnumerable<KeyValuePair<string, Func<GameObject>>>)");
    expect(EXPORT_SCRIPT).toContain("typeof(IEnumerable<KeyValuePair<string, GameObject>>)");
    const build = EXPORT_SCRIPT.slice(EXPORT_SCRIPT.indexOf("static int ExportBuilders("), EXPORT_SCRIPT.indexOf("static int ExportBuilt("));
    // The build and the export are inside the loop's own try, and skipped models aren't built at all.
    expect(build).toMatch(/while \(Next\([\s\S]*if \(!Wanted\(area, name, key\)\) continue;[\s\S]*try\s*\{[\s\S]*go = kv\.Value\(\);[\s\S]*catch \(Exception e\) \{ Fail\(key, "code", provider, Reason\(e\)\); \}/);
    expect(EXPORT_SCRIPT).toContain('Path.Combine(outDir, "failures.json")');
    expect(EXPORT_SCRIPT).toContain("The list stopped here, so any models after this one are missing.");
  });

  it("cleans up after each model without breaking what the game caches", () => {
    expect(EXPORT_SCRIPT).toContain("foreach (var root in Roots()) if (!before.Contains(root)) Discard(root);");
    // Unity's sweep keeps objects reachable from static fields; `keep` holds the provider's own list while it's read.
    expect(EXPORT_SCRIPT).toContain("EditorUtility.UnloadUnusedAssetsImmediate(true)");
    expect(EXPORT_SCRIPT.match(/keep = new object\[\] \{ items, it \};/g)).toHaveLength(2);
    expect(EXPORT_SCRIPT.match(/Sweep\(false\);/g)).toHaveLength(3);
  });

  it("writes each node's hierarchy path and each material's name and file as glTF extras", () => {
    expect(EXPORT_SCRIPT).toContain('\\"extras\\":{\\"loomwork\\":{\\"path\\":" + Esc(path) + ",\\"index\\":" + Esc(index)');
    expect(EXPORT_SCRIPT).toContain('\\"extras\\":{\\"loomwork\\":{\\"name\\":" + Esc(m.name)');
    expect(EXPORT_SCRIPT).toContain("AssetDatabase.GetAssetPath(m)");
  });

  it("adds -loomworkOnly only when a filter is given", () => {
    expect(exportArgs("P", "O", "L")).not.toContain("-loomworkOnly");
    expect(exportArgs("P", "O", "L", " Enemies/Frog Boss ").slice(-2)).toEqual(["-loomworkOnly", "Enemies/Frog Boss"]);
  });

  it("builds batch-mode args with the method and output folder", () => {
    const args = exportArgs("P", "O", "L");
    expect(args).toEqual(expect.arrayContaining(["-batchmode", "-quit", "-nographics", "-projectPath", "P", "-logFile", "L"]));
    expect(args[args.indexOf("-executeMethod") + 1]).toBe(EXPORT_METHOD);
    expect(args[args.indexOf("-loomworkOutput") + 1]).toBe("O");
  });

  it("cleanup removes the script, its .meta and a folder it created, and restores an existing file", async () => {
    const p = unityProject();
    const cleanup = await writeExportScript(p);
    expect(readFileSync(join(p, EXPORT_SCRIPT_PATH), "utf8")).toBe(EXPORT_SCRIPT);
    writeFileSync(join(p, EXPORT_SCRIPT_PATH) + ".meta", "x");
    writeFileSync(join(p, "Assets", "Editor.meta"), "x");
    await cleanup();
    expect(existsSync(join(p, "Assets", "Editor"))).toBe(false);
    expect(existsSync(join(p, "Assets", "Editor.meta"))).toBe(false);

    mkdirSync(join(p, "Assets", "Editor"));
    writeFileSync(join(p, "Assets", "Editor", "Mine.cs"), "mine");
    writeFileSync(join(p, EXPORT_SCRIPT_PATH), "old");
    const again = await writeExportScript(p);
    await again();
    expect(readFileSync(join(p, "Assets", "Editor", "Mine.cs"), "utf8")).toBe("mine");
    expect(readFileSync(join(p, EXPORT_SCRIPT_PATH), "utf8")).toBe("old");
  });
});

describe("readManifest", () => {
  it("keeps valid entries and drops ones that point outside the folder", async () => {
    const d = temp();
    writeFileSync(
      join(d, "manifest.json"),
      JSON.stringify([
        { name: "A", area: "X", file: "a.glb", triangles: 3, materials: 1, source: "scene" },
        { name: "P", area: "X", file: "p.glb", triangles: 1, materials: 1, source: "code", provider: "G.M.GreenlightAssets", providerKey: "X/P" },
        { name: "Bad", area: "X", file: "../evil.glb" },
        { name: "Bad2", file: "sub/b.glb" },
        { file: "c.glb" },
        "junk",
      ]),
    );
    expect(await readManifest(d)).toEqual([
      { name: "A", area: "X", file: "a.glb", triangles: 3, materials: 1, source: "scene" },
      { name: "P", area: "X", file: "p.glb", triangles: 1, materials: 1, source: "code", provider: "G.M.GreenlightAssets", providerKey: "X/P" },
      { name: "c", area: "Other", file: "c.glb", triangles: 0, materials: 0, source: "code" },
    ]);
    expect(await readManifest(temp())).toBeNull();
  });
});

describe("readFailures", () => {
  it("keeps entries with a key, and is empty without a file", async () => {
    const d = temp();
    expect(await readFailures(d)).toEqual([]);
    writeFileSync(join(d, "failures.json"), JSON.stringify([{ key: "A/B", source: "prefab", reason: "boom" }, { key: "C", source: "?", provider: "M.LoomworkAssets" }, { reason: "x" }, 4]));
    expect(await readFailures(d)).toEqual([
      { key: "A/B", source: "prefab", reason: "boom" },
      { key: "C", source: "code", reason: "Unity didn't say why.", provider: "M.LoomworkAssets" },
    ]);
    writeFileSync(join(d, "failures.json"), "{");
    expect(await readFailures(d)).toEqual([]);
  });
});

describe("exportUnityModels with a fake Unity", () => {
  it("writes the script for the run only, and reports the models", async () => {
    const p = unityProject();
    const out = join(temp(), "out");
    const record = join(temp(), "rec.json");
    const r = await exportUnityModels(p, out, fakeRun({ FAKE_EXPORT_RECORD: record }), { isEditorOpen: () => false, platform: "win32" });
    expect(r).toMatchObject({ ok: true, count: 2 });
    expect(r.note).toBeUndefined();
    const rec = JSON.parse(readFileSync(record, "utf8"));
    expect(rec.scriptExists).toBe(true);
    expect(rec.script).toBe(EXPORT_SCRIPT);
    expect(rec.argv).toEqual(expect.arrayContaining(["-executeMethod", EXPORT_METHOD, "-loomworkOutput", out]));
    expect(existsSync(join(p, EXPORT_SCRIPT_PATH))).toBe(false);
    expect(existsSync(join(p, EXPORT_SCRIPT_PATH) + ".meta")).toBe(false);
    expect(existsSync(join(p, "Assets", "Editor"))).toBe(false);
    expect(existsSync(join(out, "manifest.json"))).toBe(true);
  });

  it("turns failures into plain sentences and still removes the script", async () => {
    const p = unityProject();
    const out = join(temp(), "out");
    const compile = await exportUnityModels(p, out, fakeRun({ FAKE_EXPORT_RESULT: "compile" }), { isEditorOpen: () => false, platform: "win32" });
    expect(compile.ok).toBe(false);
    expect(compile.error).toMatch(/^The game has 1 compile error, so Unity couldn't export: CS1002: ; expected \(Assets\/Scripts\/Foo\.cs:3\)/);
    const fail = await exportUnityModels(p, out, fakeRun({ FAKE_EXPORT_RESULT: "fail" }), { isEditorOpen: () => false, platform: "win32" });
    expect(fail.error).toBe("Unity couldn't export the models: boom");
    const none = await exportUnityModels(p, out, fakeRun({ FAKE_EXPORT_RESULT: "nomanifest" }), { isEditorOpen: () => false, platform: "win32" });
    expect(none.error).toBe("Unity finished but didn't write any models");
    expect(existsSync(join(p, EXPORT_SCRIPT_PATH))).toBe(false);
  });

  it("refuses a project an editor has open, without writing the script", async () => {
    const p = unityProject();
    const r = await exportUnityModels(p, join(temp(), "out"), fakeRun({}), { isEditorOpen: () => true, platform: "win32" });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/A Unity Editor has .* open/);
    expect(existsSync(join(p, "Assets", "Editor"))).toBe(false);
  });

  it("stops Unity at the timeout", async () => {
    const p = unityProject();
    const r = await exportUnityModels(p, join(temp(), "out"), fakeRun({ FAKE_EXPORT_HANG: "1" }, 300), { isEditorOpen: () => false, platform: "win32" });
    expect(r.ok).toBe(false);
    expect(r.error).toBe("Unity didn't finish the model export within 1 second, so Loomwork stopped it.");
    expect(r.note).toBeUndefined();
    expect(existsSync(join(p, EXPORT_SCRIPT_PATH))).toBe(false);
  });

  it("closes a Unity that logged its quit line but never exits, and keeps the export", async () => {
    const p = unityProject();
    const out = join(temp(), "out");
    const killed: number[] = [];
    mkdirSync(join(p, "Temp"), { recursive: true });
    writeFileSync(join(p, "Temp", "UnityLockfile"), "");
    const run = fakeRun({ FAKE_EXPORT_HANG: "after-quit" }, 20_000, killed);
    const t0 = Date.now();
    const r = await exportUnityModels(p, out, run, { isEditorOpen: () => false, platform: "win32", only: "Enemies/Frog Boss" });
    expect(Date.now() - t0).toBeLessThan(8_000);
    // The shared guard (guard.ts): the same plain note as checks, tests and builds, plus the same clean-up after a kill.
    expect(r).toMatchObject({ ok: true, count: 1, note: CLOSED_BY_GREENLIGHT });
    expect(killed).toHaveLength(1);
    expect(existsSync(join(p, "Temp", "UnityLockfile"))).toBe(false);
    expect(existsSync(join(p, EXPORT_SCRIPT_PATH))).toBe(false);
    expect(await readManifest(out)).toEqual([expect.objectContaining({ file: "Enemies-Frog Boss.glb", providerKey: "Enemies/Frog Boss" })]);
  });

  it("says when the project's Unity version isn't installed", async () => {

    const p = unityProject();
    const run = createUnityBatchRunner({ platform: "win32", editorRoots: [temp()], gitDirs: [] });
    const r = await exportUnityModels(p, join(temp(), "out"), run, { isEditorOpen: () => false, platform: "win32" });
    expect(r.error).toBe("Unity 6000.0.23f1 isn't installed. Install it from Unity Hub and try again.");
  });
});

describe("exportFailure", () => {
  it("falls back to the exit code and the last error line", () => {
    expect(exportFailure("", 3)).toBe("Unity couldn't export the models (exit code 3)");
    expect(exportFailure("NullReferenceException: x\n", null)).toBe("Unity couldn't export the models (exit code unknown): NullReferenceException: x");
  });
});
