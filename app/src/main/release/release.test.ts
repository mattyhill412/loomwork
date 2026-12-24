import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PlannedTask } from "@shared/wave";
import { plansRepo } from "../commander/plansRepo";
import { makeRepos, task, type TestRepos } from "../commander/testkit";
import { GitError, GitRefusedError } from "../git";
import { MEMORY, openStore, type Project, type Store } from "../store";
import { createRelease, githubBranchUrl, plainPushError, releasesKey, type Release } from "./release";
import { registerReleaseIpc } from "./ipc";
import { ignoredPathsKey } from "./ignored";

let repos: TestRepos;
let store: Store;
let project: Project;
let release: Release;
const clock = () => new Date("2026-11-20T12:00:00.000Z");

async function setup(versions: string[] = ["v0.26.0", "v0.26.1a"]) {
  repos = await makeRepos({ versions });
  store = openStore(MEMORY, { now: clock });
  project = store.projects.create({ name: "Game", path: repos.main.repoPath, engine: "unity" });
  release = createRelease({ store, git: repos.gitFor, now: clock });
}

/** Merges a task branch into dev with a merge commit and records the wave as shipped with its plan. */
async function shipWave(n: number, tasks: PlannedTask[]): Promise<string> {
  let commit = "";
  for (const t of tasks) {
    await repos.main.createBranch(`task/${t.slug}`, "dev");
    await repos.main.run(["checkout", "-q", `task/${t.slug}`]);
    await repos.commit(repos.main, `src/${t.slug}.txt`, t.slug, `Add ${t.slug}`);
    await repos.main.run(["checkout", "-q", "dev"]);
    const m = await repos.main.mergeNoFf(`task/${t.slug}`, `Merge task/${t.slug}`);
    if (!m.ok) throw new Error("merge failed");
    commit = m.commit;
  }
  if (!store.waves.get(project.id, n)) store.waves.create({ project: project.id, n });
  plansRepo(store.db, clock).save({ projectId: project.id, waveN: n, tasks, checks: [], questions: [], versionImpact: { bump: "letter", why: "", from: null, next: "" } });
  store.waves.update(project.id, n, { status: "shipped", shippedAt: clock().toISOString(), commit });
  return commit;
}

