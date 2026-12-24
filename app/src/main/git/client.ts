// Typed wrapper over the git CLI. Every call goes through execFile with an argument array, never a shell string.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseVersion, sortVersionsDesc } from "@shared/version";
import { GitError, GitRefusedError } from "./errors";
import { isSquashMerged } from "./squash"; // wip-commits
import {
  LOG_FORMAT,
  parseLog,
  parseLsRemoteHeads,
  parseNumstat,
  parseStatusV2,
  parseWorktreeList,
  type Commit,
  type DiffStat,
  type RemoteHead,
  type Status,
  type Worktree,
} from "./parse";
import { PRODUCT_NAME } from "@shared/wave14";
import { desktopOs } from "@shared/wave16";
import { pathPending } from "../paths/shellPath";
import { resolveGit } from "./macGit";

let defaultGitPath = "git";

const GIT_MISSING_WINDOWS =
  `Git isn't installed, or isn't on PATH. Install Git for Windows (https://git-scm.com/download/win), then restart ${PRODUCT_NAME}.`;
const GIT_MISSING_MAC = "Git isn't installed. Open Terminal, run xcode-select --install and follow the steps, then try again.";

export const gitMissingMessage = (platform: string): string => (desktopOs(platform) === "mac" ? GIT_MISSING_MAC : GIT_MISSING_WINDOWS);

/** Shown when git can't be started at all. */
export const GIT_MISSING_MESSAGE = gitMissingMessage(process.platform);

/** Sets the git executable used by clients created without an explicit `gitPath`. */
export function setGitExecutable(path: string): void {
  defaultGitPath = path;
}

export function getGitExecutable(): string {
  return defaultGitPath;
}

export interface GitOptions {
  /** The git executable. Defaults to `setGitExecutable()`'s value, which is `git` on PATH. */
  gitPath?: string;
  /** Extra environment variables for every call (merged over process.env). */
  env?: Record<string, string>;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type MergeResult = { ok: true; commit: string } | { ok: false; conflicts: string[] };

export interface AheadBehind {
  /** Commits on `a` that aren't on `b`. */
  ahead: number;
  /** Commits on `b` that aren't on `a`. */
  behind: number;
}

/** Refuses ref names and remotes that git could read as options. */
function arg(value: string, what: string): string {
  if (!value || value.startsWith("-")) throw new GitRefusedError(`Invalid ${what}: ${JSON.stringify(value)}`);
  return value;
}

export class GitClient {
  readonly repoPath: string;
  private readonly gitPath: string;
  private readonly extraEnv: Record<string, string>;

  constructor(repoPath: string, opts: GitOptions = {}) {
    this.repoPath = resolve(repoPath);
    this.gitPath = opts.gitPath ?? defaultGitPath;
    this.extraEnv = {
      // Never block on a credential or editor prompt, and keep messages in English for parsing.
      GIT_TERMINAL_PROMPT: "0",
      GIT_MERGE_AUTOEDIT: "no",
      LC_ALL: "C",
      ...opts.env,
    };
  }

  /** Runs git and returns the exit code and output without throwing on a non-zero exit. */
  exec(args: string[]): Promise<RunResult> {
    if (process.platform !== "darwin") return this.start(this.gitPath, args);
    return this.execOnMac(args);
  }

  /** Waits for PATH, and never starts the /usr/bin/git stub (it opens an install dialog every time). */
  private async execOnMac(args: string[]): Promise<RunResult> {
    await pathPending();
    const path = await resolveGit(this.gitPath);
    if (path !== null) return this.start(path, args);
    const e = new GitError([this.gitPath, ...args], null, GIT_MISSING_MESSAGE);
    e.message = GIT_MISSING_MESSAGE;
    throw e;
  }

