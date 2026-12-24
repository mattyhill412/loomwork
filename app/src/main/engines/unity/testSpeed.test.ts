// test-speed: Quick's feature mapping and filter, -testCategory, results durations, and the gate's free slots.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createUnityPack } from "./index";
import { UnityGate } from "./gate";
import { parseNUnitXml, slowestTests, summarizeTests } from "./parse";
import { ALL_BUT_SLOW, discoverRootNamespace, featureOf, NOT_SLOW_CATEGORY, quickScopeFor, rootFromAsmdef, rootFromResults } from "./quickTests";

const fixture = (name: string): string => join(__dirname, "fixtures", name);
const temp = (): string => mkdtempSync(join(tmpdir(), "loomwork-testspeed-"));
const write = (path: string, text = "x"): void => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};

describe("featureOf", () => {
  it("takes the folder after Scripts/ or Tests/<mode>/", () => {
    expect(featureOf("Assets/_Project/Scripts/Allies/Frog.cs")).toBe("Allies");
    expect(featureOf("Assets/_Project/Scripts/Farm/Soil/Till.cs")).toBe("Farm");
    expect(featureOf("Assets/_Project/Tests/PlayMode/Enemies/CrabTests.cs")).toBe("Enemies");
    expect(featureOf("Assets/_Project/Tests/EditMode/Waves/WaveTests.cs.meta")).toBe("Waves");
    expect(featureOf("Assets\\_Project\\Scripts\\Hub\\Greenhouse.cs")).toBe("Hub");
  });

  it("shared and core folders, asmdefs, Packages and ProjectSettings have no feature", () => {
    expect(featureOf("Assets/_Project/Scripts/Core/Save.cs")).toBeNull();
    expect(featureOf("Assets/_Project/Scripts/Editor/Tools.cs")).toBeNull();
    expect(featureOf("Assets/_Project/Scripts/Allies/Allies.asmdef")).toBeNull();
    expect(featureOf("Assets/_Project/Scripts/PocketOrchard.Runtime.asmdef")).toBeNull();
    expect(featureOf("Assets/_Project/Scripts/AssemblyInfo.cs")).toBeNull(); // directly in Scripts/
    expect(featureOf("Packages/manifest.json")).toBeNull();
    expect(featureOf("ProjectSettings/ProjectSettings.asset")).toBeNull();
  });

  it("scenes, prefabs and assets with no feature folder have no feature", () => {
    expect(featureOf("Assets/_Project/Scenes/Level1.unity")).toBeNull();
    expect(featureOf("Assets/_Project/Prefabs/Frog.prefab")).toBeNull();
    expect(featureOf("Assets/_Project/Art/frog.png.meta")).toBeNull();
    expect(featureOf("README.md")).toBeNull();
  });
});

