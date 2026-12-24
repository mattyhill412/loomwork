// Wave 12 contract (v0.9.4). Append-only. One section per task: add your types ONLY inside your own section.

// ---------- update-download ----------
import { PRODUCT_NAME, UPDATE_ASSET_PATTERNS } from "./wave14";

/** The installer's name on a release (electron-builder.yml `nsis.artifactName`). rebrand: releases up to 1.0.0 also carry the old name. */
export const UPDATE_ASSET_PATTERN: string = UPDATE_ASSET_PATTERNS[0];
/** A real installer is far bigger than this; anything smaller is a broken download. */
export const UPDATE_MIN_BYTES = 50 * 1024 * 1024;
/** Shown when the GitHub CLI is missing or signed out (Download then opens the release page instead). */
export const UPDATE_NEEDS_GH = `Sign in to the GitHub CLI to download updates inside ${PRODUCT_NAME}`;
/** The Install now confirmation. */
export const UPDATE_INSTALL_CONFIRM = `${PRODUCT_NAME} will close and the installer will start. Running workers will stop; you can resume them afterwards.`;

/**
 * idle: nothing downloaded for the latest version yet. downloading: gh is running (no progress; show elapsed).
 * downloaded: the installer passed the checks and can be installed. failed: the download or a check failed (`error`).
 * browser: gh is missing or signed out, so the release page was opened instead (`UPDATE_NEEDS_GH`).
 */
export type UpdateDownloadPhase = "idle" | "downloading" | "downloaded" | "failed" | "browser";

export interface UpdateDownloadState {
  phase: UpdateDownloadPhase;
  /** The version being or already downloaded ("0.9.5"), or null when idle. */
  version: string | null;
  /** When the download started (ISO), for the elapsed timer. */
  startedAt: string | null;
  /** The downloaded installer's full path (phase "downloaded"). */
  file: string | null;
  sizeBytes: number | null;
  /** Plain-English reason (phase "failed" or "browser"). */
  error: string | null;
}

export interface UpdateInstallCheck {
  /** Workers whose agent is queued or running now; they stop when Greenlight closes. */
  runningWorkers: number;
}

export interface UpdateDownloadApi {
  updatesDownloadState(): Promise<UpdateDownloadState>;
  /** Downloads the latest release's installer with the user's GitHub CLI (or opens the release page). Resolves when done; never throws for a failed download. */
  updatesDownload(): Promise<UpdateDownloadState>;
  /** What the Install now confirmation needs to know. */
  updatesInstallCheck(): Promise<UpdateInstallCheck>;
  /** Starts the downloaded installer, detached, then quits Greenlight. Only ever on the user's confirmed click. */
  updatesInstall(): Promise<void>;
  /** Shows the downloaded installer in Explorer. */
  updatesShowDownloaded(): Promise<void>;
  onUpdatesDownload(listener: (s: UpdateDownloadState) => void): () => void;
}

export const UpdateDownloadChannels = {
  state: "updates:downloadState",
  download: "updates:download",
  installCheck: "updates:installCheck",
  install: "updates:install",
  showDownloaded: "updates:showDownloaded",
  update: "updates:downloadUpdate",
} as const;

// ---------- test-fixtures ----------
// The "Slowest test classes" list in Test times. Adds optional fields to the wave 11 fixture groups; no shapes change.

import type { TestPlatform, TestTimeGroup, TestTimes } from "./wave11";

/** A fixture (test class) in the latest full run. `tests` is its test count and `seconds` its summed time. */
export interface TestFixtureTime extends TestTimeGroup {
  /** The fixture's platform. When a class runs in both, the one with more time. Optional: older builds leave it out. */
  platform?: TestPlatform;
  /** Average seconds per test (seconds / tests). Optional: older builds leave it out. */
  avgSec?: number;
}

/** What `testTimes()` returns since v0.9.4: the same shape, with the extra optional fixture fields. */
export interface TestTimesWithFixtures extends TestTimes {
  fixtures: TestFixtureTime[];
}

/** How the Slowest test classes list sorts. */
export type TestFixtureSort = "total" | "average";

// ---------- github-connect ----------

