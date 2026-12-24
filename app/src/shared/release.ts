// Wave 5 contract: builds, releases (version branches) and the Git view. Append-only.
import type { Bump } from "./version";

// ---------- builds (task: builds) ----------

export type BuildStatus = "queued" | "running" | "ok" | "failed" | "cancelled";

export interface TestCounts {
  passed: number;
  failed: number;
  skipped: number;
}

export interface BuildInfo {
  id: number;
  projectId: string;
  /** The version this build was made for, if it was built for a release; otherwise null. */
  version: string | null;
  /** Full commit sha of dev that was built. */
  commit: string;
  status: BuildStatus;
  startedAt: string;
  finishedAt: string | null;
  /** Absolute path of the built player exe, when ok. */
  exePath?: string;
  /** Total size of the build folder in bytes. */
  sizeBytes?: number;
  tests?: { edit?: TestCounts; play?: TestCounts };
  /** Absolute paths of PNG screenshots captured from the built game. */
  screenshots: string[];
  /** Plain-English reason, when failed. */
  error?: string;
  logPath?: string;
  /** Where a running build is (builds task, optional): shown as the live stage line. */
  stage?: BuildStage;
}

/** Stages of a running build, in order (builds task). */
export type BuildStage =
  | "preparing"
  | "testing-edit"
  | "testing-play"
  | "building"
  | "screenshots"
  /** merge-safety (Wave 6): queued behind a merge that holds the integration copy. */
  | "waiting-for-merge";

export interface BuildStartOptions {
  /** Run EditMode + PlayMode tests before building (default true). */
  runTests?: boolean;
  /** Tag the build with the version it's for (set by releases). */
  version?: string;
}

export interface BuildApi {
  buildsList(projectId: string): Promise<BuildInfo[]>;
  /** Starts a player build of dev's current commit (in the integration worktree, never the main checkout). Resolves when queued. */
  buildsStart(projectId: string, opts?: BuildStartOptions): Promise<BuildInfo>;
  buildsCancel(buildId: number): Promise<void>;
  /** Launches the newest successful build's exe. Rejects with a plain message if there is none. */
  buildsPlayLatest(projectId: string): Promise<void>;
  /** Push updates (main → renderer). */
  onBuildUpdate(listener: (b: BuildInfo) => void): () => void;
}

export const BuildChannels = {
  list: "builds:list",
  start: "builds:start",
  cancel: "builds:cancel",
  playLatest: "builds:playLatest",
  /** Push channel. Payload: BuildInfo. */
  update: "builds:update",
} as const;

// ---------- releases (task: releases) ----------

export interface ReleaseCommit {
  sha: string;
  subject: string;
  /** The wave whose merge brought this commit in, when known. */
  waveN?: number;
}

export interface ReleasePreview {
  projectId: string;
  /** Highest version branch on origin, e.g. "v0.26.1a", or null. */
  latest: string | null;
  /** Commits on dev since `latest`, newest first. */
  commits: ReleaseCommit[];
  /** The commander's suggestion: the biggest bump among the shipped waves and commits since `latest`. */
  suggested: { bump: Bump; next: string; why: string };
  /** Draft release notes (Markdown), plain English. */
  notes: string;
  /** Reasons the push is blocked, e.g. "The latest build failed" or "dev has uncommitted changes". Empty = ready. */
  blockers: string[];
  /** Non-blocking warnings, e.g. "No build of this commit yet". */
  warnings: string[];
}

export interface ReleasePushResult {
  version: string;
  commit: string;
  /** Web URL of the pushed branch, when the remote is GitHub. */
  url?: string;
}

export interface ReleaseApi {
  releasePreview(projectId: string): Promise<ReleasePreview>;
  /** Pushes dev to origin as `version` (a new branch; never pushes dev itself). Refuses if blockers exist, the version isn't newer than latest, or the branch already exists. */
  releasePush(projectId: string, version: string, notes: string): Promise<ReleasePushResult>;
}

export const ReleaseChannels = {
  preview: "release:preview",
  push: "release:push",
} as const;

// ---------- git view (task: git-view) ----------

export interface GitBranchInfo {
  name: string;
  current: boolean;
  sha: string;
  /** e.g. "task/seeds-w27" worktree branches are flagged so the view can group them. */
  kind: "dev" | "main" | "task" | "version" | "other";
  ahead?: number;
  behind?: number;
}

export interface GitCommitInfo {
  sha: string;
  subject: string;
  author: string;
  date: string;
  /** Branch / version names pointing at this commit. */
  refs: string[];
  isMerge: boolean;
}

export interface GitChange {
  path: string;
  /** Porcelain-style status in plain words: "modified", "added", "deleted", "renamed", "untracked". */
  status: string;
}

export interface GitOverview {
  projectId: string;
  branch: string | null;
  remoteUrl: string | null;
  branches: GitBranchInfo[];
  /** Version branches on origin, newest first. */
  versions: { name: string; sha: string }[];
  /** Recent commits on the current branch, newest first. */
  commits: GitCommitInfo[];
  changes: GitChange[];
  fetchedAt: string | null;
}

export interface GitViewApi {
  gitOverview(projectId: string): Promise<GitOverview>;
  /** `git fetch origin`, then a fresh overview. */
  gitFetch(projectId: string): Promise<GitOverview>;
}

export const GitViewChannels = {
  overview: "gitview:overview",
  fetch: "gitview:fetch",
} as const;

// ---------- git view: optional extras (task: git-view) ----------
// Appended with interface merging so the shapes above stay as they are.

export interface GitOverview {
  /** False when the project folder isn't a git repository (everything else is then empty). */
  isRepo?: boolean;
  /** The remote's GitHub web page, when origin is on GitHub. */
  remoteWebUrl?: string | null;
  /** Set by `gitFetch` when the fetch failed: a plain-English reason. The rest is the local overview. */
  fetchError?: string;
  /** What kind of fetch failure it was, so the view can pick its wording. */
  fetchErrorKind?: GitFetchErrorKind;
}

export type GitFetchErrorKind = "offline" | "auth" | "no-remote" | "other";

export interface GitCommitInfo {
  /** The rest of the commit message after the subject, trimmed. */
  body?: string;
}

export interface GitChange {
  /** The old path, for renames and copies. */
  from?: string;
}

// --- releases task: optional additions (append-only). ---

/** One version pushed from Greenlight (saved in settings under `releases.<projectId>`). */
export interface ReleaseRecord {
  version: string;
  commit: string;
  notes: string;
  pushedAt: string;
  url?: string;
}

export interface ReleasePreview {
  /** Versions pushed from Greenlight for this project, newest first. */
  history?: ReleaseRecord[];
}

// --- git-extras task: optional additions (append-only). ---

export interface ReleasePreview {
  /** Uncommitted tracked changes that block the push (ignored paths left out), so the view can offer "Ignore for releases". */
  uncommitted?: GitChange[];
}
