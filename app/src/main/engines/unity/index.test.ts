import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { samePath } from "../../workercheck/processes";
import { enginePackFor } from "../index";
import { EDITOR_OPEN_HEADLINE, createUnityPack, type UnityPackOptions } from "./index";
import { UnityGate } from "./gate";
import { isEditorOpen } from "./lock";
import { LIBRARY_ROBOCOPY_FLAGS, type Robocopy } from "./run";

const fixture = (name: string): string => join(__dirname, "fixtures", name);
const temp = (): string => mkdtempSync(join(tmpdir(), "loomwork-unity-"));
const write = (path: string, text = "x"): void => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};

function unityProject(version = "6000.0.23f1"): string {
  const dir = temp();
  write(join(dir, "ProjectSettings", "ProjectVersion.txt"), `m_EditorVersion: ${version}\nm_EditorVersionWithRevision: ${version} (abc123)\n`);
  return dir;
}

/** A pack that runs the fake Unity with node. Never the real Unity. */
function fakePack(env: Record<string, string>, extra: UnityPackOptions = {}) {
  return createUnityPack({
    platform: "win32",
    unityCommand: { path: process.execPath, prefixArgs: [fixture("fake-unity.mjs")], env },
    gate: new UnityGate({ freeMemory: () => 64 * 1024 ** 3 }),
    gitDirs: ["C:\\FakeGit\\cmd"],
    isEditorOpen: () => false,
    ...extra,
  });
}

const readRecord = (path: string): { argv: string[]; cwd: string; path: string } => JSON.parse(readFileSync(path, "utf8"));

describe("detect and findEditor", () => {
  it("detects a Unity project by ProjectVersion.txt", async () => {
    const pack = createUnityPack();
    expect(await pack.detect(unityProject())).toBe(true);
    expect(await pack.detect(temp())).toBe(false);
  });

  it("finds Unity.exe for the project's version in injected roots, in order", async () => {
    const project = unityProject("2022.3.50f1");
    const rootA = temp();
    const rootB = temp();
    write(join(rootB, "2022.3.50f1", "Editor", "Unity.exe"));
    write(join(rootA, "6000.0.1f1", "Editor", "Unity.exe"));
    const pack = createUnityPack({ platform: "win32", editorRoots: [rootA, rootB] });
    expect(await pack.findEditor(project)).toEqual({ path: join(rootB, "2022.3.50f1", "Editor", "Unity.exe"), version: "2022.3.50f1" });

    write(join(rootA, "2022.3.50f1", "Editor", "Unity.exe"));
    expect((await pack.findEditor(project))!.path).toBe(join(rootA, "2022.3.50f1", "Editor", "Unity.exe"));
  });

  it("extra roots are searched after the Hub default", async () => {
    const project = unityProject("1234.5.6f7");
    const extra = temp();
    write(join(extra, "1234.5.6f7", "Editor", "Unity.exe"));
    expect((await createUnityPack({ platform: "win32", extraEditorRoots: [extra] }).findEditor(project))!.version).toBe("1234.5.6f7");
  });

  it("returns null when the editor is missing or the project has no version", async () => {
    const pack = createUnityPack({ platform: "win32", editorRoots: [temp()] });
    expect(await pack.findEditor(unityProject())).toBeNull();
    expect(await pack.findEditor(temp())).toBeNull();
  });

  it("check reports a missing editor", async () => {
    const pack = createUnityPack({ platform: "win32", editorRoots: [temp()], isEditorOpen: () => false });
    expect(await pack.check(unityProject("9.9.9f9"))).toMatchObject({ ok: false, headline: "Unity 9.9.9f9 is not installed" });
  });
});

