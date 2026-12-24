// IPC contract between the main process and the renderer. Append new channels; don't reorder others'.
export interface AppInfo {
  name: string;
  version: string;
  platform: string;
}

// project-store
export type ProjectEngine = "unity" | "unknown";
export interface Project {
  id: string;
  name: string;
  /** Absolute folder path; unique (case-insensitive). */
  path: string;
  engine: ProjectEngine;
  engineVersion: string | null;
  /** ISO-8601 timestamps. */
  addedAt: string;
  lastOpenedAt: string | null;
}

import type { ContextApi, WaveApi } from "./wave";

/** Wave 2 adds the design-doc → plan → workers → integrate API (shared/wave.ts). */
export interface GreenlightApi extends WaveApi, ContextApi {
  appInfo(): Promise<AppInfo>;
  // project-store
  projectsList(): Promise<Project[]>;
  /** Detects the engine and adds the folder. Rejects if the folder is already added. */
  projectsAdd(path: string): Promise<Project>;
  /** Forgets the project (and its waves/workers/builds). Never deletes files. */
  projectsRemove(id: string): Promise<boolean>;
  /** Sets last-opened to now. */
  projectsTouch(id: string): Promise<Project>;
  settingsGet<T = unknown>(key: string): Promise<T | null>;
  /** Any JSON value; `null` deletes the key. */
  settingsSet(key: string, value: unknown): Promise<void>;
  findClaude(): Promise<ClaudeInfo>;
  checkSignedIn(): Promise<SignInStatus>;
  /** Subscribe to streamed agent events. Returns an unsubscribe function. */
  onAgentEvent(listener: (msg: AgentEventMessage) => void): () => void;
}

export const Channels = {
  appInfo: "app:info",
  // project-store
  projectsList: "projects:list",
  projectsAdd: "projects:add",
  projectsRemove: "projects:remove",
  projectsTouch: "projects:touch",
  settingsGet: "settings:get",
  settingsSet: "settings:set",
} as const;

// --- agents (agent-runtime) ---
export const AgentChannels = {
  findClaude: "agents:findClaude",
  checkSignedIn: "agents:checkSignedIn",
  /** Push channel, main -> renderer. Payload: AgentEventMessage. */
  event: "agents:event",
} as const;

export type ClaudeInfo =
  | { found: true; path: string; version: string | null }
  | { found: false; searched: string[] };

/** Decided only by running `claude auth status`. Never by reading credential files. */
export interface SignInStatus {
  status: "signed-in" | "signed-out" | "unknown";
  /** e.g. "claude.ai" or "api_key", when claude reports it. */
  authMethod?: string;
  detail?: string;
}

export interface AgentUsage {
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
}

export type AgentEvent =
  | { kind: "init"; sessionId: string; model?: string; cwd?: string; tools: string[]; permissionMode?: string }
  | { kind: "text"; text: string }
  | { kind: "tool_use"; id: string; name: string; input: unknown }
  | { kind: "tool_result"; toolUseId: string; content: unknown; isError: boolean }
  | {
      kind: "result";
      subtype: string;
      isError: boolean;
      result?: string;
      sessionId?: string;
      costUsd?: number;
      usage?: AgentUsage;
      numTurns?: number;
      durationMs?: number;
    }
  | { kind: "stderr"; text: string }
  /** Anything we don't model yet, kept raw (a parsed object, or the line itself if it wasn't JSON). */
  | { kind: "unknown"; raw: unknown };

export type AgentStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export interface AgentInfo {
  id: string;
  status: AgentStatus;
  cwd: string;
  model?: string;
  sessionId?: string;
  queuedAt: number;
  startedAt?: number;
  endedAt?: number;
  costUsd?: number;
  usage?: AgentUsage;
}

export interface AgentEventMessage {
  agentId: string;
  event: AgentEvent;
}

// --- dialog (views-core) ---
export const DialogChannels = {
  /** Opens the native folder picker. Resolves to the chosen absolute path, or null if cancelled. */
  pickFolder: "dialog:pickFolder",
} as const;

/** The folder picker, merged into the bridge type. */
export interface GreenlightApi {
  pickFolder(): Promise<string | null>;
}

/** Integrate stage updates (merge-gate follow-up), merged into the bridge type. */
export interface GreenlightApi extends IntegrateStageApi {}
import type { IntegrateStageApi } from "./wave";

// --- Wave 4: setup + chat ---
import type { SetupApi } from "./setup";
import type { ChatApi } from "./chat";
export interface GreenlightApi extends SetupApi, ChatApi {}

// --- Wave 5: builds, releases, git view ---
import type { BuildApi, GitViewApi, ReleaseApi } from "./release";
export interface GreenlightApi extends BuildApi, ReleaseApi, GitViewApi {}

// --- Wave 5: builds extras (builds task) ---
import type { BuildExtrasApi } from "./builds";
export interface GreenlightApi extends BuildExtrasApi {}
// --- polish: project rename + worker folder info ---
/** Where new workers' worktrees go, as main resolves it. */
export interface WorktreeRootInfo {
  /** The folder new workers use now. */
  current: string;
  /** True when no "worktreeRoot" setting is set, so `current` is the default. */
  isDefault: boolean;
  /** The folder used when the setting is cleared. */
  defaultPath: string;
}

export const PolishChannels = {
  projectsRename: "projects:rename",
  worktreeRootInfo: "settings:worktreeRootInfo",
} as const;

export interface GreenlightApi {
  /** Renames a project. Trims the name; rejects an empty one. */
  projectsRename(id: string, name: string): Promise<Project>;
  /** The worker folder in effect, and whether it's the default. */
  worktreeRootInfo(): Promise<WorktreeRootInfo>;
}

