import { describe, expect, it, vi } from "vitest";
import { gitMissingMessage } from "./client";
import { createGitResolver, type MacGitDeps } from "./macGit";

const resolver = (files: string[], tools: () => Promise<boolean>, over: Partial<MacGitDeps> = {}) =>
  createGitResolver({ platform: "darwin", path: () => "/usr/bin:/opt/homebrew/bin", isExecutable: (f) => files.includes(f), toolsInstalled: tools, ...over });

describe("git on a Mac", () => {
  it("never uses the stub without the Command Line Tools, and asks again next time", async () => {
    const tools = vi.fn(async () => false);
    const find = resolver(["/usr/bin/git"], tools);
    expect(await find("git")).toBeNull();
    expect(await find("/usr/bin/git")).toBeNull();
    tools.mockResolvedValue(true);
    expect(await find("git")).toBe("/usr/bin/git");
    expect(await find("git")).toBe("/usr/bin/git");
    expect(tools).toHaveBeenCalledTimes(3); // "installed" is remembered
  });

  it("skips the stub for a real git further along PATH", async () => {
    expect(await resolver(["/usr/bin/git", "/opt/homebrew/bin/git"], async () => false)("git")).toBe("/opt/homebrew/bin/git");
  });

  it("doesn't run xcode-select for another git, and leaves explicit paths and Windows alone", async () => {
    const tools = vi.fn(async () => false);
    expect(await resolver(["/opt/homebrew/bin/git"], tools)("git")).toBe("/opt/homebrew/bin/git");
    expect(await resolver([], tools)("/x/git")).toBe("/x/git");
    expect(await resolver([], tools, { platform: "win32" })("git")).toBe("git");
    expect(tools).not.toHaveBeenCalled();
  });

  it("words the missing message for each system", () => {
    expect(gitMissingMessage("win32")).toBe("Git isn't installed, or isn't on PATH. Install Git for Windows (https://git-scm.com/download/win), then restart Loomwork.");
    expect(gitMissingMessage("darwin")).toContain("xcode-select --install");
  });
});
