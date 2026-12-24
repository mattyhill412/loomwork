import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { git } from "../git";
import { createGithubRepo, ghRepoCreateArgs, ignoreBlock, missingIgnores, parseLargeFiles, REPO_ERRORS, slugifyRepoName, type RepoProject } from "./repo";
import { fakeGh, type FakeGh } from "./testkit";

const SIGNED_IN = { stdout: "github.com\n  ✓ Logged in to github.com account octo (keyring)\n  - Active account: true\n" };
const SIGNED_OUT = { stderr: "You are not logged into any GitHub hosts.\n", code: 1 };
const UNITY = ["Library/", "Temp/", "Logs/", "UserSettings/"];

function repo(folder = "My Game", branch = "dev"): string {
  const dir = join(mkdtempSync(join(tmpdir(), "gl-repo-")), folder);
  const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
  execFileSync("git", ["init", "-q", "-b", branch, dir]);
  g("config", "user.name", "Test");
  g("config", "user.email", "test@example.com");
  writeFileSync(join(dir, "README.md"), "hi\n");
  g("add", ".");
  g("commit", "-q", "-m", "first");
  return dir;
}

function setup(dir: string, opts: { engine?: string; gh?: FakeGh | null; enabled?: boolean } = {}) {
  const gh = opts.gh === undefined ? fakeGh() : opts.gh;
  const project: RepoProject = { id: "p1", path: dir, engine: opts.engine ?? "unity" };
  const svc = createGithubRepo({
    getProject: (id) => (id === "p1" ? project : null),
    git: (p) => git(p),
    locate: async () => gh?.cmd ?? null,
    enabled: opts.enabled,
  });
  return { svc, gh };
}