describe("prepareWorktree", () => {
  it("robocopies Library/ with new-task.ps1's flags", async () => {
    const main = temp();
    const wt = temp();
    mkdirSync(join(main, "Library"));
    const calls: { src: string; dst: string; flags: string[] }[] = [];
    const robocopy: Robocopy = async (src, dst, flags) => (calls.push({ src, dst, flags }), 3);
    const warnings: string[] = [];
    await createUnityPack({ platform: "win32", robocopy, warn: (m) => warnings.push(m) }).prepareWorktree(main, wt);
    expect(calls).toEqual([{ src: join(main, "Library"), dst: join(wt, "Library"), flags: LIBRARY_ROBOCOPY_FLAGS }]);
    expect(LIBRARY_ROBOCOPY_FLAGS.slice(0, 11)).toEqual([
      "/E", "/MT:16", "/R:1", "/W:1", "/XF", "*-lock", "UnityLockfile", "/XD", "ScriptAssemblies", "Bee", "/NFL",
    ]);
    expect(warnings).toEqual([]);
  });

  it("warns (doesn't throw) on robocopy codes of 8 and up", async () => {
    const main = temp();
    mkdirSync(join(main, "Library"));
    const warnings: string[] = [];
    await createUnityPack({ platform: "win32", robocopy: async () => 8, warn: (m) => warnings.push(m) }).prepareWorktree(main, temp());
    expect(warnings).toHaveLength(1);
  });

  it("skips when the main checkout has no Library", async () => {
    let called = false;
    await createUnityPack({ platform: "win32", robocopy: async () => ((called = true), 0) }).prepareWorktree(temp(), temp());
    expect(called).toBe(false);
  });

  const hasRobocopy = process.platform === "win32" && spawnSync("robocopy", ["/?"], { windowsHide: true }).error === undefined;
  it.skipIf(!hasRobocopy)("real robocopy: copies Library, skips locks/ScriptAssemblies/Bee, leaves tracked files alone", async () => {
    const main = temp();
    const wt = temp();
    write(join(main, "Library", "ArtifactDB"), "db");
    write(join(main, "Library", "SourceAssetDB-lock"), "lock");
    write(join(main, "Library", "UnityLockfile"), "lock");
    write(join(main, "Library", "ScriptAssemblies", "Game.dll"), "dll");
    write(join(main, "Library", "Bee", "x.txt"), "bee");
    write(join(main, "Library", "PackageCache", "pkg", "a.txt"), "pkg");
    write(join(wt, "Assets", "Tracked.cs"), "tracked");
    const warnings: string[] = [];
    await createUnityPack({ platform: "win32", warn: (m) => warnings.push(m) }).prepareWorktree(main, wt);
    expect(warnings).toEqual([]);
    expect(readFileSync(join(wt, "Library", "ArtifactDB"), "utf8")).toBe("db");
    expect(readFileSync(join(wt, "Library", "PackageCache", "pkg", "a.txt"), "utf8")).toBe("pkg");
    expect(existsSync(join(wt, "Library", "SourceAssetDB-lock"))).toBe(false);
    expect(existsSync(join(wt, "Library", "UnityLockfile"))).toBe(false);
    expect(existsSync(join(wt, "Library", "ScriptAssemblies"))).toBe(false);
    expect(existsSync(join(wt, "Library", "Bee"))).toBe(false);
    expect(readFileSync(join(wt, "Assets", "Tracked.cs"), "utf8")).toBe("tracked");
  });
});

describe("editor lock", () => {
  let holder: ChildProcess | undefined;
  afterEach(() => {
    holder?.kill();
    holder = undefined;
  });

  it("an unheld (stale) lockfile doesn't count", () => {
    const project = unityProject();
    expect(isEditorOpen(project)).toBe(false);
    write(join(project, "Temp", "UnityLockfile"), "");
    expect(isEditorOpen(project)).toBe(false);
  });

  it.skipIf(process.platform !== "win32")("refuses to check while another process holds Temp/UnityLockfile", async () => {
    const project = unityProject();
    const lock = join(project, "Temp", "UnityLockfile");
    write(lock, "");
    holder = spawn(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", `$f=[IO.File]::Open('${lock}','Open','ReadWrite','None'); 'LOCKED'; Start-Sleep -Seconds 60`],
      { windowsHide: true },
    );
    await new Promise<void>((resolve, reject) => {
      holder!.stdout!.on("data", (d: Buffer) => String(d).includes("LOCKED") && resolve());
      holder!.on("exit", () => reject(new Error("lock holder exited early")));
    });
    expect(isEditorOpen(project)).toBe(true);

    const record = join(temp(), "rec.json");
    const pack = fakePack({ FAKE_UNITY_RECORD: record }, { isEditorOpen: undefined });
    const s = await pack.check(project);
    expect(s).toMatchObject({ ok: false, headline: EDITOR_OPEN_HEADLINE });
    expect((await pack.runTests(project, "edit")).headline).toBe(EDITOR_OPEN_HEADLINE);
    expect(existsSync(record)).toBe(false); // Unity never started
  }, 20_000);
});

