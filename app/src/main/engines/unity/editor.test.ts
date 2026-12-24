import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_EDITOR_ROOTS, findUnityEditor, readHubEditors } from "./editor";

const VERSION = "6000.0.32f1";
let root: string;
let appData: string;
let project: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gl-editor-"));
  appData = join(root, "AppData");
  mkdirSync(join(appData, "UnityHub"), { recursive: true });
  project = join(root, "Game");
  mkdirSync(join(project, "ProjectSettings"), { recursive: true });
  writeFileSync(join(project, "ProjectSettings", "ProjectVersion.txt"), `m_EditorVersion: ${VERSION}\n`);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const hubFile = (name: string, json: unknown, raw = false): void =>
  writeFileSync(join(appData, "UnityHub", name), raw ? String(json) : JSON.stringify(json));

function fakeExe(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const exe = join(dir, "Unity.exe");
  writeFileSync(exe, "");
  return exe;
}

describe("readHubEditors", () => {
  it("reads the custom install folder and both editors files", async () => {
    hubFile("secondaryInstallPath.json", "E:\\Unity\\Editors");
    hubFile("editors-v2.json", { schema_version: "v2", data: [{ version: "2022.3.1f1", location: ["F:\\U\\Editor\\Unity.exe"], manual: true }] });
    hubFile("editors.json", { "2021.3.0f1": { version: "2021.3.0f1", location: ["G:\\Old\\Editor"], manual: true } });
    expect(await readHubEditors(appData)).toEqual({
      roots: ["E:\\Unity\\Editors"],
      editors: [
        { version: "2022.3.1f1", path: "F:\\U\\Editor\\Unity.exe" },
        { version: "2021.3.0f1", path: "G:\\Old\\Editor" },
      ],
    });
  });

  it("skips missing, empty and broken files", async () => {
    expect(await readHubEditors(appData)).toEqual({ roots: [], editors: [] });
    hubFile("secondaryInstallPath.json", "");
    hubFile("editors-v2.json", "{not json", true);
    expect(await readHubEditors(appData)).toEqual({ roots: [], editors: [] });
    expect(await readHubEditors(undefined)).toEqual({ roots: [], editors: [] });
  });
});

describe("findUnityEditor with Unity Hub settings", () => {
  it("finds an editor in Hub's custom install folder", async () => {
    const custom = join(root, "Editors");
    const exe = fakeExe(join(custom, VERSION, "Editor"));
    hubFile("secondaryInstallPath.json", custom);
    expect(await findUnityEditor(project, DEFAULT_EDITOR_ROOTS, appData)).toEqual({ path: exe, version: VERSION });
  });

  it("finds an editor Hub lists by location, as the exe or its folder", async () => {
    const exe = fakeExe(join(root, "Somewhere", "Editor"));
    hubFile("editors-v2.json", { data: [{ version: VERSION, location: [exe] }] });
    expect(await findUnityEditor(project, DEFAULT_EDITOR_ROOTS, appData)).toEqual({ path: exe, version: VERSION });
    hubFile("editors-v2.json", { data: [] });
    hubFile("editors.json", { [VERSION]: { version: VERSION, location: [join(root, "Somewhere", "Editor")] } });
    expect(await findUnityEditor(project, DEFAULT_EDITOR_ROOTS, appData)).toEqual({ path: exe, version: VERSION });
  });

  it("ignores Hub entries for other versions or missing files, and explicit roots skip Hub", async () => {
    const custom = join(root, "Editors");
    fakeExe(join(custom, VERSION, "Editor"));
    hubFile("editors-v2.json", { data: [{ version: "1.0.0f1", location: [fakeExe(join(root, "Other"))] }, { version: VERSION, location: [join(root, "gone", "Unity.exe")] }] });
    expect(await findUnityEditor(project, DEFAULT_EDITOR_ROOTS, appData)).toBeNull();
    hubFile("secondaryInstallPath.json", custom);
    expect(await findUnityEditor(project, [join(root, "elsewhere")], appData)).toBeNull();
  });
});
