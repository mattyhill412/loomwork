// The Git view's read-only overview of a project's repo. No checkout, merge, commit or push here.
import { stat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type { GitBranchInfo, GitFetchErrorKind, GitOverview, GitViewApi } from "@shared/release";
import type { GitStatusApi } from "@shared/wave17";
import { GitError, parseStatusV2, type GitClient } from "../git";
import { COMMIT_FORMAT, githubWebUrl, parseCommits, parsePorcelainV1, parseRefs, REF_FIELDS, REF_FIELDS_AB } from "./parse";
import { PRODUCT_NAME } from "@shared/wave14";

export interface GitViewDeps {
  getProject(id: string): { path: string } | null | undefined;
  git(path: string): GitClient;
}

/** A failed `git fetch`, sorted into a kind the view can explain. */
export class GitFetchError extends Error {
  readonly name = "GitFetchError";
  constructor(
    readonly kind: GitFetchErrorKind,
    message: string,
  ) {
    super(message);
  }
}

const AUTH = /authentication failed|could not read (username|password)|permission denied|terminal prompts disabled|returned error: 40[13]|repository not found|invalid username or password/i;
const OFFLINE = /could not resolve host|failed to connect|connection (timed out|refused|reset)|network is unreachable|operation timed out|unable to access|ssl_connect|couldn't connect/i;

/** Turns git fetch's stderr into one plain sentence. */
export function classifyFetchError(stderr: string): GitFetchError {
  if (AUTH.test(stderr)) return new GitFetchError("auth", "GitHub didn't accept your sign-in. Sign in to git for this account in your terminal, then try again.");
  if (OFFLINE.test(stderr)) return new GitFetchError("offline", "Couldn't reach GitHub. Check your internet connection and try again.");
  const first = stderr
    .split(/\r?\n/)
    .map((l) => l.replace(/^(fatal|error):\s*/, "").trim())
    .find(Boolean);
  return new GitFetchError("other", first ? `Couldn't fetch: ${first.replace(/\.$/, "")}.` : "Couldn't fetch. Please try again.");
}

const empty = (projectId: string): GitOverview => ({
  projectId,
  isRepo: false,
  branch: null,
  remoteUrl: null,
  remoteWebUrl: null,
  branches: [],
  versions: [],
  commits: [],
  changes: [],
  fetchedAt: null,
});

export function createGitView(deps: GitViewDeps): GitViewApi & GitStatusApi {
  function client(projectId: string): GitClient {
    const p = deps.getProject(projectId);
    if (!p) throw new Error(`That project isn't in ${PRODUCT_NAME} any more`);
    return deps.git(p.path);
  }

  async function overview(projectId: string, g: GitClient): Promise<GitOverview> {
    let top;
    try {
      top = await g.exec(["rev-parse", "--is-inside-work-tree", "--git-common-dir"]);
    } catch {
      return empty(projectId); // the folder is gone, or git couldn't start
    }
    if (top.code !== 0 || !top.stdout.startsWith("true")) return empty(projectId);
    const commonRaw = top.stdout.split(/\r?\n/)[1]?.trim() || ".git";
    const commonDir = isAbsolute(commonRaw) ? commonRaw : resolve(g.repoPath, commonRaw);

    const refsArgs = (fmt: string): string[] => ["for-each-ref", `--format=${fmt}`, "refs/heads", "refs/remotes/origin"];
    const refsOut = g.exec(["show-ref", "--verify", "--quiet", "refs/heads/dev"]).then(async (r) => {
      const dev = r.code === 0;
      if (dev) {
        const ab = await g.exec(refsArgs(REF_FIELDS_AB));
        if (ab.code === 0) return { out: ab.stdout, needsAheadBehind: false };
      }
      return { out: await g.run(refsArgs(REF_FIELDS)), needsAheadBehind: dev }; // older git has no ahead-behind atom
    });
    const [refs, remote, log, status, fetchedAt] = await Promise.all([
      refsOut,
      g.exec(["config", "--get", "remote.origin.url"]),
      g.exec(["log", "-n50", `--format=${COMMIT_FORMAT}`, "HEAD", "--"]), // fails on a repo with no commits yet
      g.run(["--no-optional-locks", "status", "--porcelain=v1", "-z"]), // no index refresh write: safe while workers run git
      stat(join(commonDir, "FETCH_HEAD")).then(
        (s) => s.mtime.toISOString(),
        () => null,
      ),
    ]);
    const parsed = parseRefs(refs.out);
    if (refs.needsAheadBehind) await fillAheadBehind(g, parsed.branches);
    const remoteUrl = remote.code === 0 ? remote.stdout.trim() || null : null;
    // A repo with no commits has a branch, but no ref for it yet.
    const unborn = log.code !== 0 && !parsed.branch ? await g.exec(["symbolic-ref", "--quiet", "--short", "HEAD"]) : null;
    return {
      projectId,
      isRepo: true,
      branch: parsed.branch ?? (unborn?.code === 0 ? unborn.stdout.trim() : null),
      remoteUrl,
      remoteWebUrl: githubWebUrl(remoteUrl),
      branches: parsed.branches,
      versions: parsed.versions,
      commits: log.code === 0 ? parseCommits(log.stdout) : [],
      changes: parsePorcelainV1(status),
      fetchedAt,
    };
  }

  /** Fallback for git older than 2.41 (no `%(ahead-behind)`): one rev-list per task branch. */
  async function fillAheadBehind(g: GitClient, branches: GitBranchInfo[]): Promise<void> {
    await Promise.all(
      branches
        .filter((b) => b.kind === "task")
        .map(async (b) => {
          const r = await g.exec(["rev-list", "--left-right", "--count", `refs/heads/${b.name}...refs/heads/dev`, "--"]);
          const m = /^(\d+)\s+(\d+)/.exec(r.stdout.trim());
          if (r.code === 0 && m) [b.ahead, b.behind] = [+m[1], +m[2]];
        }),
    );
  }

  return {
    async gitStatus(projectId) {
      const g = client(projectId);
      const r = await g.exec(["--no-optional-locks", "status", "--porcelain=v2", "--branch", "-z"]).catch(() => null);
      if (r?.code !== 0) return { isRepo: false, branch: null, changed: false }; // no repo, no folder, or no git
      const s = parseStatusV2(r.stdout);
      return { isRepo: true, branch: s.branch, changed: s.changes.length > 0 };
    },
    async gitOverview(projectId) {
      return overview(projectId, client(projectId));
    },
    async gitFetch(projectId) {
      const g = client(projectId);
      const before = await overview(projectId, g);
      if (!before.isRepo) return before;
      if (!before.remoteUrl) return { ...before, fetchError: "This project has no remote to fetch from yet.", fetchErrorKind: "no-remote" };
      try {
        await g.fetch("origin");
      } catch (e) {
        const err = classifyFetchError(e instanceof GitError ? e.stderr : String(e));
        return { ...(await overview(projectId, g)), fetchError: err.message, fetchErrorKind: err.kind };
      }
      return overview(projectId, g);
    },
  };
}
