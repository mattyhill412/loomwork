import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitExtrasChannels } from "@shared/wave6";
import { git, type GitClient } from "../git";
import { MEMORY, openStore, type Store } from "../store";
import { createGitExtras, registerGitExtrasIpc } from "./extras";
import { parseNameStatus } from "./parse";

let root: string;
let env: Record<string, string>;
let store: Store;
const client = (p: string): GitClient => git(p, { env });

async function initRepo(): Promise<GitClient> {
  const path = join(root, "repo");
  mkdirSync(path);
  const g = client(path);
  await g.run(["init", "-q", "-b", "dev"]);
  await g.run(["config", "user.name", "Test"]);
  await g.run(["config", "user.email", "test@example.invalid"]);
  await g.run(["config", "commit.gpgsign", "false"]);
  return g;
}

async function commit(g: GitClient, files: Record<string, string>, message: string): Promise<string> {
  for (const [f, c] of Object.entries(files)) {
    mkdirSync(dirname(join(g.repoPath, f)), { recursive: true });
    writeFileSync(join(g.repoPath, f), c);
    await g.run(["add", "--", f]);
  }
  await g.run(["commit", "-q", "-m", message]);
  return (await g.run(["rev-parse", "HEAD"])).trim();
}

const extras = (path: string) => createGitExtras({ getProject: (id) => (id === "p1" ? { path } : null), git: client, store });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "greenlight-gitextras-"));
  const emptyConfig = join(root, "empty.gitconfig");
  writeFileSync(emptyConfig, "");
  env = { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: "1" };
  store = openStore(MEMORY);
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("parseNameStatus", () => {
  it("maps letters to plain words and renames to from/path", () => {
    expect(parseNameStatus("M\0a.txt\0A\0b.txt\0D\0c.txt\0R087\0old name.cs\0new name.cs\0T\0d\0")).toEqual([
      { path: "a.txt", status: "modified" },
      { path: "b.txt", status: "added" },
      { path: "c.txt", status: "deleted" },
      { path: "new name.cs", status: "renamed", from: "old name.cs" },
      { path: "d", status: "modified" },
    ]);
    expect(parseNameStatus("")).toEqual([]);
  });
});

describe("gitShow", () => {
  it("lists a root commit's and a normal commit's files", async () => {
    const g = await initRepo();
    const first = await commit(g, { "a.txt": "1", "src/b.cs": "class B {}" }, "first");
    const second = await commit(g, { "a.txt": "2", "c.txt": "new" }, "second");
    const x = extras(g.repoPath);
    expect((await x.gitShow("p1", first)).files).toEqual([
      { path: "a.txt", status: "added" },
      { path: "src/b.cs", status: "added" },
    ]);
    const d = await x.gitShow("p1", second.slice(0, 7));
    expect(d.sha).toBe(second);
    expect(d.files).toEqual([
      { path: "a.txt", status: "modified" },
      { path: "c.txt", status: "added" },
    ]);
  });

  it("shows renames with their old path, and deletions", async () => {
    const g = await initRepo();
    await commit(g, { "old.cs": "a fairly long file body so rename detection is sure\n".repeat(5), "gone.txt": "x" }, "first");
    await g.run(["mv", "old.cs", "new.cs"]);
    await g.run(["rm", "-q", "gone.txt"]);
    await g.run(["commit", "-q", "-m", "rename"]);
    const d = await extras(g.repoPath).gitShow("p1", (await g.run(["rev-parse", "HEAD"])).trim());
    expect(d.files).toEqual([
      { path: "gone.txt", status: "deleted" },
      { path: "new.cs", status: "renamed", from: "old.cs" },
    ]);
  });

  it("diffs a merge commit against its first parent only", async () => {
    const g = await initRepo();
    await commit(g, { "base.txt": "1" }, "base");
    await g.run(["checkout", "-q", "-b", "task/x"]);
    await commit(g, { "task.txt": "t", "base.txt": "2" }, "task work");
    await g.run(["checkout", "-q", "dev"]);
    await commit(g, { "dev.txt": "d" }, "dev work");
    await g.run(["merge", "-q", "--no-ff", "-m", "Merge task/x", "task/x"]);
    const merge = (await g.run(["rev-parse", "HEAD"])).trim();
    const d = await extras(g.repoPath).gitShow("p1", merge);
    expect(d.files).toEqual([
      { path: "base.txt", status: "modified" },
      { path: "task.txt", status: "added" },
    ]);
  });

  it("refuses bad shas and unknown commits", async () => {
    const g = await initRepo();
    await commit(g, { "a.txt": "1" }, "first");
    const x = extras(g.repoPath);
    for (const bad of ["", "abc", "--all", "HEAD", "dev", "a".repeat(41), "abcd..ef01", "abcd;rm"]) {
      await expect(x.gitShow("p1", bad)).rejects.toThrow(/isn't a commit id/);
    }
    await expect(x.gitShow("p1", "deadbeef")).rejects.toThrow(/Couldn't find that commit/);
    await expect(x.gitShow("nope", "deadbeef")).rejects.toThrow(/isn't in Loomwork/);
  });
});

describe("release ignored paths", () => {
  it("normalises, dedupes, and stores per project", async () => {
    const x = extras(root);
    expect(await x.releaseIgnoredPaths("p1")).toEqual([]);
    const saved = await x.releaseSetIgnoredPaths("p1", [" Desc\\v1 ", "./CLAUDE.md", "Desc/v1", "Art//Big/", "Art/Big/", "a/./b"]);
    expect(saved).toEqual(["Desc/v1", "CLAUDE.md", "Art/Big/", "a/b"]);
    expect(await x.releaseIgnoredPaths("p1")).toEqual(saved);
    expect(store.settings.get("release.ignoredPaths.p1")).toEqual(saved);
    expect(await x.releaseIgnoredPaths("p2")).toEqual([]);
    expect(await x.releaseSetIgnoredPaths("p1", [])).toEqual([]);
  });

  it("refuses absolute paths, .., empty and non-text, leaving the list as it was", async () => {
    const x = extras(root);
    await x.releaseSetIgnoredPaths("p1", ["keep.md"]);
    for (const bad of ["/etc/passwd", "C:\\Users\\x", "c:/x", "\\\\server\\share", "../outside", "Desc/../../x", "", "  ", ".", "./"]) {
      await expect(x.releaseSetIgnoredPaths("p1", [bad]), bad).rejects.toThrow();
    }
    await expect(x.releaseSetIgnoredPaths("p1", [42 as unknown as string])).rejects.toThrow(/text/);
    await expect(x.releaseSetIgnoredPaths("p1", "keep.md" as unknown as string[])).rejects.toThrow(/list/);
    expect(await x.releaseIgnoredPaths("p1")).toEqual(["keep.md"]);
  });
});

describe("registerGitExtrasIpc", () => {
  it("registers the three channels and checks projectId", async () => {
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    registerGitExtrasIpc({ handle: (c, l) => void handlers.set(c, l) }, extras(root));
    expect([...handlers.keys()].sort()).toEqual(Object.values(GitExtrasChannels).sort());
    expect(() => handlers.get(GitExtrasChannels.ignoredPaths)!({}, "")).toThrow(/projectId/);
    await expect(handlers.get(GitExtrasChannels.setIgnoredPaths)!({}, "p1", ["a.md"])).resolves.toEqual(["a.md"]);
  });
});