/** Link schemes the app opens outside itself (browser, Unity Hub). Everything else is denied. */
export const OPENABLE_URL_PROTOCOLS: readonly string[] = ["https:", "unityhub:"];

/** True if `url` parses and uses an allowed scheme. */
export function isOpenableUrl(url: string): boolean {
  try {
    return OPENABLE_URL_PROTOCOLS.includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

// --- Wave 6: assets, code, worker check, git/release extras ---
import type { AssetsApi, CodeApi, GitExtrasApi, WorkerCheckApi } from "./wave6";
export interface GreenlightApi extends AssetsApi, CodeApi, WorkerCheckApi, GitExtrasApi {}

// worker-check (appended): open the log / folder a worker check points at.
import type { WorkerCheckOpenApi } from "./wave6";
export interface GreenlightApi extends WorkerCheckOpenApi {}

// --- Wave 7: quick changes (asset edits by your Claude, manual code edits) ---
import type { AssetChangeApi, QuickChangeApi } from "./wave7";
export interface GreenlightApi extends QuickChangeApi, AssetChangeApi {}

// --- Wave 8: usage tracking for the user's AI plan ---
import type { UsageApi } from "./wave8";
export interface GreenlightApi extends UsageApi {}

// merge-status (appended): whether a merge is running in a project, pushed on every change.
import type { MergeStatusApi } from "./wave8";
export interface GreenlightApi extends MergeStatusApi {}
// design-flow (appended): stored plans and planning runs for the Design view.
import type { DesignFlowApi } from "./wave8";
export interface GreenlightApi extends DesignFlowApi {}
// worker-lifecycle (wave 9): throw a worker's work away for good.
import type { WorkerLifecycleApi } from "./wave9";
export interface GreenlightApi extends WorkerLifecycleApi {}
// usage-plus (appended): the "hold new workers near the window line" state and per-wave usage.
import type { UsagePlusApi } from "./wave9";
export interface GreenlightApi extends UsagePlusApi {}
// planning-restart (wave 9): planning runs cut off by closing Greenlight, and remembered plan reviews.
import type { PlanningRestartApi } from "./wave9";
export interface GreenlightApi extends PlanningRestartApi {}
// test-speed (appended): test levels, recorded test runs, the safety net and the Tests card.
import type { TestSpeedApi } from "./wave9";
export interface GreenlightApi extends TestSpeedApi {}
// resume-workers (wave 9): resume workers cut off by a crash or a closed app, and the Workers limits in Settings.
import type { ResumeWorkersApi } from "./wave9";
export interface GreenlightApi extends ResumeWorkersApi {}
// update-notice (appended): tell the user when a newer Greenlight release is out.
import type { UpdatesApi } from "./wave9";
export interface GreenlightApi extends UpdatesApi {}
// unity-settings (wave 10): the Unity card in Settings (time limits, second test copy).
import type { UnitySettingsApi } from "./wave10";
export interface GreenlightApi extends UnitySettingsApi {}
// history-resumes (wave 10): batched resume history for the History view.
import type { HistoryResumesApi } from "./wave10";
export interface GreenlightApi extends HistoryResumesApi {}
// run-all-progress (wave 10): stages of "Run all tests on dev", pushed while it runs.
import type { RunAllProgressApi } from "./wave10";
export interface GreenlightApi extends RunAllProgressApi {}
// test-timings (wave 11): per-test times for the Test times section.
import type { TestTimesApi } from "./wave11";
export interface GreenlightApi extends TestTimesApi {}
// crash-scan (wave 11): files a crash damaged in a worker's folder or on its branch.
import type { CrashScanApi } from "./wave11";
export interface GreenlightApi extends CrashScanApi {}
// update-download (wave 12): download the installer with the user's GitHub CLI, then offer to run it.
import type { UpdateDownloadApi } from "./wave12";
export interface GreenlightApi extends UpdateDownloadApi {}
// github-connect (wave 12): the GitHub CLI's sign-in state and watching GitHub build a pushed version.
import type { GithubApi } from "./wave12";
export interface GreenlightApi extends GithubApi {}
// new-project (wave 12): "+ New project…" creates a game project from scratch.
import type { NewProjectApi } from "./wave12";
export interface GreenlightApi extends NewProjectApi {}
// github-repo-share (wave 12): put a project on GitHub with the user's gh, and invite friends with read access.
import type { GithubRepoApi } from "./wave12";
export interface GreenlightApi extends GithubRepoApi {}
// crash-history (wave 13): unexpected exits and system crashes, and the lighter-limits banner.
import type { CrashHistoryApi } from "./wave13";
export interface GreenlightApi extends CrashHistoryApi {}
// mem-gate (wave 13): workers wait for free memory; the worker memory setting and free memory now.
import type { MemGateApi } from "./wave13";
export interface GreenlightApi extends MemGateApi {}
// unity-light (wave 13): lower priority for Unity and workers, and Unity's thread limit, in Settings > Unity.
import type { UnityLightApi } from "./wave13";
export interface GreenlightApi extends UnityLightApi {}
// rebrand (wave 14): the one-time "Greenlight Studio is now Loomwork" note after a profile move.
import type { RenamedNoteApi } from "./wave14";
export interface GreenlightApi extends RenamedNoteApi {}
// cleanup-perf (wave 17): the status bar's branch and clean/dirty dot.
import type { GitStatusApi } from "./wave17";
export interface GreenlightApi extends GitStatusApi {}
// asset-coverage (wave 17): code that builds models the Assets view doesn't show, and the quick change that adds them.
import type { AssetCoverageApi } from "./wave17";
export interface GreenlightApi extends AssetCoverageApi {}
// asset-editor (wave 17): exact edits to a model's parts, saved as a quick change.
import type { AssetEditorApi } from "./wave17";
export interface GreenlightApi extends AssetEditorApi {}
