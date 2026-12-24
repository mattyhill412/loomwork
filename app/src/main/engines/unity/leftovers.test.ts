// project-contract (v0.9.6): old-name files 0.9.5 left in a project are recognised and cleaned up; new ones use loomwork-.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUILD_METHOD, BUILD_SCRIPT, BUILD_SCRIPT_PATH, writeBuildScript } from "./buildPlayer";
import { EXPORT_METHOD, EXPORT_SCRIPT, EXPORT_SCRIPT_PATH, writeExportScript } from "./assetExport";
import { discoverRootNamespace } from "./quickTests";
import { LEGACY_EDITOR_SCRIPTS, LEGACY_LOG_PREFIX, LOG_PREFIX, removeLeftoverScript, UNITY_LOG_NAME } from "./leftovers";

const temp = (): string => mkdtempSync(join(tmpdir(), "loomwork-leftovers-"));
const project = (): string => {
  const p = temp();
  mkdirSync(join(p, "Assets", "Editor"), { recursive: true });
  return p;
};

describe("new names", () => {
  it("the generated editor scripts are LoomworkAssetExport and LoomworkBuild", () => {
    expect(EXPORT_SCRIPT_PATH).toBe(join("Assets", "Editor", "LoomworkAssetExport.cs"));
    expect(BUILD_SCRIPT_PATH).toBe(join("Assets", "Editor", "LoomworkBuild.cs"));
    expect(EXPORT_METHOD).toBe("Loomwork.LoomworkAssetExport.Run");
    expect(BUILD_METHOD).toBe("Loomwork.LoomworkBuild.Run");
    for (const s of [EXPORT_SCRIPT, BUILD_SCRIPT]) {
      expect(s.startsWith("// Written by Loomwork")).toBe(true);
      // The only old name left is the provider fallback in the export script.
      expect(s.replace(/"GreenlightAssets"|GreenlightAssets\(\)/g, "")).not.toMatch(/greenlight/i);
    }
  });

  it("logs are written loomwork-, and both names are read", () => {
    expect(LOG_PREFIX).toBe("loomwork-");
    expect(LEGACY_LOG_PREFIX).toBe("greenlight-");
    for (const n of ["loomwork-check.log", "greenlight-check.log", "Greenlight-tests-PlayMode.log", "loomwork-build.log"]) expect(UNITY_LOG_NAME.test(n)).toBe(true);
    for (const n of ["loomwork-tests-PlayMode.xml", "Editor.log", "other-check.log"]) expect(UNITY_LOG_NAME.test(n)).toBe(false);
  });
});

describe("leftover 0.9.5 editor scripts", () => {
  it("are removed (with their .meta) before the next build or export writes its own", async () => {
    for (const [kind, write] of [["build", writeBuildScript], ["export", writeExportScript]] as const) {
      const p = project();
      const old = join(p, LEGACY_EDITOR_SCRIPTS[kind].path);
      writeFileSync(old, `${LEGACY_EDITOR_SCRIPTS[kind].header}, and deleted afterwards. Safe to delete.\n// ...\n`);
      writeFileSync(`${old}.meta`, "guid: 1");
      const cleanup = await write(p);
      expect(existsSync(old)).toBe(false);
      expect(existsSync(`${old}.meta`)).toBe(false);
      await cleanup();
    }
  });

  it("a file at the old path that isn't ours stays", async () => {
    const p = project();
    const old = join(p, LEGACY_EDITOR_SCRIPTS.build.path);
    writeFileSync(old, "// my own build script\n");
    expect(await removeLeftoverScript(p, LEGACY_EDITOR_SCRIPTS.build)).toBe(false);
    expect(readFileSync(old, "utf8")).toBe("// my own build script\n");
    expect(await removeLeftoverScript(temp(), LEGACY_EDITOR_SCRIPTS.export)).toBe(false);
  });
});

describe("old results files", () => {
  it("quick tests still read the root namespace from 0.9.5's greenlight-tests-PlayMode.xml, preferring the new one", async () => {
    const p = temp();
    mkdirSync(join(p, "Logs"));
    writeFileSync(join(p, "Logs", "greenlight-tests-PlayMode.xml"), '<test-run><test-case fullname="Old.Tests.A.B" /></test-run>');
    expect(await discoverRootNamespace(p)).toBe("Old");
    writeFileSync(join(p, "Logs", "loomwork-tests-PlayMode.xml"), '<test-run><test-case fullname="New.Tests.A.B" /></test-run>');
    expect(await discoverRootNamespace(p)).toBe("New");
  });
});