describe("check with the fake Unity", () => {
  it("runs a batch compile with the right args, cwd and git on PATH, and reports OK", async () => {
    const project = unityProject();
    const record = join(temp(), "rec.json");
    const s = await fakePack({ FAKE_UNITY_LOG: fixture("compile-ok.txt"), FAKE_UNITY_RECORD: record }).check(project);
    const logPath = join(project, "Logs", "loomwork-check.log");
    expect(s).toEqual({ ok: true, headline: "Compile OK (2 warnings)", errors: [], logPath });
    const rec = readRecord(record);
    expect(rec.argv).toEqual(["-batchmode", "-quit", "-nographics", "-projectPath", project, "-logFile", logPath]);
    expect(samePath(rec.cwd, project)).toBe(true);
    expect(rec.path.startsWith(`C:\\FakeGit\\cmd${delimiter}`)).toBe(true);
  });

  it("reports compile errors", async () => {
    const s = await fakePack({ FAKE_UNITY_LOG: fixture("compile-errors.txt"), FAKE_UNITY_EXIT: "1" }).check(unityProject());
    expect(s.ok).toBe(false);
    expect(s.headline).toBe("3 compile errors");
    expect(s.errors[0]).toEqual({ file: "Assets/Game/Scripts/Player.cs", line: 12, message: "CS0103: The name 'speed' does not exist in the current context" });
  });

  it("reports an unexpected exit with no CS errors", async () => {
    const s = await fakePack({ FAKE_UNITY_LOG: fixture("crash.txt"), FAKE_UNITY_EXIT: "3" }).check(unityProject());
    expect(s).toMatchObject({ ok: false, headline: "Unity exited with code 3 and no compile errors" });
    expect(s.errors.at(-1)!.message).toContain("NullReferenceException");
  });

  it("an abort kills a running Unity and frees the slot", async () => {
    const gate = new UnityGate({ maxConcurrent: 1, freeMemory: () => 64 * 1024 ** 3 });
    const pack = fakePack({ FAKE_UNITY_HANG: "1" }, { gate });
    const ac = new AbortController();
    const p = pack.check(unityProject(), { signal: ac.signal });
    await new Promise((r) => setTimeout(r, 300));
    expect(gate.running).toBe(1);
    ac.abort();
    expect(await p).toMatchObject({ ok: false, headline: "Cancelled" });
    expect(gate.running).toBe(0);
  }, 15_000);

  it("an abort while waiting for a slot never starts Unity", async () => {
    const gate = new UnityGate({ maxConcurrent: 1, freeMemory: () => 64 * 1024 ** 3 });
    const release = await gate.acquire();
    const record = join(temp(), "rec.json");
    const ac = new AbortController();
    const p = fakePack({ FAKE_UNITY_RECORD: record }, { gate }).check(unityProject(), { signal: ac.signal });
    await new Promise((r) => setTimeout(r, 20));
    ac.abort();
    expect(await p).toMatchObject({ ok: false, headline: "Cancelled" });
    expect(existsSync(record)).toBe(false);
    release();
  });

  it("a gate timeout is reported, not thrown", async () => {
    const gate = new UnityGate({ freeMemory: () => 0, timeoutMs: 20, pollMs: 5 });
    expect(await fakePack({}, { gate }).check(unityProject())).toMatchObject({ ok: false, headline: "No free Unity slot" });
  });
});