describe("quickScopeFor", () => {
  it("builds an anchored namespace regex for the touched features, minus Slow", () => {
    const q = quickScopeFor("PocketOrchard", [
      "Assets/_Project/Scripts/Enemies/Crab.cs",
      "Assets/_Project/Tests/PlayMode/Allies/FrogTests.cs",
      "Assets/_Project/Scripts/Enemies/Crab.cs.meta",
    ]);
    expect(q).toEqual({
      filter: "^PocketOrchard\\.Tests\\.(Allies|Enemies)\\.",
      category: "!^Slow$",
      scope: "Allies and Enemies tests, except Slow ones",
      skipped: "Slow tests and other features",
      features: ["Allies", "Enemies"],
    });
    const re = new RegExp(q.filter!);
    expect(re.test("PocketOrchard.Tests.Allies.FrogTests.Hops")).toBe(true);
    expect(re.test("PocketOrchard.Tests.Enemies.Crab.Pinches")).toBe(true);
    expect(re.test("PocketOrchard.Tests.AlliesExtra.X")).toBe(false);
    expect(re.test("PocketOrchard.Tests.Farm.Soil.Tills")).toBe(false);
    expect(re.test("Other.PocketOrchard.Tests.Allies.X")).toBe(false);
  });

  it("escapes regex characters in the root namespace", () => {
    expect(quickScopeFor("My.Game", ["Assets/Scripts/UI/Hud.cs"]).filter).toBe("^My\\.Game\\.Tests\\.(UI)\\.");
  });

  it("falls back to every PlayMode test minus Slow for core, non-script assets, or an unknown root namespace", () => {
    expect(quickScopeFor("PocketOrchard", ["Assets/_Project/Scripts/Allies/Frog.cs", "Assets/_Project/Scripts/Core/Save.cs"])).toEqual(ALL_BUT_SLOW);
    expect(quickScopeFor("PocketOrchard", ["Assets/_Project/Scenes/Level1.unity"])).toEqual(ALL_BUT_SLOW);
    expect(quickScopeFor("PocketOrchard", ["Packages/manifest.json"])).toEqual(ALL_BUT_SLOW);
    expect(quickScopeFor(null, ["Assets/_Project/Scripts/Allies/Frog.cs"])).toEqual(ALL_BUT_SLOW);
    expect(quickScopeFor("PocketOrchard", [])).toEqual(ALL_BUT_SLOW);
    expect(ALL_BUT_SLOW.filter).toBeUndefined();
    expect(ALL_BUT_SLOW.category).toBe(NOT_SLOW_CATEGORY);
  });
});

describe("discoverRootNamespace", () => {
  it("reads the PlayMode test assembly's rootNamespace (not hard-coded)", async () => {
    const dir = temp();
    write(join(dir, "Assets", "_Project", "Tests", "EditMode", "Frog.Tests.EditMode.asmdef"), JSON.stringify({ name: "Other.Tests.EditMode" }));
    write(join(dir, "Assets", "_Project", "Tests", "PlayMode", "Frog.Tests.PlayMode.asmdef"), JSON.stringify({ name: "Frog.Tests.PlayMode", rootNamespace: "FrogGame.Tests" }));
    expect(await discoverRootNamespace(dir)).toBe("FrogGame");
  });

  it("falls back to the assembly name, then the last PlayMode results", async () => {
    expect(rootFromAsmdef({ name: "PocketOrchard.Tests.PlayMode" })).toBe("PocketOrchard");
    expect(rootFromAsmdef({ name: "PlayTests" })).toBeNull();
    const dir = temp();
    write(join(dir, "Assets", "Tests", "PlayTests.asmdef"), JSON.stringify({ name: "PlayTests" }));
    write(join(dir, "Logs", "loomwork-tests-PlayMode.xml"), '<test-run><test-case fullname="Swamp.Tests.Frogs.Hop" /></test-run>');
    expect(await discoverRootNamespace(dir)).toBe("Swamp");
    expect(rootFromResults('<test-case fullname="NoNamespace" />')).toBeNull();
  });

  it("is null for an unknown root namespace", async () => {
    expect(await discoverRootNamespace(temp())).toBeNull();
  });
});