  private start(gitPath: string, args: string[]): Promise<RunResult> {
    const full = ["-c", "core.quotepath=false", ...args];
    return new Promise((res, rej) => {
      execFile(
        gitPath,
        full,
        { cwd: this.repoPath, env: { ...process.env, ...this.extraEnv }, maxBuffer: 256 * 1024 * 1024, windowsHide: true, encoding: "utf8" },
        (err, stdout, stderr) => {
          if (!err) return res({ code: 0, stdout, stderr });
          const code = (err as { code?: unknown }).code;
          if (typeof code === "number") return res({ code, stdout, stderr });
          const e = new GitError([this.gitPath, ...full], null, stderr || String(err.message), stdout);
          // spawn ENOENT means git itself is missing, unless the folder we run in is the thing that's gone.
          if (code === "ENOENT" && existsSync(this.repoPath)) e.message = GIT_MISSING_MESSAGE;
          rej(e);
        },
      );
    });
  }

  /** Runs git and returns stdout, throwing a GitError on a non-zero exit. */
  async run(args: string[]): Promise<string> {
    const r = await this.exec(args);
    if (r.code !== 0) throw new GitError([this.gitPath, ...args], r.code, r.stderr, r.stdout);
    return r.stdout;
  }

  /** Runs a yes/no git command: exit 0 is true, exit 1 is false, anything else throws. */
  private async test(args: string[]): Promise<boolean> {
    const r = await this.exec(args);
    if (r.code === 0) return true;
    if (r.code === 1) return false;
    throw new GitError([this.gitPath, ...args], r.code, r.stderr, r.stdout);
  }

  // --- State ---

  async status(): Promise<Status> {
    return parseStatusV2(await this.run(["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"]));
  }

  async log(ref = "HEAD", n = 50): Promise<Commit[]> {
    return parseLog(await this.run(["log", `-n${Math.max(0, Math.floor(n))}`, `--format=${LOG_FORMAT}`, arg(ref, "ref"), "--"]));
  }

  /** Commits reachable from `to` but not from `from` (`git rev-list --count from..to`). */
  async revCount(from: string, to: string): Promise<number> {
    return Number((await this.run(["rev-list", "--count", `${arg(from, "ref")}..${to}`, "--"])).trim());
  }

  async aheadBehind(a: string, b: string): Promise<AheadBehind> {
    const out = await this.run(["rev-list", "--left-right", "--count", `${arg(a, "ref")}...${b}`, "--"]);
    const [ahead, behind] = out.trim().split(/\s+/).map(Number);
    return { ahead, behind };
  }

  /** The checked-out branch, or null when HEAD is detached. */
  async currentBranch(): Promise<string | null> {
    return (await this.run(["branch", "--show-current"])).trim() || null;
  }

  async branchExists(name: string): Promise<boolean> {
    return this.test(["show-ref", "--verify", "--quiet", `refs/heads/${arg(name, "branch")}`]);
  }

  /** Creates `name` at `base` (default HEAD) without checking it out. */
  async createBranch(name: string, base = "HEAD"): Promise<void> {
    await this.run(["branch", arg(name, "branch"), arg(base, "ref")]);
  }

  /** Resolves a ref to a full commit hash. */
  async revParse(ref: string): Promise<string> {
    return (await this.run(["rev-parse", "--verify", "--end-of-options", `${arg(ref, "ref")}^{commit}`])).trim();
  }

  // --- Worktrees ---

  /**
   * Adds a worktree at `path`. With `base`, creates `branch` from it (fails if the branch exists);
   * without, checks out the existing `branch`.
   */
  async worktreeAdd(path: string, branch: string, base?: string): Promise<void> {
    const abs = resolve(this.repoPath, path);
    if (base !== undefined) await this.run(["worktree", "add", "-b", arg(branch, "branch"), abs, arg(base, "ref")]);
    else await this.run(["worktree", "add", abs, arg(branch, "branch")]);
  }

  async worktreeRemove(path: string, opts: { force?: boolean } = {}): Promise<void> {
    const abs = resolve(this.repoPath, path);
    await this.run(["worktree", "remove", ...(opts.force ? ["--force"] : []), abs]);
  }