describe("runTests with the fake Unity", () => {
  it("runs EditMode tests without -quit and parses the results", async () => {
    const project = unityProject();
    const record = join(temp(), "rec.json");
    const s = await fakePack({ FAKE_UNITY_RESULTS: fixture("results-failed.xml"), FAKE_UNITY_EXIT: "2", FAKE_UNITY_RECORD: record }).runTests(
      project,
      "edit",
      { filter: "Game.Tests.ScoreTests" },
    );
    expect(s).toMatchObject({ ok: false, headline: "1 EditMode test failed", tests: { passed: 2, failed: 1, skipped: 1 } });
    expect(s.errors[0].message).toContain("Game.Tests.ScoreTests.Caps(100)");
    const argv = readRecord(record).argv;
    expect(argv).not.toContain("-quit");
    expect(argv).toEqual([
      "-batchmode", "-nographics", "-projectPath", project,
      "-logFile", join(project, "Logs", "loomwork-tests-EditMode.log"),
      "-runTests", "-testPlatform", "EditMode",
      "-testResults", join(project, "Logs", "loomwork-tests-EditMode.xml"),
      "-testFilter", "Game.Tests.ScoreTests",
    ]);
  });

  it("PlayMode pass", async () => {
    const s = await fakePack({ FAKE_UNITY_RESULTS: fixture("results-passed.xml") }).runTests(unityProject(), "play");
    expect(s).toMatchObject({ ok: true, headline: "3 PlayMode tests passed", tests: { passed: 3, failed: 0, skipped: 0 } });
  });

  it("stale results from an earlier run are deleted first", async () => {
    const project = unityProject();
    write(join(project, "Logs", "loomwork-tests-EditMode.xml"), readFileSync(fixture("results-passed.xml"), "utf8"));
    const s = await fakePack({ FAKE_UNITY_LOG: fixture("crash.txt"), FAKE_UNITY_EXIT: "1" }).runTests(project, "edit");
    expect(s).toMatchObject({ ok: false, headline: "No EditMode test results (Unity exit code 1)" });
  });
});

describe("context and MCP", () => {
  it("contextMarkdown and installContext go through the pack", async () => {
    const pack = createUnityPack();
    expect(pack.contextMarkdown()).toContain("Worker contract");
    const dir = unityProject();
    expect((await pack.installContext(dir)).changed).toHaveLength(2);
    expect((await pack.installContext(dir)).changed).toEqual([]);
  });

  it("commanderMcpConfig returns .mcp.json only when it exists and parses", async () => {
    const pack = createUnityPack();
    const dir = unityProject();
    expect(await pack.commanderMcpConfig(dir)).toBeNull();
    writeFileSync(join(dir, ".mcp.json"), "{ not json");
    expect(await pack.commanderMcpConfig(dir)).toBeNull();
    const text = `{"mcpServers":{"unity":{"type":"http","url":"http://127.0.0.1:8080/mcp"}}}\n`;
    writeFileSync(join(dir, ".mcp.json"), text);
    expect(await pack.commanderMcpConfig(dir)).toBe(text);
  });
});

describe("enginePackFor", () => {
  it("returns the Unity pack for Unity projects, else null", async () => {
    expect((await enginePackFor(unityProject()))?.id).toBe("unity");
    expect(await enginePackFor(temp())).toBeNull();
  });
});