/**
 * Whether the user's own GitHub CLI (`gh`) is installed and signed in. Comes only from `gh auth status`:
 * the signed-in state and the account login are kept, nothing else (never a token).
 */
export interface GithubStatus {
  installed: boolean;
  signedIn: boolean;
  /** The GitHub account login, when signed in. */
  login?: string;
}

/**
 * Where watching a pushed version's GitHub build has got to.
 * - no-gh: gh isn't installed or signed in, so there's nothing to watch.
 * - not-github: the project's remote isn't on GitHub.
 * - waiting: pushed, GitHub hasn't started a build for the branch yet.
 * - building: a run is queued or in progress.
 * - released: the run passed and the GitHub release is out.
 * - built: the run passed but there's no GitHub release named after the version.
 * - failed: the run finished without passing (failure, cancelled, …).
 * - timed-out: 40 minutes passed without the run finishing.
 * - error: gh couldn't be asked (the message says why).
 */
export type ReleaseWatchPhase = "no-gh" | "not-github" | "waiting" | "building" | "released" | "built" | "failed" | "timed-out" | "error";

export interface ReleaseWatchAsset {
  name: string;
}

export interface ReleaseWatch {
  projectId: string;
  version: string;
  phase: ReleaseWatchPhase;
  /** owner/repo on GitHub, when the remote is on GitHub. */
  slug?: string;
  /** ISO time watching started (the push, or the last re-run). Elapsed time is measured from here. */
  startedAt: string;
  /** ISO time of the last change. */
  updatedAt: string;
  /** The Actions run being watched. */
  runId?: number;
  runUrl?: string;
  /** gh's run status (queued, in_progress, completed, …) and conclusion (success, failure, …). */
  runStatus?: string;
  conclusion?: string;
  /** Set when phase is "released". */
  release?: { url: string; publishedAt: string | null; assets: ReleaseWatchAsset[] };
  /** A plain-English line for "error" (and sometimes "timed-out"). */
  message?: string;
}

export const GithubChannels = {
  status: "github:status",
  watchGet: "github:watchGet",
  watchStart: "github:watchStart",
  rerunFailed: "github:rerunFailed",
  /** Push channel, main -> renderer. Payload: ReleaseWatch. */
  watchUpdate: "github:watchUpdate",
} as const;

export interface GithubApi {
  /** Runs `gh auth status` (never `gh auth token` or `gh auth login`). */
  githubStatus(): Promise<GithubStatus>;
  /** The newest build watch for a project (optionally for one version), kept in memory; null if none. */
  githubReleaseWatch(projectId: string, version?: string): Promise<ReleaseWatch | null>;
  /** Starts watching GitHub's build of a version that was just pushed. Returns the first state. */
  githubWatchRelease(projectId: string, version: string): Promise<ReleaseWatch>;
  /** `gh run rerun <id> --failed` for a failed watch, then watches again. */
  githubRerunFailed(projectId: string, version: string): Promise<ReleaseWatch>;
  /** Subscribe to watch changes. Returns an unsubscribe function. */
  onReleaseWatch(listener: (w: ReleaseWatch) => void): () => void;
}

// ---------- github-repo-share ----------

/** Folders a Unity project must keep out of git (they're rebuilt on every machine and can be huge). */
export const UNITY_GITIGNORE_DIRS = ["Library/", "Temp/", "Logs/", "UserSettings/"] as const;
/** GitHub refuses files bigger than this. */
export const GITHUB_FILE_LIMIT_BYTES = 100 * 1024 * 1024;
/** The one-line explainer next to "Invite a friend". */
export const GITHUB_SHARE_EXPLAIN = "Friends need a GitHub account. They'll get an email invite, then can download the game from its Releases page.";
/** The access level invites give: read-only, enough to download releases and get update notices. */
export const GITHUB_INVITE_PERMISSION = "pull";

export type GithubRepoVisibility = "private" | "public";

/** A tracked file over GitHub's size limit (from the dev branch, or HEAD when there's no dev). */
export interface GithubLargeFile {
  path: string;
  sizeBytes: number;
}