  async worktreeList(): Promise<Worktree[]> {
    return parseWorktreeList(await this.run(["worktree", "list", "--porcelain", "-z"]));
  }

  async worktreePrune(): Promise<void> {
    await this.run(["worktree", "prune"]);
  }

  // --- Merging and diffs ---

  /**
   * Merges `branch` into the current branch with a merge commit. On conflict, the merge is aborted
   * (the repo is left as it was) and the conflicting paths are returned.
   */
  async mergeNoFf(branch: string, message: string): Promise<MergeResult> {
    const r = await this.exec(["merge", "--no-ff", "-m", message, "--end-of-options", arg(branch, "branch")]);
    if (r.code === 0) return { ok: true, commit: await this.revParse("HEAD") };
    const conflicts = (await this.run(["diff", "--name-only", "--diff-filter=U", "-z"])).split("\0").filter(Boolean);
    const merging = (await this.exec(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"])).code === 0;
    if (merging) await this.run(["merge", "--abort"]);
    if (conflicts.length > 0) return { ok: false, conflicts };
    throw new GitError([this.gitPath, "merge", "--no-ff", "-m", message, branch], r.code, r.stderr, r.stdout);
  }

  /**
   * True if `branch` is fully merged into `into`: its tip is an ancestor of `into`, or (wip-commits) `into` holds
   * a squashed commit made from exactly that tip.
   */
  async isMerged(branch: string, into: string): Promise<boolean> {
    if (await this.test(["merge-base", "--is-ancestor", arg(branch, "ref"), arg(into, "ref")])) return true;
    return isSquashMerged(this, branch, into);
  }

  /** Per-file line counts for `a...b` (what `b` changed since it branched from `a`). */
  async diffStat(a: string, b: string): Promise<DiffStat> {
    return parseNumstat(await this.run(["diff", "--numstat", "-z", "-M", `${arg(a, "ref")}...${b}`, "--"]));
  }

  /** The unified diff for `a...b`. */
  async diff(a: string, b: string): Promise<string> {
    return this.run(["diff", "-M", `${arg(a, "ref")}...${b}`, "--"]);
  }

  // --- Remotes ---

  async fetch(remote = "origin"): Promise<void> {
    await this.run(["fetch", "--prune", arg(remote, "remote")]);
  }

  async lsRemoteHeads(remote = "origin"): Promise<RemoteHead[]> {
    return parseLsRemoteHeads(await this.run(["ls-remote", "--heads", arg(remote, "remote")]));
  }

  /** Version branch names on the remote, newest first. */
  async remoteVersions(remote = "origin"): Promise<string[]> {
    return sortVersionsDesc((await this.lsRemoteHeads(remote)).map((h) => h.name));
  }

  /**
   * Pushes `from` (e.g. `dev`) to a new `refs/heads/<version>` branch on the remote. Refuses names
   * that aren't versions and versions that already exist. Only ever creates the version branch:
   * `from` itself (dev) is never pushed.
   */
  async pushVersion(remote: string, from: string, version: string): Promise<void> {
    arg(remote, "remote");
    if (!parseVersion(version)) throw new GitRefusedError(`Not a version name: ${JSON.stringify(version)} (want vX.Y.Z or vX.Y.Za)`);
    if (/[:+^~\s]/.test(from)) throw new GitRefusedError(`Invalid source ref: ${JSON.stringify(from)}`);
    const existing = await this.lsRemoteHeads(remote);
    if (existing.some((h) => h.name === version)) throw new GitRefusedError(`${version} already exists on ${remote}`);
    const sha = await this.revParse(from);
    const dest = `refs/heads/${version}`;
    // The empty lease means "only if the branch doesn't exist", so a version pushed meanwhile is never overwritten.
    await this.run(["push", "--porcelain", `--force-with-lease=${dest}:`, remote, `${sha}:${dest}`]);
  }
}

/** A git client for the repo (or worktree) at `repoPath`. */
export function git(repoPath: string, opts?: GitOptions): GitClient {
  return new GitClient(repoPath, opts);
}