describe("hang guard and time limits", () => {
  const roomy = (): UnityGate => new UnityGate({ freeMemory: () => 64 * 1024 ** 3 });

  it("a Unity that logs its quit line and then hangs is closed after the grace; the log decides the result", async () => {
    const project = unityProject();
    const killed: number[] = [];
    const warnings: string[] = [];
    const gate = roomy();
    const pack = fakePack(
      { FAKE_UNITY_LOG: fixture("compile-ok.txt"), FAKE_UNITY_QUIT_HANG: "1", FAKE_UNITY_LOCK: "1" },
      { gate, quitGraceMs: 200, logPollMs: 25, killImportWorkers: async (pid) => void killed.push(pid), warn: (m) => warnings.push(m) },
    );
    const t0 = Date.now();
    const s = await pack.check(project);
    expect(Date.now() - t0).toBeLessThan(8_000);
    expect(s).toMatchObject({ ok: true, headline: "Compile OK (2 warnings)", note: "Unity finished but didn't close; Loomwork closed it." });
    expect(warnings).toContain("Unity finished but didn't close; Loomwork closed it.");
    expect(killed).toHaveLength(1);
    expect(typeof killed[0]).toBe("number");
    expect(existsSync(join(project, "Temp", "UnityLockfile"))).toBe(false);
    expect(gate.running).toBe(0);
  }, 15_000);

  it("tests use the results XML after a hang, not the exit code", async () => {
    const s = await fakePack(
      { FAKE_UNITY_RESULTS: fixture("results-passed.xml"), FAKE_UNITY_QUIT_HANG: "1" },
      { quitGraceMs: 100, logPollMs: 25, killImportWorkers: async () => {}, warn: () => {} },
    ).runTests(unityProject(), "play");
    expect(s).toMatchObject({ ok: true, headline: "3 PlayMode tests passed", note: "Unity finished but didn't close; Loomwork closed it." });
  }, 15_000);

  it("a Unity that never writes anything times out with a plain reason", async () => {
    const project = unityProject();
    const kinds: string[] = [];
    const killed: number[] = [];
    const s = await fakePack(
      { FAKE_UNITY_HANG: "1", FAKE_UNITY_LOCK: "1" },
      {
        logPollMs: 25,
        timeoutMs: (kind) => (kinds.push(kind), 400),
        killImportWorkers: async (pid) => void killed.push(pid),
      },
    ).check(project);
    expect(kinds).toEqual(["compile"]);
    expect(s).toMatchObject({ ok: false, headline: "Unity took too long" });
    expect(s.errors[0].message).toBe("Unity didn't finish the compile check within 1 second, so Loomwork stopped it.");
    expect(killed).toHaveLength(1);
    expect(existsSync(join(project, "Temp", "UnityLockfile"))).toBe(false);
  }, 15_000);

  it("each run kind has its own default limit", async () => {
    const { DEFAULT_TIMEOUT_MINUTES, timeoutSettingKey } = await import("./guard");
    expect(DEFAULT_TIMEOUT_MINUTES).toEqual({ compile: 20, tests: 45, build: 60 });
    expect(timeoutSettingKey("tests")).toBe("unity.timeoutMinutes.tests");
  });

  it("a cancel cleans up import workers and removes the leftover lockfile", async () => {
    const project = unityProject();
    const killed: number[] = [];
    const ac = new AbortController();
    const p = fakePack({ FAKE_UNITY_HANG: "1", FAKE_UNITY_LOCK: "1" }, { killImportWorkers: async (pid) => void killed.push(pid) }).check(project, {
      signal: ac.signal,
    });
    const lock = join(project, "Temp", "UnityLockfile");
    for (let i = 0; i < 100 && !existsSync(lock); i++) await new Promise((r) => setTimeout(r, 50));
    expect(existsSync(lock)).toBe(true);
    ac.abort();
    expect(await p).toMatchObject({ ok: false, headline: "Cancelled" });
    expect(killed).toHaveLength(1);
    expect(existsSync(lock)).toBe(false);
  }, 15_000);

  it("an old log with a quit line doesn't end a new run early", async () => {
    const project = unityProject();
    write(join(project, "Logs", "loomwork-check.log"), "Exiting batchmode successfully now!\n");
    const s = await fakePack({ FAKE_UNITY_LOG: fixture("compile-ok.txt") }, { quitGraceMs: 0, logPollMs: 5 }).check(project);
    // toMatchObject: with a 0 ms grace the fake may be closed right after its own quit line, adding a harmless `note`. A stale log would give the wrong headline.
    expect(s).toMatchObject({ ok: true, headline: "Compile OK (2 warnings)", errors: [], logPath: join(project, "Logs", "loomwork-check.log") });
  });
});
