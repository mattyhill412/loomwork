import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { projectFolderName, validateNewProject } from "@shared/wave12";
import { compareUnityVersions, EMPTY_TEMPLATE, listInstalledEditors, listTemplates, orderEditors, templateLabel, templatesDir } from "./editors";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gl-editors-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const fakeEditor = (root: string, version: string): string => {
  const exe = join(root, version, "Editor", "Unity.exe");
  mkdirSync(join(root, version, "Editor"), { recursive: true });
  writeFileSync(exe, "");
  return exe;
};

describe("editors", () => {
  it("compares Unity versions", () => {
    expect(compareUnityVersions("6000.2.1f1", "6000.10.0f1")).toBeLessThan(0);
    expect(compareUnityVersions("6000.0.1f1", "6000.0.1b9")).toBeGreaterThan(0);
    expect(compareUnityVersions("2022.3.5f1", "2022.3.5f1")).toBe(0);
  });

  it("finds editors in Hub's list and the editor folders, one per version", async () => {
    const root = join(dir, "Editor");
    const a = fakeEditor(root, "6000.2.1f1");
    fakeEditor(root, "2022.3.5f1");
    mkdirSync(join(root, "broken"), { recursive: true });
    const custom = fakeEditor(join(dir, "Custom"), "6000.3.0f1");
    const appData = join(dir, "AppData");
    mkdirSync(join(appData, "UnityHub"), { recursive: true });
    writeFileSync(
      join(appData, "UnityHub", "editors-v2.json"),
      JSON.stringify({ data: [{ version: "6000.3.0f1", location: [custom] }, { version: "6000.2.1f1", location: [a] }] }),
    );
    const found = await listInstalledEditors([root], appData);
    expect(found.map((e) => e.version).sort()).toEqual(["2022.3.5f1", "6000.2.1f1", "6000.3.0f1"]);
    expect(found.find((e) => e.version === "6000.3.0f1")!.path).toBe(custom);
  });

  it("finds nothing when no editor is installed", async () => {
    expect(await listInstalledEditors([join(dir, "nope")], join(dir, "nope"))).toEqual([]);
  });

  it("puts the version your projects use first, else the newest 6000.x", () => {
    const eds = ["2022.3.5f1", "6000.2.1f1", "6000.3.0f1", "2023.2.0f1"].map((version) => ({ version, path: version }));
    expect(orderEditors(eds, []).map((e) => e.version)).toEqual(["6000.3.0f1", "6000.2.1f1", "2023.2.0f1", "2022.3.5f1"]);
    expect(orderEditors(eds, ["6000.2.1f1", null]).map((e) => e.version)[0]).toBe("6000.2.1f1");
    expect(orderEditors(eds, ["9999.0.0f1"]).map((e) => e.version)[0]).toBe("6000.3.0f1");
  });
});

describe("templates", () => {
  it("names Hub's template files", () => {
    expect(templateLabel("com.unity.template.urp-blank-17.2.6.tgz")).toBe("3D (URP)");
    expect(templateLabel("com.unity.template.2d-cross-platform-2d-7.0.0.tgz")).toBe("2D");
    expect(templateLabel("com.unity.template.3d-9.0.1.tgz")).toBe("3D (Built-in)");
    expect(templateLabel("com.unity.template.hdrp-blank-17.0.0.tgz")).toBe("3D (HDRP)");
  });

  it("lists the editor's templates with 3D (URP) first and Empty last", async () => {
    const exe = fakeEditor(dir, "6000.2.1f1");
    mkdirSync(templatesDir(exe), { recursive: true });
    for (const f of ["com.unity.template.2d-cross-platform-2d-7.0.0.tgz", "com.unity.template.urp-blank-17.2.6.tgz", "readme.txt"]) {
      writeFileSync(join(templatesDir(exe), f), "");
    }
    const list = await listTemplates(exe);
    expect(list.map((t) => t.label)).toEqual(["3D (URP)", "2D", EMPTY_TEMPLATE.label]);
    expect(list[0]!.id).toBe(join(templatesDir(exe), "com.unity.template.urp-blank-17.2.6.tgz"));
  });

  it("falls back to an empty project when the editor has no templates", async () => {
    expect(await listTemplates(join(dir, "x", "Unity.exe"))).toEqual([EMPTY_TEMPLATE]);
  });
});

describe("dialog validation", () => {
  it("makes readable, Windows-safe folder names", () => {
    expect(projectFolderName("  Tide Pool  ")).toBe("Tide Pool");
    expect(projectFolderName("a/b\\c:d*e?")).toBe("a b c d e");
    expect(projectFolderName("Game...")).toBe("Game");
    expect(projectFolderName("CON")).toBe("CON Game");
    expect(projectFolderName("???")).toBe("");
    expect(projectFolderName("x".repeat(100))).toHaveLength(64);
  });

  it("reports each missing field", () => {
    expect(validateNewProject({ name: "", location: "", editorVersion: null })).toEqual({
      name: "Give the project a name.",
      location: "Choose where the project goes.",
      editor: "Install Unity with Unity Hub first.",
    });
    expect(validateNewProject({ name: "***", location: "D:/g", editorVersion: "6000.2.1f1" })).toEqual({ name: "Use some letters or numbers in the name." });
    expect(validateNewProject({ name: "Tide", location: "D:/g", editorVersion: "6000.2.1f1" })).toEqual({});
  });
});
