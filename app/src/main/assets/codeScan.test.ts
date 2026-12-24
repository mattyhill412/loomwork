// The scan that estimates which models a game builds in code. Small made-up C# in several styles; no Unity.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { blankDirectives, blankNonCode, featureFolder, findModelBuilders, missingModels, roundAbout, scanModelCode, type CodeFileInput } from "./codeScan";

const file = (path: string, text: string, editor = false): CodeFileInput => ({ path: `Assets/${path}`, text, editor });
const found = (...files: CodeFileInput[]): string[] => findModelBuilders(files).builders.map((b) => b.symbol).sort();

const KIT = file(
  "_Project/Scripts/Core/MeshKit.cs",
  `namespace Game { public static class MeshKit {
    public static GameObject Box(Transform parent, Vector3 size) { var go = GameObject.CreatePrimitive(PrimitiveType.Cube); return go; }
    public static Mesh Cone(int sides) { var m = new Mesh(); return m; }
  } }`,
);

describe("reading C#", () => {
  it("blanks comments, strings and chars but keeps offsets and lines", () => {
    const src = 'a /* new Mesh */ "x\\"y" @"c:\\" \'"\' $@"q""r" b // tail\n"""raw "q" text""" c';
    const out = blankNonCode(src);
    expect(out).toHaveLength(src.length);
    expect(out.replace(/\s+/g, " ").trim()).toBe("a @ $@ b c");
    expect(out.indexOf("\n")).toBe(src.indexOf("\n"));
  });

  it("drops editor-only blocks when asked", () => {
    const src = "#if UNITY_EDITOR\nedit\n#else\nplay\n#endif\n#if DEBUG\ndebug\n#endif";
    expect(blankDirectives(src, true).split(/\s+/).filter(Boolean)).toEqual(["play", "debug"]);
    expect(blankDirectives(src, false).split(/\s+/).filter(Boolean)).toEqual(["edit", "play", "debug"]);
  });
});

describe("finding builders", () => {
  it("static builders: one model each, with their parts and shared helpers left out", () => {
    const frog = file(
      "_Project/Scripts/Enemies/FrogBuilder.cs",
      `public static class FrogBuilder {
        public static GameObject Build(bool boss) {
          var root = new GameObject("Frog");
          BuildLeg(root.transform); BuildLeg(root.transform);
          MeshKit.Box(root.transform, Vector3.one);
          return root;
        }
        static GameObject BuildLeg(Transform parent) { return MeshKit.Box(parent, Vector3.one); }
      }`,
    );
    const r = findModelBuilders([KIT, frog]);
    expect(r.builders).toEqual([
      { name: "Frog", symbol: "FrogBuilder.Build", path: "Assets/_Project/Scripts/Enemies/FrogBuilder.cs", line: 2, models: 1, area: "Enemies", inProvider: false },
    ]);
    expect(r.hasProvider).toBe(false);
  });

  it("a factory that only picks a builder isn't a model; the ones it picks are", () => {
    const factory = file(
      "Scripts/Enemies/EnemyFactory.cs",
      `public class EnemyFactory {
        public static GameObject Create(EnemyKind kind) => kind switch { EnemyKind.Crab => BuildCrab(), EnemyKind.Snail => BuildSnail(), _ => null };
        static GameObject BuildCrab() { var go = GameObject.CreatePrimitive(PrimitiveType.Cube); return go; }
        static GameObject BuildSnail() { var go = GameObject.CreatePrimitive(PrimitiveType.Sphere); return go; }
      }
      public enum EnemyKind { Crab, Snail }`,
    );
    expect(found(factory)).toEqual(["EnemyFactory.BuildCrab", "EnemyFactory.BuildSnail"]);
  });

  it("a builder that switches on an enum stands for one model per value it handles", () => {
    const swords = file(
      "Scripts/Weapons/SwordModels.cs",
      `public enum SwordKind { Short, [Obsolete] Long = 4, Rusty, Unused }
      static class SwordModels {
        internal static GameObject Make(SwordKind kind) {
          var go = new GameObject(); go.AddComponent<MeshFilter>().sharedMesh = Blade(kind == SwordKind.Long ? 2f : 1f);
          if (kind == SwordKind.Rusty || kind == SwordKind.Short) Rust(go);
          return go;
        }
        static Mesh Blade(float l) { Mesh m = new(); return m; }
      }`,
    );
    const r = findModelBuilders([swords]);
    expect(r.builders).toMatchObject([{ name: "Sword", symbol: "SwordModels.Make", models: 3, area: "Weapons" }]);
  });

  it("returns of rig and parts types, generics, attributes and nested types", () => {
    const rig = file(
      "Scripts/Characters/Hero.cs",
      `namespace Game.Characters {
        public sealed class HeroRig { public Transform Hand; }
        public static class Hero {
          [Pure] public static HeroRig BuildHero<T>(T look, (int a, int b) size) where T : ILook {
            var body = GameObject.CreatePrimitive(PrimitiveType.Capsule); return new HeroRig();
          }
          static class Inner { public static Transform CreateShield() { var g = new GameObject("s", typeof(MeshFilter)); return g.transform; } }
        }
      }`,
    );
    expect(found(rig)).toEqual(["Hero.BuildHero", "Inner.CreateShield"]);
  });

  it("a component that builds its own meshes counts once, private helpers included", () => {
    const crab = file(
      "Scripts/Enemies/Crab.cs",
      `public class Crab : MonoBehaviour {
        void Awake() { BuildShell(); BuildClaw(); gameObject.AddComponent<MeshFilter>(); }
        GameObject BuildShell() { return GameObject.CreatePrimitive(PrimitiveType.Sphere); }
        GameObject BuildClaw() { return GameObject.CreatePrimitive(PrimitiveType.Cube); }
      }`,
    );
    const lamp = file("Scripts/Props/Lamp.cs", `class Lamp : MonoBehaviour { private void Start() { var m = new Mesh(); } void Update() { } }`);
    expect(found(crab, lamp)).toEqual(["Crab", "Lamp"]);
  });

  it("ignores lookups, prefab spawns, effects, UI, commented-out code and strings", () => {
    const other = file(
      "Scripts/World/World.cs",
      `static class World {
        static GameObject FindPlayer() { return GameObject.Find("new Mesh()"); }
        static GameObject SpawnCoin(GameObject prefab) { return Object.Instantiate(prefab); }
        // static GameObject BuildOld() { return GameObject.CreatePrimitive(0); }
        static Transform Root() { if (x) { return a; } return b; }
      }`,
    );
    const fx = file("Scripts/Effects/Splash.cs", "static class Splash { public static GameObject Build() { return GameObject.CreatePrimitive(0); } }");
    const ui = file("Scripts/World/HudArrow.cs", "static class HudArrow { public static GameObject Build() { return GameObject.CreatePrimitive(0); } }");
    expect(found(other, fx, ui, KIT)).toEqual([]);
  });
});