/** Everything the "Put this project on GitHub" card needs, read without changing anything. */
export interface GithubRepoInfo {
  projectId: string;
  gh: GithubStatus;
  /** The project's `origin` remote URL, or null when there's none. */
  origin: string | null;
  /** owner/repo when origin is on github.com. */
  slug: string | null;
  /** https://github.com/owner/repo when origin is on github.com. */
  url: string | null;
  /** The default repo name: the project folder's name, slugified. */
  suggestedName: string;
  /** The checked-out branch ("" when unknown). Upload now needs it to be dev. */
  branch: string;
  /** .gitignore entries this engine needs that are missing (Unity: UNITY_GITIGNORE_DIRS). */
  missingIgnores: string[];
  /** Tracked files over GITHUB_FILE_LIMIT_BYTES. */
  largeFiles: GithubLargeFile[];
}

export interface GithubRepoCreateRequest {
  projectId: string;
  name: string;
  visibility: GithubRepoVisibility;
  description?: string;
  /** Upload dev right away (`--push`). Off by default. */
  push: boolean;
}

export interface GithubRepoCreateResult {
  slug: string;
  url: string;
  pushed: boolean;
  /** "Connected to github.com/<login>/<name>". */
  message: string;
}

export interface GithubCollaborator {
  login: string;
  /** gh's role name (read, write, admin, …) when known. */
  role?: string;
  /** True for the repo's owner (can't be removed). */
  owner?: boolean;
}

export interface GithubInvite {
  id: number;
  login: string;
  /** read, write, … */
  permission?: string;
  createdAt?: string;
}

export interface GithubSharing {
  slug: string;
  collaborators: GithubCollaborator[];
  invites: GithubInvite[];
}

export const GithubRepoChannels = {
  info: "githubRepo:info",
  addIgnores: "githubRepo:addIgnores",
  create: "githubRepo:create",
  sharing: "githubRepo:sharing",
  invite: "githubRepo:invite",
  removeCollaborator: "githubRepo:removeCollaborator",
  cancelInvite: "githubRepo:cancelInvite",
} as const;

export interface GithubRepoApi {
  /** Reads the origin, gh's sign-in state, missing .gitignore entries and large files. Changes nothing. */
  githubRepoInfo(projectId: string): Promise<GithubRepoInfo>;
  /** Appends the missing ignores to .gitignore and commits just that file on dev (only on the user's confirmed click). */
  githubRepoAddIgnores(projectId: string): Promise<GithubRepoInfo>;
  /** `gh repo create <name> --private|--public --source <path> --remote origin [--push]`. Refuses when origin exists or gh is signed out. */
  githubRepoCreate(req: GithubRepoCreateRequest): Promise<GithubRepoCreateResult>;
  /** Collaborators and pending invites of the project's GitHub repo. */
  githubSharing(projectId: string): Promise<GithubSharing>;
  /** Invites a GitHub user with read access (GITHUB_INVITE_PERMISSION). Returns the new list. */
  githubInvite(projectId: string, login: string): Promise<GithubSharing>;
  githubRemoveCollaborator(projectId: string, login: string): Promise<GithubSharing>;
  githubCancelInvite(projectId: string, inviteId: number): Promise<GithubSharing>;
}

// ---------- new-project ----------
import type { Project as NewProjectProject } from "./ipc";

/** An engine pack the New project dialog can create a project for (from the engine registry). */
export interface NewProjectEngine {
  id: string;
  label: string;
}

/** An installed Unity editor (from Unity Hub's settings and its editor folders). */
export interface NewProjectEditor {
  version: string;
  path: string;
}

/** A project template an editor ships with. `id` is the template file's path; null means "let Unity add its defaults". */
export interface NewProjectTemplate {
  id: string | null;
  label: string;
}

export interface NewProjectOptions {
  engines: NewProjectEngine[];
  /** Installed editors, the preferred one first (the version your projects use, else the newest 6000.x). */
  editors: NewProjectEditor[];
  /** The version picked by default, or null when no editor is installed. */
  defaultEditor: string | null;
  /** Where the project folder goes by default (the last one used, else Documents\Greenlight Projects). */
  defaultLocation: string;
  /** Where to get Unity Hub. */
  hubUrl: string;
}