/** Adds the builds `commit` column the builds task brings in migration v5 (if it isn't there yet), plus a row. */
function addBuild(commit: string, status: string): void {
  const cols = (store.db.prepare("PRAGMA table_info(builds)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("commit")) store.db.exec('ALTER TABLE builds ADD COLUMN "commit" TEXT');
  store.db
    .prepare('INSERT INTO builds (project, status, started_at, "commit") VALUES (?, ?, ?, ?)')
    .run(project.id, status, clock().toISOString(), commit);
}

const originHeads = async () => (await repos.main.lsRemoteHeads("origin")).map((h) => h.name).sort();

afterEach(() => {
  store?.close();
  repos?.cleanup();
  store = undefined as unknown as Store;
  repos = undefined as unknown as TestRepos;
});

describe("releasePreview", () => {
  it("lists commits since latest, maps them to waves, suggests pendingVersion and drafts notes", async () => {
    await setup();
    await shipWave(27, [task("frog-boss", { bump: "minor", goal: "Add a frog boss", why: "new boss" }), task("hud", { bump: "patch", goal: "Tidy the HUD", why: "polish" })]);
    await repos.commit(repos.main, "notes.txt", "x", "Fix a typo in the credits");
    const pv = await release.releasePreview(project.id);

    expect(pv.latest).toBe("v0.26.1a");
    expect(pv.suggested).toMatchObject({ bump: "minor", next: "v0.27.0" });
    expect(pv.suggested.why).toMatch(/wave 27 \(minor\)/);
    expect(pv.commits[0]).toEqual({ sha: expect.any(String), subject: "Fix a typo in the credits" });
    const subjects = Object.fromEntries(pv.commits.map((c) => [c.subject, c.waveN]));
    expect(subjects).toMatchObject({ "Merge task/frog-boss": 27, "Add frog-boss": 27, "Merge task/hud": 27, "Add hud": 27 });
    expect(pv.commits).toHaveLength(5);
    expect(pv.notes).toBe(
      "## New\n\n- Add a frog boss. New boss.\n\n## Fixes\n\n- Tidy the HUD. Polish.\n\n## Other\n\n- Fix a typo in the credits.\n",
    );
    expect(pv.blockers).toEqual([]);
    expect(pv.warnings).toEqual(["There's no build of this commit yet."]); // migration v5 (builds) adds builds.commit
    expect(pv.history).toEqual([]);
  });

  it("several unpushed waves go out as their biggest bump; pushed waves don't count", async () => {
    await setup();
    await shipWave(26, [task("old", { bump: "major" })]);
    await repos.main.run(["push", "-q", "origin", "dev:refs/heads/v0.26.1b"]); // wave 26 is in a version now
    await shipWave(27, [task("a", { bump: "letter" })]);
    await shipWave(28, [task("b", { bump: "patch" })]);
    const pv = await release.releasePreview(project.id);
    expect(pv.latest).toBe("v0.26.1b");
    expect(pv.suggested).toMatchObject({ bump: "patch", next: "v0.26.2" });
    expect(pv.commits.every((c) => c.waveN === 27 || c.waveN === 28)).toBe(true);
  });

  it("hand commits only: a patch with a reason", async () => {
    await setup();
    await repos.commit(repos.main, "a.txt", "1", "Hand fix");
    const pv = await release.releasePreview(project.id);
    expect(pv.suggested).toEqual({ bump: "patch", next: "v0.26.2", why: expect.stringMatching(/only hand-made commits/) });
    expect(pv.notes).toBe("## Other\n\n- Hand fix.\n");
  });

  it("no versions yet: all of dev, suggesting v0.1.0", async () => {
    await setup([]);
    const pv = await release.releasePreview(project.id);
    expect(pv.latest).toBeNull();
    expect(pv.commits.map((c) => c.subject)).toEqual(["claude.md", "initial"]);
    expect(pv.suggested.next).toBe("v0.1.0");
  });

  it("blocks when nothing is new", async () => {
    await setup();
    const pv = await release.releasePreview(project.id);
    expect(pv.commits).toEqual([]);
    expect(pv.blockers).toEqual([expect.stringMatching(/Nothing new on dev since v0\.26\.1a/)]);
  });

  it("blocks when the checkout isn't on dev", async () => {
    await setup();
    await repos.commit(repos.main, "a.txt", "1");
    await repos.main.run(["checkout", "-q", "-b", "side"]);
    const pv = await release.releasePreview(project.id);
    expect(pv.blockers).toEqual([expect.stringMatching(/on "side", not dev/)]);
  });

  it("blocks on uncommitted tracked changes, listing them; untracked files only warn", async () => {
    await setup();
    await repos.commit(repos.main, "a.txt", "1");
    writeFileSync(join(repos.main.repoPath, "a.txt"), "changed");
    writeFileSync(join(repos.main.repoPath, "Recovery.txt"), "untracked");
    const pv = await release.releasePreview(project.id);
    expect(pv.blockers).toEqual([expect.stringMatching(/uncommitted changes: a\.txt \(modified\)/)]);
    expect(pv.warnings).toContainEqual(expect.stringMatching(/1 untracked file isn't part of the release \(for example Recovery\.txt\)/));
  });

  it("blocks when the newest build of this commit failed, warns when there's none", async () => {
    await setup();
    const head = await repos.commit(repos.main, "a.txt", "1");
    addBuild("0000000000000000000000000000000000000000", "failed"); // another commit: doesn't count
    let pv = await release.releasePreview(project.id);
    expect(pv.blockers).toEqual([]);
    expect(pv.warnings).toContain("There's no build of this commit yet.");

    addBuild(head, "ok");
    addBuild(head, "failed");
    pv = await release.releasePreview(project.id);
    expect(pv.blockers).toEqual([expect.stringMatching(/latest build of this commit failed/)]);

    addBuild(head, "ok");
    pv = await release.releasePreview(project.id);
    expect(pv.blockers).toEqual([]);
    expect(pv.warnings).toEqual([]);
  });

  it("blocks without an origin remote", async () => {
    await setup();
    await repos.commit(repos.main, "a.txt", "1");
    await repos.main.run(["remote", "remove", "origin"]);
    const pv = await release.releasePreview(project.id);
    expect(pv.latest).toBeNull();
    expect(pv.blockers).toEqual([expect.stringMatching(/no GitHub remote/)]);
  });

  it("offline: falls back to the local origin refs with a warning", async () => {
    await setup();
    await repos.main.fetch("origin");
    await repos.commit(repos.main, "a.txt", "1");
    await repos.main.run(["remote", "set-url", "origin", join(repos.root, "missing.git")]);
    const pv = await release.releasePreview(project.id);
    expect(pv.latest).toBe("v0.26.1a");
    expect(pv.warnings).toContainEqual(expect.stringMatching(/Couldn't reach GitHub/));
    expect(pv.commits).toHaveLength(1);
  });
});

describe("releasePush", () => {
  it("creates the version branch on origin (never dev), saves the release and returns no URL for a non-GitHub remote", async () => {
    await setup();
    const head = await repos.commit(repos.main, "a.txt", "1", "Hand fix");
    const r = await release.releasePush(project.id, "v0.27.0", "## Other\n\n- Hand fix.\n");
    expect(r).toEqual({ version: "v0.27.0", commit: head });
    expect(await repos.gitFor(repos.origin).revParse("v0.27.0")).toBe(head);
    expect(await originHeads()).not.toContain("dev");
    expect(store.settings.get(releasesKey(project.id))).toEqual([
      { version: "v0.27.0", commit: head, notes: "## Other\n\n- Hand fix.\n", pushedAt: "2026-11-20T12:00:00.000Z" },
    ]);
    const pv = await release.releasePreview(project.id);
    expect(pv.latest).toBe("v0.27.0");
    expect(pv.history).toHaveLength(1);
  });

  it("refuses duplicates, older versions, bad names and blockers", async () => {
    await setup(["v0.26.1a", "v0.30.0"]);
    await repos.commit(repos.main, "a.txt", "1");
    const before = await originHeads();
    await expect(release.releasePush(project.id, "v0.30.0", "")).rejects.toThrow(/isn't newer than v0\.30\.0/);
    await expect(release.releasePush(project.id, "v0.27.0", "")).rejects.toThrow(/isn't newer/);
    await expect(release.releasePush(project.id, "dev", "")).rejects.toThrow(/isn't a version name/);
    await expect(release.releasePush(project.id, "v0.31.0ab", "")).rejects.toThrow(/isn't a version name/);
    writeFileSync(join(repos.main.repoPath, "README.md"), "dirty");
    await expect(release.releasePush(project.id, "v0.31.0", "")).rejects.toThrow(/Can't push yet: dev has uncommitted changes/);
    expect(await originHeads()).toEqual(before);
    expect(store.settings.get(releasesKey(project.id))).toBeNull();
  });

  it("refuses a version pushed to origin by someone else meanwhile", async () => {
    await setup();
    await repos.commit(repos.main, "a.txt", "1");
    // Someone pushed v0.27.0 (of an older commit) meanwhile: the push's fresh fetch picks it up, so it's refused.
    await repos.main.run(["push", "-q", "origin", "dev~1:refs/heads/v0.27.0"]);
    await expect(release.releasePush(project.id, "v0.27.0", "")).rejects.toThrow(/isn't newer/);
  });

  it("returns the GitHub URL when origin is GitHub (push itself goes through a local mirror via insteadOf)", async () => {
    await setup();
    await repos.commit(repos.main, "a.txt", "1");
    // Never touch the network: rewrite the GitHub URL to the bare temp origin.
    await repos.main.run(["config", `url.${repos.origin.replace(/\\/g, "/")}.insteadOf`, "https://github.com/someone/game.git"]);
    await repos.main.run(["remote", "set-url", "origin", "https://github.com/someone/game.git"]);
    const r = await release.releasePush(project.id, "v0.27.0", "");
    expect(r.url).toBe("https://github.com/someone/game/tree/v0.27.0");
    expect(await repos.gitFor(repos.origin).revParse("v0.27.0")).toBe(r.commit);
  });
});

describe("githubBranchUrl", () => {
  it.each([
    ["https://github.com/mattyhill412/loomwork.git", "https://github.com/mattyhill412/loomwork/tree/v0.5.0"],
    ["https://github.com/mattyhill412/loomwork", "https://github.com/mattyhill412/loomwork/tree/v0.5.0"],
    ["https://user@github.com/o/r.git", "https://github.com/o/r/tree/v0.5.0"],
    ["git@github.com:mattyhill412/loomwork.git", "https://github.com/mattyhill412/loomwork/tree/v0.5.0"],
    ["ssh://git@github.com/o/r.git", "https://github.com/o/r/tree/v0.5.0"],
    ["https://gitlab.com/o/r.git", undefined],
    ["D:\\repos\\origin.git", undefined],
    [null, undefined],
  ])("%s", (remote, want) => {
    expect(githubBranchUrl(remote, "v0.5.0")).toBe(want);
  });
});

describe("plainPushError", () => {
  const gitErr = (stderr: string) => new GitError(["git", "push"], 128, stderr);
  it("explains auth, offline, rejected and existing versions in plain English", () => {
    expect(plainPushError(gitErr("fatal: could not read Username for 'https://github.com': terminal prompts disabled"), "v1.0.0")).toMatch(/didn't accept your sign-in/);
    expect(plainPushError(gitErr("ERROR: Permission to o/r.git denied. Permission denied (publickey)."), "v1.0.0")).toMatch(/sign-in/);
    expect(plainPushError(gitErr("fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com"), "v1.0.0")).toMatch(/Couldn't reach GitHub/);
    expect(plainPushError(gitErr(" ! [rejected]        abc -> v1.0.0 (stale info)"), "v1.0.0")).toMatch(/rejected the push of v1\.0\.0/);
    expect(plainPushError(new GitRefusedError("v1.0.0 already exists on origin"), "v1.0.0")).toBe("v1.0.0 is already on GitHub. Pick a newer version.");
    expect(plainPushError(gitErr("fatal: something odd"), "v1.0.0")).toBe("The push failed: something odd");
  });
});

describe("ipc", () => {
  it("registers both channels and validates arguments", async () => {
    await setup();
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    registerReleaseIpc({ handle: (c, l) => void handlers.set(c, l) }, release);
    expect([...handlers.keys()].sort()).toEqual(["release:preview", "release:push"]);
    expect(() => handlers.get("release:preview")!(null, "")).toThrow(/projectId/);
    expect(() => handlers.get("release:push")!(null, project.id, "v1.0.0", 3)).toThrow(/notes/);
    const pv = (await handlers.get("release:preview")!(null, project.id)) as { latest: string };
    expect(pv.latest).toBe("v0.26.1a");
  });
});

describe("release ignored paths", () => {
  it("an ignored modified file doesn't block and is listed as a warning; a non-ignored one still blocks", async () => {
    await setup();
    await repos.commit(repos.main, "a.txt", "1");
    writeFileSync(join(repos.main.repoPath, "CLAUDE.md"), "mine, kept uncommitted");
    store.settings.set(ignoredPathsKey(project.id), ["CLAUDE.md"]);
    let pv = await release.releasePreview(project.id);
    expect(pv.blockers).toEqual([]);
    expect(pv.warnings).toContain("Ignored for releases: CLAUDE.md (modified)");
    expect(pv.uncommitted).toBeUndefined();

    writeFileSync(join(repos.main.repoPath, "a.txt"), "changed");
    pv = await release.releasePreview(project.id);
    expect(pv.blockers).toEqual([expect.stringMatching(/uncommitted changes: a\.txt \(modified\)\. Commit/)]);
    expect(pv.uncommitted).toEqual([{ path: "a.txt", status: "modified" }]);
    expect(pv.warnings).toContain("Ignored for releases: CLAUDE.md (modified)");
  });

  it("a folder prefix ignores everything inside it, but not lookalike names", async () => {
    await setup();
    mkdirSync(join(repos.main.repoPath, "Desc"));
    await repos.commit(repos.main, "Desc/v1", "1");
    await repos.commit(repos.main, "Descriptions.txt", "1");
    writeFileSync(join(repos.main.repoPath, "Desc", "v1"), "draft");
    writeFileSync(join(repos.main.repoPath, "Desc", "new.md"), "untracked, inside the ignored folder");
    store.settings.set(ignoredPathsKey(project.id), ["Desc/"]);
    let pv = await release.releasePreview(project.id);
    expect(pv.blockers).toEqual([]);
    expect(pv.warnings).toContain("Ignored for releases: Desc/v1 (modified)");
    expect(pv.warnings.join(" ")).not.toMatch(/untracked/);

    writeFileSync(join(repos.main.repoPath, "Descriptions.txt"), "changed");
    pv = await release.releasePreview(project.id);
    expect(pv.blockers).toEqual([expect.stringMatching(/uncommitted changes: Descriptions\.txt \(modified\)\. Commit/)]);
  });
});