describe("comparing with providers and exports", () => {
  const make = (name: string): string => `public static class ${name}Builder { public static GameObject Build() { return Wrap(GameObject.CreatePrimitive(0)); } }`;
  const enemies = [file("Scripts/Enemies/Frog.cs", make("Frog")), file("Scripts/Enemies/Newt.cs", make("Newt")), file("Scripts/Props/Barrel.cs", make("Barrel"))];

  it("a provider's builders are covered, through helper files too; the rest is missing", () => {
    const provider = file("Editor/Models.cs", `static class Models { public static IEnumerable<X> LoomworkAssets() { foreach (var x in EnemyList.All()) yield return x; } }`, true);
    const list = file("Editor/EnemyList.cs", `static class EnemyList { public static IEnumerable<X> All() { yield return new X("Enemies/Frog", () => FrogBuilder.Build()); } }`, true);
    const scan = findModelBuilders([...enemies, provider, list]);
    expect(scan.hasProvider).toBe(true);
    const { missing, aboutMissing } = missingModels(scan, []);
    expect(missing.map((g) => [g.area, g.builders.map((b) => b.name)])).toEqual([["Enemies", ["Newt"]], ["Props", ["Barrel"]]]);
    expect(aboutMissing).toBe(2);
  });

  it("finds old and #if UNITY_EDITOR providers", () => {
    const old = file("Scripts/Enemies/Old.cs", `static class Old {\n#if UNITY_EDITOR\n public static IEnumerable<X> GreenlightAssets() { yield return new X("a", NewtBuilder.Build()); }\n#endif\n}`);
    const scan = findModelBuilders([...enemies, old]);
    expect(scan.hasProvider).toBe(true);
    expect(scan.builders.filter((b) => b.inProvider).map((b) => b.name)).toEqual(["Newt"]);
  });

  it("matches exported models by whole words", () => {
    const { missing } = missingModels(findModelBuilders(enemies), ["Frog Boss", "barrels"]);
    expect(missing.flatMap((g) => g.builders.map((b) => b.name))).toEqual(["Newt", "Barrel"]);
  });

  it("rounds bigger estimates and names feature folders", () => {
    expect([0, 7, 12, 48, 104, 137].map(roundAbout)).toEqual([0, 7, 10, 50, 100, 140]);
    expect(featureFolder("Assets/_Project/Scripts/enemy_ships/A.cs")).toBe("Enemy Ships");
    expect(featureFolder("Assets/Scripts/A.cs")).toBe("Other");
  });
});

describe("scanModelCode", () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true, maxRetries: 5 })));

  it("reads Assets, skips tests, plugins and hidden folders, and stops at its limit", async () => {
    const root = mkdtempSync(join(tmpdir(), "loomwork-codescan-"));
    dirs.push(root);
    const put = (rel: string, name: string): void => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), `static class ${name}Builder { public static GameObject Build() { return GameObject.CreatePrimitive(0); } }`);
    };
    put("Assets/Scripts/Enemies/Frog.cs", "Frog");
    put("Assets/Scripts/Enemies/Editor/Tool.cs", "Tool");
    put("Assets/Tests/PlayMode/Fake.cs", "Fake");
    put("Assets/Game.Tests/Fake2.cs", "Faker");
    put("Assets/Scripts/FrogTests.cs", "Test");
    put("Assets/Plugins/Lib.cs", "Lib");
    put("Assets/Old~/Old.cs", "Old");
    put("Library/Cache.cs", "Cache");
    const scan = await scanModelCode(root);
    expect(scan.builders.map((b) => b.path)).toEqual(["Assets/Scripts/Enemies/Frog.cs"]);
    expect(scan.truncated).toBe(false);
    expect((await scanModelCode(root, 1)).truncated).toBe(true);
    expect((await scanModelCode(join(root, "nope"))).builders).toEqual([]);
  });

  it("stays quick on a large project", () => {
    const body = Array.from({ length: 40 }, (_, i) => `  void Step${i}(int a) { if (a > ${i}) { Foo(a, "x"); } }`).join("\n");
    const files = Array.from({ length: 1500 }, (_, i) =>
      file(`Scripts/Area${i % 20}/T${i}.cs`, `public class T${i}Builder {\n public static GameObject Build() { return GameObject.CreatePrimitive(0); }\n${body}\n}`),
    );
    const t0 = Date.now();
    expect(findModelBuilders(files).builders).toHaveLength(1500);
    expect(Date.now() - t0).toBeLessThan(10_000);
  });
});