/** What the dialog asks main to create. */
export interface NewProjectRequest {
  name: string;
  /** The parent folder; the project folder is made inside it. */
  location: string;
  engine: string;
  editorVersion: string;
  /** A template id from newProjectTemplates, or null for an empty project. */
  template: string | null;
  /** Optional: seeds the wave 1 design text. */
  designDoc?: string;
}

/** Whether the folder a name and location give can be used. */
export interface NewProjectPathCheck {
  folderName: string;
  /** The full path it will create ("" when the name has no usable characters). */
  path: string;
  ok: boolean;
  /** Why not, in plain words. */
  problem: string | null;
}

export type NewProjectStepId = "folder" | "unity" | "ignore" | "git" | "rules" | "register";
export type NewProjectStepState = "pending" | "running" | "done" | "failed";

export interface NewProjectStep {
  id: NewProjectStepId;
  label: string;
  state: NewProjectStepState;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
}

export const NEW_PROJECT_STEPS: { id: NewProjectStepId; label: string }[] = [
  { id: "folder", label: "Make the folder" },
  { id: "unity", label: "Create the Unity project" },
  { id: "ignore", label: "Add .gitignore and .gitattributes" },
  { id: "git", label: "Set up git (main, then dev)" },
  { id: "rules", label: `Add ${PRODUCT_NAME}'s rules to CLAUDE.md` },
  { id: "register", label: `Add the project to ${PRODUCT_NAME}` },
];

export interface NewProjectRun {
  id: string;
  request: NewProjectRequest;
  path: string;
  status: "running" | "failed" | "done" | "deleted";
  steps: NewProjectStep[];
  /** The end of Unity's log when the Unity step failed. */
  logTail: string | null;
  /** Set once the project is in Greenlight. */
  project: NewProjectProject | null;
}

export interface NewProjectApi {
  newProjectOptions(): Promise<NewProjectOptions>;
  /** Templates the chosen editor ships with (the first is the default). Always at least one entry. */
  newProjectTemplates(editorVersion: string): Promise<NewProjectTemplate[]>;
  newProjectCheckPath(location: string, name: string): Promise<NewProjectPathCheck>;
  /** The system folder picker for the location. Null if cancelled. */
  newProjectPickLocation(): Promise<string | null>;
  /** Starts creating. Resolves at once with the run; changes arrive through onNewProjectUpdate. */
  newProjectCreate(req: NewProjectRequest): Promise<NewProjectRun>;
  /** Runs a failed run again from its failed step. */
  newProjectRetry(runId: string): Promise<NewProjectRun>;
  /** Deletes a failed run's folder. */
  newProjectDeleteFolder(runId: string): Promise<NewProjectRun>;
  onNewProjectUpdate(listener: (run: NewProjectRun) => void): () => void;
}

export const NewProjectChannels = {
  options: "newProject:options",
  templates: "newProject:templates",
  checkPath: "newProject:checkPath",
  pickLocation: "newProject:pickLocation",
  create: "newProject:create",
  retry: "newProject:retry",
  deleteFolder: "newProject:deleteFolder",
  update: "newProject:update",
} as const;

export const UNITY_HUB_URL = "https://unity.com/download";

/** A readable folder name from a project name: Windows-safe, spaces kept. Empty if nothing usable is left. */
export function projectFolderName(name: string): string {
  let s = name
    .normalize("NFKC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "")
    .replace(/^[. ]+/, "");
  if (s.length > 64) s = s.slice(0, 64).replace(/[. ]+$/, "");
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s = `${s} Game`;
  return s;
}

/** Problems with the dialog's fields, by field. Empty when it can be created. */
export function validateNewProject(r: { name: string; location: string; editorVersion: string | null }): Partial<Record<"name" | "location" | "editor", string>> {
  const out: Partial<Record<"name" | "location" | "editor", string>> = {};
  if (!r.name.trim()) out.name = "Give the project a name.";
  else if (!projectFolderName(r.name)) out.name = "Use some letters or numbers in the name.";
  if (!r.location.trim()) out.location = "Choose where the project goes.";
  if (!r.editorVersion) out.editor = "Install Unity with Unity Hub first.";
  return out;
}

export {};