describe("Unity pack test-speed hooks", () => {
  it("passes -testCategory with -testFilter, and Quick maps changed files through the pack", async () => {
    const project = temp();
    write(join(project, "ProjectSettings", "ProjectVersion.txt"), "m_EditorVersion: 6000.0.23f1\n");
    write(join(project, "Assets", "Tests", "PlayMode", "G.Tests.PlayMode.asmdef"), JSON.stringify({ name: "G.Tests.PlayMode", rootNamespace: "G.Tests" }));
    const record = join(temp(), "rec.json");
    const pack = createUnityPack({
      platform: "win32",
      unityCommand: { path: process.execPath, prefixArgs: [fixture("fake-unity.mjs")], env: { FAKE_UNITY_RESULTS: fixture("results-passed.xml"), FAKE_UNITY_RECORD: record } },
      gate: new UnityGate({ freeMemory: () => 64 * 1024 ** 3 }),
      gitDirs: [],
      isEditorOpen: () => false,
    });
    expect(pack.testLevels?.()).toEqual(["full", "quick", "minimal"]);
    const q = await pack.quickTestFilter!(project, ["Assets/Scripts/Frogs/Frog.cs"]);
    expect(q).toMatchObject({ filter: "^G\\.Tests\\.(Frogs)\\.", category: "!^Slow$" });
    await pack.runTests(project, "play", { filter: q!.filter, category: q!.category });
    const argv: string[] = JSON.parse(readFileSync(record, "utf8")).argv;
    expect(argv.slice(-4)).toEqual(["-testFilter", "^G\\.Tests\\.(Frogs)\\.", "-testCategory", "!^Slow$"]);
  }, 20_000);

  it("reports free test slots from the gate: both slots and RAM for each run", async () => {
    const GB = 1024 ** 3;
    let free = 20 * GB;
    const gate = new UnityGate({ maxConcurrent: 2, minFreeBytes: 6 * GB, freeMemory: () => free });
    expect(gate.freeSlots()).toBe(2);
    free = 8 * GB; // room for one run only
    expect(gate.freeSlots()).toBe(1);
    free = 20 * GB;
    const release = await gate.acquire();
    expect(gate.freeSlots()).toBe(1);
    release();
    expect(createUnityPack({ platform: "win32", gate: new UnityGate({ maxConcurrent: 1, freeMemory: () => 64 * GB }) }).parallelTestSlots!()).toBe(1);
  });
});

const RESULTS = `<?xml version="1.0" encoding="utf-8"?>
<test-run id="2" testcasecount="4" result="Passed" total="4" passed="4" failed="0" inconclusive="0" skipped="0" duration="12.75">
  <test-suite type="Assembly" name="G.Tests.PlayMode.dll">
    <test-case id="1" name="Fast" fullname="G.Tests.Frogs.Fast" result="Passed" duration="0.120" />
    <test-case id="2" name="Slowest" fullname="G.Tests.Frogs.Slowest" result="Passed" duration="7.5" />
    <test-case id="3" name="Mid" fullname="G.Tests.Crabs.Mid" result="Passed" duration="2.25"></test-case>
    <test-case id="4" name="NoTime" fullname="G.Tests.Crabs.NoTime" result="Passed" />
  </test-suite>
</test-run>`;

describe("results durations", () => {
  it("parses every test's duration and the run's", () => {
    const r = parseNUnitXml(RESULTS)!;
    expect(r.durationSec).toBe(12.75);
    expect(r.cases).toEqual([
      { name: "G.Tests.Frogs.Fast", seconds: 0.12 },
      { name: "G.Tests.Frogs.Slowest", seconds: 7.5 },
      { name: "G.Tests.Crabs.Mid", seconds: 2.25 },
      { name: "G.Tests.Crabs.NoTime", seconds: 0 },
    ]);
    const s = summarizeTests("play", "", RESULTS, 0);
    expect(s.durationSec).toBe(12.75);
    expect(s.durations).toHaveLength(4);
  });

  it("lists the slowest tests, slowest first", () => {
    const r = parseNUnitXml(RESULTS)!;
    expect(slowestTests(r.cases, 2)).toEqual([
      { name: "G.Tests.Frogs.Slowest", seconds: 7.5 },
      { name: "G.Tests.Crabs.Mid", seconds: 2.25 },
    ]);
    const many = Array.from({ length: 30 }, (_, i) => ({ name: `T${String(i).padStart(2, "0")}`, seconds: i / 10 }));
    const top = slowestTests(many);
    expect(top).toHaveLength(10);
    expect(top[0]).toEqual({ name: "T29", seconds: 2.9 });
    expect(top[9]).toEqual({ name: "T20", seconds: 2 });
  });
});
