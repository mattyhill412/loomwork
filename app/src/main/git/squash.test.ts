// wip-commits: the pre-merge squash, against temp repos (global and system git config ignored).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git, type GitClient } from "./client";
import { dropSquashBranch, isSquashMerged, isWipSubject, reportSummaryLine, squashBranchName, squashWipCommits } from "./squash";

let root: string;
let env: Record<string, string>;
let main: GitClient;
let wt: GitClient;
let intCopy: GitClient;

const client = (p: string): GitClient => git(p, { env });

async function commit(g: GitClient, file: string, content: string, message: string): Promise<string> {
  mkdirSync(join(g.repoPath, file, ".."), { recursive: true });
  writeFileSync(join(g.repoPath, file), content);
  await g.run(["add", "--", file]);
  await g.run(["commit", "-q", "-m", message]);
  return g.revParse("HEAD");
}

const tree = async (g: GitClient, ref: string): Promise<string> => (await g.run(["rev-parse", `${ref}^{tree}`])).trim();
const subjects = async (g: GitClient, range: string): Promise<string[]> =>
  (await g.run(["log", "--format=%s", range, "--"])).split(/\r?\n/).filter(Boolean);

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "greenlight-squash-"));
  const emptyConfig = join(root, "empty.gitconfig");
  writeFileSync(emptyConfig, "");
  env = { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: "1" };
  mkdirSync(join(root, "game"));
  main = client(join(root, "game"));
  await main.run(["init", "-q", "-b", "dev"]);
  await main.run(["config", "user.name", "Test"]);
  await main.run(["config", "user.email", "test@example.invalid"]);
  await main.run(["config", "commit.gpgsign", "false"]);
  await commit(main, "README.md", "hello\n", "initial");
  // The worker's worktree on its task branch, and an integration copy detached at dev.
  await main.worktreeAdd(join(root, "wt"), "task/frog", "dev");
  wt = client(join(root, "wt"));
  await main.run(["worktree", "add", "-q", "--detach", join(root, "int"), "dev"]);
  intCopy = client(join(root, "int"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("isWipSubject and reportSummaryLine", () => {
  it("spots wip subjects in any case", () => {
    expect(isWipSubject("wip: half a frog")).toBe(true);
    expect(isWipSubject("WIP: half a frog")).toBe(true);
    expect(isWipSubject("Add the frog")).toBe(false);
    expect(isWipSubject("Wiping the board")).toBe(false);
  });

  it("reads the first line of the report's Summary", () => {
    expect(reportSummaryLine("# Report\n\n## Summary\n\n- Added a frog boss.\n- More.\n\n## Files\n")).toBe("Added a frog boss.");
    expect(reportSummaryLine("**Summary**\r\nBuilt the HUD.\r\n")).toBe("Built the HUD.");
    expect(reportSummaryLine("## Summary\n\n## Files\nx")).toBeNull();
    expect(reportSummaryLine("no sections")).toBeNull();
    expect(reportSummaryLine(null)).toBeNull();
  });
});

describe("squashWipCommits", () => {
  it("folds wip commits into one clean commit plus the merge commit, with identical content", async () => {
    await commit(main, "other.txt", "dev moved on\n", "Other work on dev");
    await commit(wt, "src/frog/a.txt", "a1\n", "wip: start the frog");
    await commit(wt, "src/frog/b.txt", "b\n", "Add the frog spawner\n\nWith a body line.");
    const tip = await commit(wt, "src/frog/a.txt", "a2\n", "wip: tweak");
    const taskTree = await tree(main, "task/frog");

    const s = await squashWipCommits(intCopy, { branch: "task/frog", slug: "frog", report: "## Summary\nFrog." });
    expect(s).toMatchObject({ ref: squashBranchName("frog"), squashed: true, wipCount: 2, message: "Add the frog spawner\n\nWith a body line." });
    expect(await tree(main, s.ref)).toBe(taskTree);
    expect(await main.revCount("dev", s.ref)).toBe(1);

    const merge = await main.mergeNoFf(s.ref, "Merge task/frog");
    expect(merge.ok).toBe(true);
    await dropSquashBranch(main, s);
    expect(await main.branchExists(s.ref)).toBe(false);
    // dev gained exactly the merge commit and one squashed commit, and no wip subjects.
    expect(await subjects(main, "dev~1..dev")).toEqual(["Merge task/frog", "Add the frog spawner"]);
    expect((await subjects(main, "dev")).some(isWipSubject)).toBe(false);
    expect((await main.run(["log", "-1", "--format=%B", "dev^2"])).trim()).toBe(`Add the frog spawner\n\nWith a body line.\n\nSquashed-from: ${tip}`);
    // Content: the task's files, plus dev's own change.
    expect((await main.run(["show", "dev:src/frog/a.txt"])).trim()).toBe("a2");
    expect((await main.run(["show", "dev:other.txt"])).trim()).toBe("dev moved on");
    expect(await main.run(["diff", "--stat", "task/frog", "dev", "--", "src"])).toBe("");

    // The worker's branch and worktree are untouched.
    expect(await main.revParse("task/frog")).toBe(tip);
    expect(await wt.currentBranch()).toBe("task/frog");
    expect(await wt.revParse("HEAD")).toBe(tip);
    expect((await wt.status()).changes).toEqual([]);
    expect(await subjects(main, "dev..task/frog")).toEqual(["wip: tweak", "Add the frog spawner", "wip: start the frog"]);
    // The integration copy wasn't moved off dev's old tip.
    expect(await intCopy.currentBranch()).toBeNull();

    // Removal still counts it as merged; not once the worker adds a commit on top.
    expect(await main.isMerged("task/frog", "dev")).toBe(true);
    expect(await isSquashMerged(main, "task/frog", "dev")).toBe(true);
    await commit(wt, "src/frog/c.txt", "c\n", "Late extra");
    expect(await main.isMerged("task/frog", "dev")).toBe(false);
  });

  it("leaves a branch without wip commits to merge exactly as before", async () => {
    await commit(wt, "src/frog/a.txt", "a\n", "Add the frog");
    const tip = await commit(wt, "src/frog/b.txt", "b\n", "Test the frog");
    const s = await squashWipCommits(intCopy, { branch: "task/frog", slug: "frog" });
    expect(s).toEqual({ ref: "task/frog", squashed: false, wipCount: 0 });
    expect(await main.branchExists(squashBranchName("frog"))).toBe(false);
    expect((await main.mergeNoFf(s.ref, "Merge task/frog")).ok).toBe(true);
    await dropSquashBranch(main, s); // a no-op
    expect(await main.revParse("dev^2")).toBe(tip);
    expect(await subjects(main, "dev~1..dev")).toEqual(["Merge task/frog", "Test the frog", "Add the frog"]);
    expect(await main.isMerged("task/frog", "dev")).toBe(true);
  });

  it("names an all-wip branch from the report's summary, or says work in progress", async () => {
    await commit(wt, "src/frog/a.txt", "a\n", "wip: one");
    await commit(wt, "src/frog/a.txt", "a2\n", "wip: two");
    const s = await squashWipCommits(intCopy, { branch: "task/frog", slug: "frog", report: "## Summary\n\nAdded a frog boss.\n\n## Files\n" });
    expect(s).toMatchObject({ squashed: true, wipCount: 2, message: "frog: Added a frog boss." });
    expect(await subjects(main, `dev..${s.ref}`)).toEqual(["frog: Added a frog boss."]);

    const bare = await squashWipCommits(intCopy, { branch: "task/frog", slug: "frog", report: null });
    expect(bare.message).toBe("frog: work in progress");
    // Re-running replaces the temp branch rather than failing.
    expect(await subjects(main, `dev..${bare.ref}`)).toEqual(["frog: work in progress"]);
  });
});
