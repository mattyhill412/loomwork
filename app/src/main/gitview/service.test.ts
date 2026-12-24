import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git, GitClient } from "../git";
import { GitViewChannels } from "@shared/release";
import { GitStatusChannels } from "@shared/wave17";
import { classifyFetchError, createGitView, registerGitViewIpc } from ".";

// Every repo lives in a temp dir, with the user's global and system git config ignored.
let root: string;
let env: Record<string, string>;
const client = (p: string): GitClient => git(p, { env });

async function initRepo(name = "repo"): Promise<GitClient> {
  const path = join(root, name);
  mkdirSync(path);
  const g = client(path);
  await g.run(["init", "-q", "-b", "dev"]);
  await g.run(["config", "user.name", "Test"]);
  await g.run(["config", "user.email", "test@example.invalid"]);
  await g.run(["config", "commit.gpgsign", "false"]);
  return g;
}

async function commit(g: GitClient, file: string, content: string, message = `edit ${file}`): Promise<void> {
  writeFileSync(join(g.repoPath, file), content);
  await g.run(["add", "--", file]);
  await g.run(["commit", "-q", "-m", message]);
}

function view(path: string) {
  return createGitView({ getProject: (id) => (id === "p1" ? { path } : null), git: client });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "greenlight-gitview-"));
  const emptyConfig = join(root, "empty.gitconfig");
  writeFileSync(emptyConfig, "");
  env = { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: "1" };
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("gitStatus", () => {
  it("gives the branch and whether anything is uncommitted, new files included", async () => {
    const g = await initRepo();
    expect(await view(g.repoPath).gitStatus("p1")).toEqual({ isRepo: true, branch: "dev", changed: false }); // no commits yet
    await commit(g, "a.txt", "1", "first");
    expect(await view(g.repoPath).gitStatus("p1")).toEqual({ isRepo: true, branch: "dev", changed: false });
    writeFileSync(join(g.repoPath, "new.txt"), "x");
    expect((await view(g.repoPath).gitStatus("p1")).changed).toBe(true);
    await g.run(["checkout", "-q", "--detach"]);
    expect((await view(g.repoPath).gitStatus("p1")).branch).toBeNull();
  });

  it("says a plain or missing folder isn't a repo", async () => {
    const none = { isRepo: false, branch: null, changed: false };
    mkdirSync(join(root, "plain"));
    expect(await view(join(root, "plain")).gitStatus("p1")).toEqual(none);
    expect(await view(join(root, "gone")).gitStatus("p1")).toEqual(none);
  });
});