const gitOut = (dir: string, ...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();

describe("helpers", () => {
  it("slugifies folder names", () => {
    expect(slugifyRepoName("My Game")).toBe("my-game");
    expect(slugifyRepoName("  Pocket Orchard!! (v2) ")).toBe("pocket-orchard-v2");
    expect(slugifyRepoName("Café_Plum.Tower")).toBe("cafe_plum.tower");
    expect(slugifyRepoName("!!!")).toBe("my-game");
  });
  it("builds the gh repo create args, --push only when asked", () => {
    expect(ghRepoCreateArgs({ name: "game", visibility: "private", push: false }, "D:\\g")).toEqual(["repo", "create", "game", "--private", "--source", "D:\\g", "--remote", "origin"]);
    expect(ghRepoCreateArgs({ name: "game", visibility: "public", description: " A\nfarm  game ", push: true }, "D:\\g")).toEqual([
      "repo", "create", "game", "--public", "--source", "D:\\g", "--remote", "origin", "--description", "A farm game", "--push",
    ]);
    expect(() => ghRepoCreateArgs({ name: "--help", visibility: "private", push: false }, "D:\\g")).toThrow(REPO_ERRORS.badName); // never a flag
    expect(() => ghRepoCreateArgs({ name: "a b", visibility: "private", push: false }, "D:\\g")).toThrow(REPO_ERRORS.badName);
  });
  it("finds missing Unity ignores in all the usual spellings", () => {
    expect(missingIgnores("", UNITY)).toEqual(UNITY);
    expect(missingIgnores("/[Ll]ibrary/\n/[Tt]emp/\n/[Ll]ogs/\n/[Uu]ser[Ss]ettings/\n", UNITY)).toEqual([]);
    expect(missingIgnores("Library\r\n**/Temp/\nLogs/*\n# UserSettings/\n", UNITY)).toEqual(["UserSettings/"]);
    expect(missingIgnores("!Library/\nAssets/Library/\n", UNITY)).toEqual(UNITY);
    expect(missingIgnores("library/\n", ["Library/"])).toEqual([]);
  });
  it("appends a tidy block", () => {
    expect(ignoreBlock("", ["Library/"])).toBe("# Added by Loomwork: Unity rebuilds these on every machine\n/Library/\n");
    expect(ignoreBlock("*.log", ["Temp/", "Logs/"])).toBe("\n\n# Added by Loomwork: Unity rebuilds these on every machine\n/Temp/\n/Logs/\n");
  });
  it("parses ls-tree sizes, biggest first", () => {
    const out = ["100644 blob aaa  150000000\tAssets/Big.psd", "100644 blob bbb       12\tREADME.md", "160000 commit ccc       -\tsub", "100644 blob ddd 104857601\tmy file.wav", ""].join("\0");
    expect(parseLargeFiles(out)).toEqual([
      { path: "Assets/Big.psd", sizeBytes: 150000000 },
      { path: "my file.wav", sizeBytes: 104857601 },
    ]);
  });
});

describe("info", () => {
  it("reads origin, branch, suggested name, missing ignores and gh state", async () => {
    const dir = repo();
    const { svc, gh } = setup(dir);
    gh!.set({ "auth status": SIGNED_IN });
    const i = await svc.info("p1");
    expect(i).toEqual({
      projectId: "p1",
      gh: { installed: true, signedIn: true, login: "octo" },
      origin: null,
      slug: null,
      url: null,
      suggestedName: "my-game",
      branch: "dev",
      missingIgnores: UNITY,
      largeFiles: [],
    });
    execFileSync("git", ["remote", "add", "origin", "https://github.com/octo/my-game.git"], { cwd: dir });
    expect(await svc.info("p1")).toMatchObject({ origin: "https://github.com/octo/my-game.git", slug: "octo/my-game", url: "https://github.com/octo/my-game" });
  });
  it("non-Unity projects need no ignores; under smoke gh is never run", async () => {
    const { svc, gh } = setup(repo(), { engine: "godot", enabled: false });
    const i = await svc.info("p1");
    expect(i.missingIgnores).toEqual([]);
    expect(i.gh).toEqual({ installed: false, signedIn: false });
    expect(gh!.calls()).toEqual([]);
  });
  it("warns about tracked files over 100 MB on dev", async () => {
    const dir = repo();
    // A sparse 101 MB file: instant to write, and git stores it compressed.
    const big = join(dir, "Huge.bin");
    writeFileSync(big, "");
    const { truncateSync } = await import("node:fs");
    truncateSync(big, 101 * 1024 * 1024);
    execFileSync("git", ["add", "Huge.bin"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "big"], { cwd: dir });
    const { svc } = setup(dir, { gh: null });
    expect((await svc.info("p1")).largeFiles).toEqual([{ path: "Huge.bin", sizeBytes: 101 * 1024 * 1024 }]);
  }, 30_000);
});

describe("add ignores", () => {
  it("appends the missing folders and commits only .gitignore on dev", async () => {
    const dir = repo();
    writeFileSync(join(dir, ".gitignore"), "/[Ll]ibrary/\n*.log");
    writeFileSync(join(dir, "other.txt"), "x");
    execFileSync("git", ["add", "other.txt"], { cwd: dir }); // staged, must not be committed
    const { svc } = setup(dir, { gh: null });
    const i = await svc.addIgnores("p1");
    expect(i.missingIgnores).toEqual([]);
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toBe("/[Ll]ibrary/\n*.log\n\n# Added by Loomwork: Unity rebuilds these on every machine\n/Temp/\n/Logs/\n/UserSettings/\n");
    expect(gitOut(dir, "log", "-1", "--format=%s")).toBe("Ignore Unity's Temp, Logs, UserSettings folders");
    expect(gitOut(dir, "show", "--name-only", "--format=", "HEAD")).toBe(".gitignore");
    expect(gitOut(dir, "diff", "--cached", "--name-only")).toBe("other.txt");
    await expect(svc.addIgnores("p1")).rejects.toThrow(REPO_ERRORS.nothingToAdd);
  });
  it("refuses off dev", async () => {
    const dir = repo("g", "main");
    const { svc } = setup(dir, { gh: null });
    await expect(svc.addIgnores("p1")).rejects.toThrow(REPO_ERRORS.notDev);
    expect(gitOut(dir, "rev-list", "--count", "HEAD")).toBe("1");
  });
});

describe("create", () => {
  it("runs gh repo create without --push by default", async () => {
    const dir = repo();
    const { svc, gh } = setup(dir);
    gh!.set({ "auth status": SIGNED_IN, "repo create": { stdout: "https://github.com/octo/my-game\n" } });
    const r = await svc.create({ projectId: "p1", name: "my-game", visibility: "private", push: false });
    expect(r).toEqual({ slug: "octo/my-game", url: "https://github.com/octo/my-game", pushed: false, message: "Connected to github.com/octo/my-game" });
    expect(gh!.calls().map((c) => c.argv)).toEqual([
      ["auth", "status", "--hostname", "github.com"],
      ["repo", "create", "my-game", "--private", "--source", dir, "--remote", "origin"],
    ]);
  });
  it("with Upload now: --push, and only from dev", async () => {
    const dir = repo();
    const { svc, gh } = setup(dir);
    gh!.set({ "auth status": SIGNED_IN, "repo create": { stdout: "" } });
    const r = await svc.create({ projectId: "p1", name: "game", visibility: "public", description: "Farm", push: true });
    expect(r).toMatchObject({ slug: "octo/game", pushed: true });
    expect(gh!.calls()[1]!.argv).toEqual(["repo", "create", "game", "--public", "--source", dir, "--remote", "origin", "--description", "Farm", "--push"]);

    const other = setup(repo("x", "main"));
    other.gh!.set({ "auth status": SIGNED_IN, "repo create": { stdout: "" } });
    await expect(other.svc.create({ projectId: "p1", name: "x", visibility: "private", push: true })).rejects.toThrow(REPO_ERRORS.pushNeedsDev);
    expect(other.gh!.calls().some((c) => c.argv[0] === "repo")).toBe(false);
  });
  it("prefers the origin gh added", async () => {
    const dir = repo();
    const gh = fakeGh();
    gh.set({ "auth status": SIGNED_IN, "repo create": { stdout: "" } });
    // Fake gh can't add the remote, so add it during the call by wrapping git.
    const wrapped = createGithubRepo({
      getProject: () => ({ id: "p1", path: dir, engine: "unity" }),
      git: (p) => {
        const g = git(p);
        let configCalls = 0;
        return {
          exec: async (args: string[]) => {
            if (args[0] === "config" && ++configCalls === 2) execFileSync("git", ["remote", "add", "origin", "git@github.com:Octo-Org/real.git"], { cwd: dir });
            return g.exec(args);
          },
        };
      },
      locate: async () => gh.cmd,
    });
    expect((await wrapped.create({ projectId: "p1", name: "real", visibility: "private", push: false })).slug).toBe("Octo-Org/real");
  });
  it("refuses when origin already exists, without running gh", async () => {
    const dir = repo();
    execFileSync("git", ["remote", "add", "origin", "https://github.com/octo/old.git"], { cwd: dir });
    const { svc, gh } = setup(dir);
    gh!.set({ "auth status": SIGNED_IN });
    await expect(svc.create({ projectId: "p1", name: "x", visibility: "private", push: false })).rejects.toThrow(REPO_ERRORS.hasOrigin("https://github.com/octo/old.git"));
    expect(gh!.calls()).toEqual([]);
  });
  it("signed out or no gh: points to Settings → GitHub", async () => {
    const out = setup(repo());
    out.gh!.set({ "auth status": SIGNED_OUT });
    await expect(out.svc.create({ projectId: "p1", name: "x", visibility: "private", push: false })).rejects.toThrow(REPO_ERRORS.signedOut);
    expect(out.gh!.calls().map((c) => c.argv[0])).toEqual(["auth"]);
    await expect(setup(repo(), { gh: null }).svc.create({ projectId: "p1", name: "x", visibility: "private", push: false })).rejects.toThrow(/Settings → GitHub/);
  });
  it("reports gh's error and rejects bad names", async () => {
    const { svc, gh } = setup(repo());
    gh!.set({ "auth status": SIGNED_IN, "repo create": { stderr: "GraphQL: Name already exists on this account\n", code: 1 } });
    await expect(svc.create({ projectId: "p1", name: "x", visibility: "private", push: false })).rejects.toThrow("GitHub didn't create the repo: GraphQL: Name already exists on this account");
    await expect(svc.create({ projectId: "p1", name: "bad name", visibility: "private", push: false })).rejects.toThrow(REPO_ERRORS.badName);
  });
});
