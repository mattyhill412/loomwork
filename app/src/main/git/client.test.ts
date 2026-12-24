import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git, GitClient, GIT_MISSING_MESSAGE } from "./client";
import { GitError, GitRefusedError } from "./errors";

// Every repo here lives in a temp dir, with global and system git config ignored so the user's
// settings (signing, hooks, default branch) can't leak in.
let root: string;
let env: Record<string, string>;

function client(path: string): GitClient {
  return git(path, { env });
}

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

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "greenlight-git-"));
  const emptyConfig = join(root, "empty.gitconfig");
  writeFileSync(emptyConfig, "");
  env = { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: "1" };
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("status", () => {
  it("parses untracked, modified, added, deleted and renamed files", async () => {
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
    mkdirSync(join(g.repoPath, "dir"));
    writeFileSync(join(g.repoPath, "dir", "untracked.txt"), "u\n");

    const s = await g.status();
    expect(s.branch).toBe("dev");
    expect(s.upstream).toBeNull();
    expect(s.head).toMatch(/^[0-9a-f]{40}$/);
    const byPath = Object.fromEntries(s.changes.map((c) => [c.path, c]));
    expect(byPath["a.txt"].kind).toBe("modified");
    expect(byPath["a.txt"].worktree).toBe("M");
    expect(byPath["b.txt"].kind).toBe("deleted");
    expect(byPath["new.txt"].kind).toBe("added");
    expect(byPath["renamed c.txt"]).toMatchObject({ kind: "renamed", origPath: "c.txt" });
    expect(byPath["dir/untracked.txt"].kind).toBe("untracked");
    expect(s.changes).toHaveLength(5);
  });

  it("reports upstream and ahead/behind", async () => {
    const remote = client(join(root, "remote.git"));
    mkdirSync(remote.repoPath);
    await remote.run(["init", "-q", "--bare", "-b", "dev"]);
    const g = await initRepo();
    await commit(g, "a.txt", "1");
    await g.run(["remote", "add", "origin", remote.repoPath]);
    await g.run(["push", "-q", "-u", "origin", "dev"]);
    await commit(g, "a.txt", "2");
    await commit(g, "a.txt", "3");

    const s = await g.status();
    expect(s).toMatchObject({ branch: "dev", upstream: "origin/dev", ahead: 2, behind: 0, changes: [] });
  });
});

describe("history", () => {
  it("logs, counts and compares branches", async () => {
    const g = await initRepo();
    await commit(g, "a.txt", "1", "first");
    await g.createBranch("task/x");
    await commit(g, "a.txt", "2", "second on dev");
    await g.run(["checkout", "-q", "task/x"]);
    await commit(g, "b.txt", "1", "task one");
    await commit(g, "b.txt", "2", "task two");

    expect(await g.currentBranch()).toBe("task/x");
    expect(await g.branchExists("task/x")).toBe(true);
    expect(await g.branchExists("task/nope")).toBe(false);

    const log = await g.log("task/x", 2);
    expect(log.map((c) => c.subject)).toEqual(["task two", "task one"]);
    expect(log[0].hash).toMatch(/^[0-9a-f]{40}$/);
    expect(log[0].hash.startsWith(log[0].shortHash)).toBe(true);
    expect(log[0].authorTime).toBeGreaterThan(1_600_000_000);

    expect(await g.revCount("dev", "task/x")).toBe(2);
    expect(await g.aheadBehind("task/x", "dev")).toEqual({ ahead: 2, behind: 1 });
    expect(await g.isMerged("task/x", "dev")).toBe(false);

    const stat = await g.diffStat("dev", "task/x");
    expect(stat.files).toEqual([{ path: "b.txt", added: 1, deleted: 0 }]);
    expect(await g.diff("dev", "task/x")).toContain("+++ b/b.txt");
  });

  it("returns null for a detached HEAD", async () => {
    const g = await initRepo();
    await commit(g, "a.txt", "1");
    await g.run(["checkout", "-q", "--detach"]);
    expect(await g.currentBranch()).toBeNull();
    expect((await g.status()).branch).toBeNull();
  });

  it("throws a typed GitError", async () => {
    const g = await initRepo();
    const err = await g.log("no-such-ref", 1).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitError);
    expect((err as GitError).exitCode).not.toBe(0);
    expect((err as GitError).command).toContain("log");
    expect((err as GitError).stderr).toMatch(/no-such-ref/);
  });

  it("refuses refs that look like options", async () => {
    const g = await initRepo();
    await expect(g.createBranch("--force")).rejects.toBeInstanceOf(GitRefusedError);
  });

  it("uses the configured git executable", async () => {
    const g = git(root, { gitPath: join(root, "not-git.exe"), env });
    const err = await g.currentBranch().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitError);
    expect((err as GitError).exitCode).toBeNull();
  });

  it("says plainly when git isn't installed", async () => {
    const g = git(root, { gitPath: join(root, "not-git.exe"), env });
    const err = (await g.currentBranch().catch((e: unknown) => e)) as GitError;
    expect(err).toBeInstanceOf(GitError);
    expect(err.message).toBe(GIT_MISSING_MESSAGE);
  });
});

