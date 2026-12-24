import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isDir, resolveWorktreeRoot } from "./worktreeRoot";

const home = "C:\\Users\\someone";
const fresh = "C:\\Users\\someone\\loomwork-worktrees";
const legacy = "C:\\Users\\someone\\gl-worktrees";

describe("resolveWorktreeRoot", () => {
  it("uses the setting when set", () => {
    expect(resolveWorktreeRoot({ setting: "E:\\wt", homedir: home, platform: "win32", isDir: () => true })).toBe("E:\\wt");
  });

  it("ignores blank or non-string settings", () => {
    expect(resolveWorktreeRoot({ setting: "  ", homedir: home, platform: "win32", isDir: () => false })).toBe(fresh);
    expect(resolveWorktreeRoot({ setting: 5, homedir: home, platform: "win32", isDir: () => false })).toBe(fresh);
  });

  it("keeps D:\\worktrees only when that folder already exists", () => {
    expect(resolveWorktreeRoot({ setting: undefined, homedir: home, platform: "win32", isDir: (p) => p === "D:\\worktrees" })).toBe("D:\\worktrees");
  });

  it("keeps %USERPROFILE%\\gl-worktrees when it already exists (installs from before the rename)", () => {
    expect(resolveWorktreeRoot({ setting: undefined, homedir: home, platform: "win32", isDir: (p) => p === legacy })).toBe(legacy);
  });

  it("prefers the stored setting and D:\\worktrees over an existing gl-worktrees", () => {
    expect(resolveWorktreeRoot({ setting: "E:\\wt", homedir: home, platform: "win32", isDir: () => true })).toBe("E:\\wt");
    expect(resolveWorktreeRoot({ setting: undefined, homedir: home, platform: "win32", isDir: () => true })).toBe("D:\\worktrees");
  });

  it("uses the home folder on a Mac and never looks for a drive letter", () => {
    const mac = { setting: undefined, homedir: "/Users/u", platform: "darwin" as const };
    expect(resolveWorktreeRoot({ ...mac, isDir: () => false })).toBe("/Users/u/loomwork-worktrees");
    expect(resolveWorktreeRoot({ ...mac, isDir: () => true })).toBe("/Users/u/gl-worktrees");
  });

  it("defaults to a short folder under the user's profile on a new machine", () => {
    const root = resolveWorktreeRoot({ setting: undefined, homedir: home, platform: "win32", isDir: () => false });
    expect(root).toBe(fresh);
    // Far shorter than %APPDATA%\Greenlight Studio\worktrees, leaving room for Unity's deep Library paths.
    expect(root.length).toBeLessThan(40);
  });
});

describe("isDir", () => {
  it("is true for folders and false for missing paths", () => {
    const d = mkdtempSync(join(tmpdir(), "gl-wtroot-"));
    try {
      expect(isDir(d)).toBe(true);
      expect(isDir(join(d, "missing"))).toBe(false);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});