describe("gitOverview", () => {
  it("names the branch of a repo with no commits yet", async () => {
    const g = await initRepo();
    expect(await view(g.repoPath).gitOverview("p1")).toMatchObject({ isRepo: true, branch: "dev", commits: [], branches: [] });
  });

  it("lists branch kinds with ahead/behind for task branches", async () => {
    const g = await initRepo();
    await commit(g, "a.txt", "1", "first");
    for (const b of ["main", "v0.2.0", "feature-x", "task/seeds"]) await g.createBranch(b);
    await commit(g, "a.txt", "2", "second on dev");
    await g.run(["checkout", "-q", "task/seeds"]);
    await commit(g, "b.txt", "1");
    await commit(g, "b.txt", "2");
    await commit(g, "b.txt", "3");
    await g.run(["checkout", "-q", "dev"]);

    const o = await view(g.repoPath).gitOverview("p1");
    expect(o.isRepo).toBe(true);
    expect(o.branch).toBe("dev");
    expect(o.branches.map((b) => [b.name, b.kind])).toEqual([
      ["dev", "dev"],
      ["main", "main"],
      ["v0.2.0", "version"],
      ["task/seeds", "task"],
      ["feature-x", "other"],
    ]);
    expect(o.branches.find((b) => b.name === "dev")).toMatchObject({ current: true });
    expect(o.branches.find((b) => b.name === "task/seeds")).toMatchObject({ current: false, ahead: 3, behind: 1 });
    expect(o.branches.find((b) => b.name === "main")?.ahead).toBeUndefined();
    expect(o.branches[0].sha).toMatch(/^[0-9a-f]{40}$/);
    expect(o.remoteUrl).toBeNull();
    expect(o.fetchedAt).toBeNull();
    expect(o.changes).toEqual([]);
  });

  it("lists commits with refs and the merge flag", async () => {
    const g = await initRepo();
    await commit(g, "a.txt", "1", "first");
    await g.createBranch("task/x");
    await g.run(["checkout", "-q", "task/x"]);
    await commit(g, "b.txt", "1", "task work");
    await g.run(["checkout", "-q", "dev"]);
    await g.run(["merge", "-q", "--no-ff", "-m", "Merge task/x\n\nBrings in the task.", "task/x"]);
    await g.createBranch("v0.1.0");
    await g.run(["tag", "build-1"]);

    const o = await view(g.repoPath).gitOverview("p1");
    // Same-second commits have no stable order, so only the newest is pinned.
    expect(o.commits.map((c) => c.subject).sort()).toEqual(["Merge task/x", "first", "task work"]);
    const merge = o.commits[0];
    const task = o.commits.find((c) => c.subject === "task work")!;
    expect(merge.isMerge).toBe(true);
    expect(merge.refs).toEqual(expect.arrayContaining(["dev", "v0.1.0", "build-1"]));
    expect(merge.refs).not.toContain("HEAD");
    expect(merge.body).toBe("Brings in the task.");
    expect(merge.author).toBe("Test");
    expect(Number.isNaN(Date.parse(merge.date))).toBe(false);
    expect(task.isMerge).toBe(false);
    expect(task.refs).toEqual(["task/x"]);
  });

  it("maps uncommitted changes to plain words", async () => {
    const g = await initRepo();
    await commit(g, "a.txt", "a\n");
    await commit(g, "b.txt", "b\n");
    await commit(g, "c.txt", "the same content for rename detection\n");
    writeFileSync(join(g.repoPath, "a.txt"), "changed\n");
    rmSync(join(g.repoPath, "b.txt"));
    renameSync(join(g.repoPath, "c.txt"), join(g.repoPath, "renamed c.txt"));
    await g.run(["add", "-A", "--", "c.txt", "renamed c.txt"]);
    writeFileSync(join(g.repoPath, "new.txt"), "new\n");
    await g.run(["add", "--", "new.txt"]);
    writeFileSync(join(g.repoPath, "loose.txt"), "u\n");

    const o = await view(g.repoPath).gitOverview("p1");
    const by = Object.fromEntries(o.changes.map((c) => [c.path, c]));
    expect(by["a.txt"].status).toBe("modified");
    expect(by["b.txt"].status).toBe("deleted");
    expect(by["new.txt"].status).toBe("added");
    expect(by["renamed c.txt"]).toEqual({ path: "renamed c.txt", status: "renamed", from: "c.txt" });
    expect(by["loose.txt"].status).toBe("untracked");
    expect(o.changes).toHaveLength(5);
  });

  it("returns an empty overview for a folder that isn't a git repo", async () => {
    const path = join(root, "plain");
    mkdirSync(path);
    const o = await view(path).gitOverview("p1");
    expect(o).toMatchObject({ projectId: "p1", isRepo: false, branch: null, branches: [], commits: [], changes: [] });
    expect((await view(path).gitFetch("p1")).isRepo).toBe(false);
  });

  it("handles a repo with no commits yet", async () => {
    const g = await initRepo();
    writeFileSync(join(g.repoPath, "x.txt"), "x");
    const o = await view(g.repoPath).gitOverview("p1");
    expect(o).toMatchObject({ isRepo: true, commits: [], branches: [] });
    expect(o.changes).toEqual([{ path: "x.txt", status: "untracked" }]);
  });

  it("rejects an unknown project", async () => {
    await expect(view(root).gitOverview("nope")).rejects.toThrow(/isn't in Loomwork/);
  });
});

describe("gitFetch", () => {
  async function withOrigin(): Promise<{ g: GitClient; other: GitClient }> {
    const bare = client(join(root, "origin.git"));
    mkdirSync(bare.repoPath);
    await bare.run(["init", "-q", "--bare", "-b", "dev"]);
    const g = await initRepo();
    await commit(g, "a.txt", "1");
    await g.run(["remote", "add", "origin", bare.repoPath]);
    // A second clone pushes versions, as if from another computer.
    const other = await initRepo("other");
    await commit(other, "z.txt", "1");
    await other.run(["remote", "add", "origin", bare.repoPath]);
    for (const v of ["v0.9.0", "v0.10.0", "v0.10.0a", "main"]) await other.run(["push", "-q", "origin", `HEAD:refs/heads/${v}`]);
    return { g, other };
  }

  it("fetches from origin and lists its versions newest first", async () => {
    const { g } = await withOrigin();
    const api = view(g.repoPath);
    const before = await api.gitOverview("p1");
    expect(before.versions).toEqual([]);
    expect(before.remoteUrl).toBe(join(root, "origin.git"));
    expect(before.remoteWebUrl).toBeNull();

    const o = await api.gitFetch("p1");
    expect(o.fetchError).toBeUndefined();
    expect(o.versions.map((v) => v.name)).toEqual(["v0.10.0a", "v0.10.0", "v0.9.0"]);
    expect(o.versions[0].sha).toMatch(/^[0-9a-f]{40}$/);
    expect(o.fetchedAt).not.toBeNull();
    // Remote-tracking refs never show up as local branches.
    expect(o.branches.map((b) => b.name)).toEqual(["dev"]);
  });

  it("returns the overview with a plain error when the fetch fails", async () => {
    const { g } = await withOrigin();
    await g.run(["remote", "set-url", "origin", join(root, "missing.git")]);
    const o = await view(g.repoPath).gitFetch("p1");
    expect(o.isRepo).toBe(true);
    expect(o.branch).toBe("dev");
    expect(o.commits).toHaveLength(1);
    expect(o.fetchErrorKind).toBe("other");
    expect(o.fetchError).toMatch(/^Couldn't fetch: .+\.$/);
  });

  it("explains when there's no remote", async () => {
    const g = await initRepo();
    await commit(g, "a.txt", "1");
    const o = await view(g.repoPath).gitFetch("p1");
    expect(o).toMatchObject({ fetchErrorKind: "no-remote", branch: "dev" });
  });
});

describe("classifyFetchError", () => {
  it("sorts offline, auth and other failures", () => {
    expect(classifyFetchError("fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com").kind).toBe("offline");
    expect(classifyFetchError("fatal: could not read Username for 'https://github.com': terminal prompts disabled").kind).toBe("auth");
    expect(classifyFetchError("remote: Repository not found.\nfatal: repository 'https://github.com/a/b.git/' not found").kind).toBe("auth");
    expect(classifyFetchError("git@github.com: Permission denied (publickey).").kind).toBe("auth");
    const other = classifyFetchError("fatal: something odd happened.");
    expect(other.kind).toBe("other");
    expect(other.message).toBe("Couldn't fetch: something odd happened.");
  });
});

describe("registerGitViewIpc", () => {
  it("registers its channels and validates the project id", async () => {
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    const calls: string[] = [];
    registerGitViewIpc(
      { handle: (c, fn) => handlers.set(c, fn) },
      {
        gitOverview: async (id) => (calls.push(`o:${id}`), {} as never),
        gitFetch: async (id) => (calls.push(`f:${id}`), {} as never),
        gitStatus: async (id) => (calls.push(`s:${id}`), {} as never),
      },
    );
    await handlers.get(GitViewChannels.overview)!(null, "p1");
    await handlers.get(GitViewChannels.fetch)!(null, "p2");
    await handlers.get(GitStatusChannels.status)!(null, "p3");
    expect(calls).toEqual(["o:p1", "f:p2", "s:p3"]);
    expect(() => handlers.get(GitViewChannels.overview)!(null, "")).toThrow(/projectId/);
  });
});