describe("worktrees", () => {
  it("adds, lists, removes and prunes", async () => {
    const g = await initRepo();
    await commit(g, "a.txt", "1");
    const wtPath = join(root, "wt", "task-x");

    await g.worktreeAdd(wtPath, "task/x", "dev");
    expect(await g.branchExists("task/x")).toBe(true);
    const wt = client(wtPath);
    expect(await wt.currentBranch()).toBe("task/x");

    let list = await g.worktreeList();
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ branch: "dev", bare: false, detached: false });
    const added = list.find((w) => w.branch === "task/x");
    expect(added?.head).toMatch(/^[0-9a-f]{40}$/);

    // Dirty worktrees need force.
    writeFileSync(join(wtPath, "dirty.txt"), "x");
    await expect(g.worktreeRemove(wtPath)).rejects.toBeInstanceOf(GitError);
    await g.worktreeRemove(wtPath, { force: true });
    list = await g.worktreeList();
    expect(list).toHaveLength(1);

    // An existing branch can be checked out again without a base, and prune cleans up a deleted folder.
    await g.worktreeAdd(wtPath, "task/x");
    rmSync(wtPath, { recursive: true, force: true });
    expect((await g.worktreeList()).find((w) => w.branch === "task/x")?.prunable).toBe(true);
    await g.worktreePrune();
    expect(await g.worktreeList()).toHaveLength(1);
  });
});

describe("mergeNoFf", () => {
  it("makes a merge commit for a clean merge", async () => {
    const g = await initRepo();
    await commit(g, "a.txt", "1");
    await g.createBranch("task/x");
    await g.run(["checkout", "-q", "task/x"]);
    await commit(g, "b.txt", "1");
    await g.run(["checkout", "-q", "dev"]);

    const r = await g.mergeNoFf("task/x", "Merge task/x");
    expect(r.ok).toBe(true);
    const [head] = await g.log("HEAD", 1);
    expect(head.subject).toBe("Merge task/x");
    expect(r.ok && r.commit).toBe(head.hash);
    const parents = (await g.run(["rev-list", "--parents", "-n1", "HEAD"])).trim().split(" ");
    expect(parents).toHaveLength(3);
    expect(await g.isMerged("task/x", "dev")).toBe(true);
  });

  it("aborts a conflicting merge and lists the conflicts", async () => {
    const g = await initRepo();
    await commit(g, "a.txt", "base\n");
    await g.createBranch("task/x");
    await commit(g, "a.txt", "dev side\n");
    await g.run(["checkout", "-q", "task/x"]);
    await commit(g, "a.txt", "task side\n");
    await g.run(["checkout", "-q", "dev"]);
    const before = await g.revParse("HEAD");

    const r = await g.mergeNoFf("task/x", "Merge task/x");
    expect(r).toEqual({ ok: false, conflicts: ["a.txt"] });
    expect(await g.revParse("HEAD")).toBe(before);
    expect((await g.status()).changes).toEqual([]);
    expect((await g.exec(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"])).code).not.toBe(0);
  });

  it("throws when the merge can't start", async () => {
    const g = await initRepo();
    await commit(g, "a.txt", "1");
    await expect(g.mergeNoFf("task/missing", "m")).rejects.toBeInstanceOf(GitError);
  });
});

describe("remote versions", () => {
  async function setup(): Promise<{ g: GitClient; remote: GitClient }> {
    const remote = client(join(root, "remote.git"));
    mkdirSync(remote.repoPath);
    await remote.run(["init", "-q", "--bare", "-b", "main"]);
    const g = await initRepo();
    await commit(g, "a.txt", "1");
    await g.run(["remote", "add", "origin", remote.repoPath]);
    for (const v of ["v0.26.0", "v0.26.1a", "v0.9.0", "v0.26.1", "main", "task/x"]) {
      await g.run(["push", "-q", "origin", `HEAD:refs/heads/${v}`]);
    }
    return { g, remote };
  }

  it("lists heads and sorts versions newest first", async () => {
    const { g } = await setup();
    const heads = await g.lsRemoteHeads("origin");
    expect(heads.map((h) => h.name).sort()).toEqual(["main", "task/x", "v0.26.0", "v0.26.1", "v0.26.1a", "v0.9.0"]);
    expect(await g.remoteVersions("origin")).toEqual(["v0.26.1a", "v0.26.1", "v0.26.0", "v0.9.0"]);
    await g.fetch("origin");
    expect(await g.revParse("origin/v0.9.0")).toBe(await g.revParse("dev"));
  });

  it("pushes dev to a new version branch without pushing dev", async () => {
    const { g, remote } = await setup();
    await commit(g, "a.txt", "2");
    await g.pushVersion("origin", "dev", "v0.27.0");
    expect(await remote.revParse("v0.27.0")).toBe(await g.revParse("dev"));
    const names = (await g.lsRemoteHeads("origin")).map((h) => h.name);
    expect(names).not.toContain("dev");
    expect((await g.remoteVersions("origin"))[0]).toBe("v0.27.0");
  });

  it("refuses existing versions, non-version names and dev", async () => {
    const { g, remote } = await setup();
    await commit(g, "a.txt", "2");
    const before = await remote.revParse("v0.26.1");
    await expect(g.pushVersion("origin", "dev", "v0.26.1")).rejects.toThrow(/already exists/);
    expect(await remote.revParse("v0.26.1")).toBe(before);
    for (const bad of ["dev", "main", "0.27.0", "v0.27", "v0.27.0ab", "refs/heads/v0.27.0", "dev:v0.27.0"]) {
      await expect(g.pushVersion("origin", "dev", bad)).rejects.toBeInstanceOf(GitRefusedError);
    }
    await expect(g.pushVersion("origin", "dev:dev", "v0.27.0")).rejects.toBeInstanceOf(GitRefusedError);
    await expect(g.pushVersion("origin", "+dev", "v0.27.0")).rejects.toBeInstanceOf(GitRefusedError);
    await expect(g.pushVersion("--force", "dev", "v0.27.0")).rejects.toBeInstanceOf(GitRefusedError);
    expect((await g.lsRemoteHeads("origin")).map((h) => h.name)).not.toContain("dev");
  });
});
