// A fully mocked `window.greenlight` for renderer tests. Every bridge method is a vi.fn with a harmless default.
import { vi, type Mock } from "vitest";
import type { GreenlightApi, Project } from "@shared/ipc";
import type { WavePlan, WaveSummary, WorkerView } from "@shared/wave";
import type { IntegrateStageUpdate } from "@shared/wave";
import type { MergeStatusUpdate } from "@shared/wave8";
import type { RunAllProgress } from "@shared/wave10";
import type { UpdateDownloadState } from "@shared/wave12"; // update-download
import type { ReleaseWatch } from "@shared/wave12"; // github-connect
import { NEW_PROJECT_STEPS, type NewProjectRequest, type NewProjectRun } from "@shared/wave12"; // new-project

import { preloadViews } from "../views";

// Views load on demand in the app. Tests load them up front, so a view shows as soon as it's picked.
await preloadViews();

type Mocked<T> = { [K in keyof T]: T[K] extends (...args: infer A) => infer R ? Mock<(...args: A) => R> : T[K] };

export type MockBridge = Mocked<GreenlightApi> & {
  /** Pushes a worker update to every onWorkerUpdate listener. */
  emitWorker(w: WorkerView): void;
  /** Pushes an integrate stage to every onIntegrateStage listener. */
  emitStage(u: IntegrateStageUpdate): void;
  /** merge-status: pushes a merge status to every onMergeStatus listener. */
  emitMergeStatus(u: MergeStatusUpdate): void;
  /** run-all-progress: pushes progress to every onRunAllProgress listener. */
  emitRunAllProgress(p: RunAllProgress): void;
  /** update-download: pushes a download state to every onUpdatesDownload listener. */
  emitUpdatesDownload(s: UpdateDownloadState): void;
  /** github-connect: pushes a release watch to every onReleaseWatch listener. */
  emitReleaseWatch(w: ReleaseWatch): void;
  /** new-project: pushes a run to every onNewProjectUpdate listener. */
  emitNewProject(r: NewProjectRun): void;
};

export function project(over: Partial<Project> = {}): Project {
  return {
    id: "p1",
    name: "Tide Pool",
    path: "D:\\games\\tide-pool",
    engine: "unity",
    engineVersion: "6000.2.1f1",
    addedAt: "2026-11-01T10:00:00.000Z",
    lastOpenedAt: "2026-11-19T10:00:00.000Z",
    ...over,
  };
}

export function wave(over: Partial<WaveSummary> = {}): WaveSummary {
  return { projectId: "p1", n: 1, status: "draft", designText: "", createdAt: "2026-11-19T10:00:00.000Z", shippedAt: null, commit: null, ...over };
}

export function worker(over: Partial<WorkerView> = {}): WorkerView {
  return {
    id: 1,
    projectId: "p1",
    waveN: 1,
    slug: "crab-enemy",
    branch: "task/crab-enemy",
    worktree: "C:\\Users\\dev\\loomwork-worktrees\\tide-pool\\crab-enemy",
    state: "running",
    bump: "minor",
    why: "Adds a new enemy.",
    startedAt: "2026-11-20T10:00:00.000Z",
    finishedAt: null,
    ...over,
  };
}

export function plan(over: Partial<WavePlan> = {}): WavePlan {
  return {
    projectId: "p1",
    waveN: 1,
    tasks: [
      { slug: "crab-enemy", goal: "Add a crab that walks sideways.", owns: ["Assets/Enemies/Crab/**"], uses: ["EnemyBase"], editorSteps: true, bump: "minor", why: "Adds a new enemy.", brief: "# crab" },
      { slug: "crab-sfx", goal: "Crab sounds.", owns: ["Assets/Audio/Crab/**"], uses: [], after: "crab-enemy", editorSteps: false, bump: "patch", why: "Polish.", brief: "# sfx" },
    ],
    checks: ["No two tasks edit the same scene or prefab."],
    versionImpact: { bump: "minor", why: "Adds a new enemy.", from: "v0.2.0", next: "v0.3.0" },
    questions: [
      { id: 1, text: "Should crabs drop shells?", options: [{ label: "Yes", recommended: true }, { label: "No" }], pick: null },
    ],
    ...over,
  };
}

export function installBridge(over: Partial<GreenlightApi> = {}): MockBridge {
  const listeners = new Set<(w: WorkerView) => void>();
  const stageListeners = new Set<(u: IntegrateStageUpdate) => void>();
  const mergeStatusListeners = new Set<(u: MergeStatusUpdate) => void>();
  const runAllListeners = new Set<(p: RunAllProgress) => void>(); // run-all-progress
  const downloadListeners = new Set<(s: UpdateDownloadState) => void>(); // update-download
  const releaseWatchListeners = new Set<(w: ReleaseWatch) => void>(); // github-connect
  const newProjectListeners = new Set<(r: NewProjectRun) => void>(); // new-project
  const api = {
    appInfo: vi.fn().mockResolvedValue({ name: "Greenlight Studio", version: "0.1.0", platform: "win32" }),
    projectsList: vi.fn().mockResolvedValue([]),
    projectsAdd: vi.fn().mockRejectedValue(new Error("not mocked")),
    projectsRemove: vi.fn().mockResolvedValue(true),
    projectsTouch: vi.fn().mockImplementation(async (id: string) => project({ id, lastOpenedAt: new Date().toISOString() })),
    settingsGet: vi.fn().mockResolvedValue(null),
    settingsSet: vi.fn().mockResolvedValue(undefined),
    findClaude: vi.fn().mockResolvedValue({ found: true, path: "C:\\Users\\me\\.local\\bin\\claude.exe", version: "3.1.0" }),
    checkSignedIn: vi.fn().mockResolvedValue({ status: "signed-in", authMethod: "claude.ai" }),
    onAgentEvent: vi.fn().mockReturnValue(() => {}),
    wavesList: vi.fn().mockResolvedValue([]),
    wavesSaveDoc: vi.fn().mockImplementation(async (projectId: string, n: number, designText: string) => wave({ projectId, n, designText })),
    commanderPlan: vi.fn().mockResolvedValue(plan()),
    commanderLaunch: vi.fn().mockResolvedValue([]),
    commanderIntegrate: vi.fn().mockRejectedValue(new Error("not mocked")),
    workersList: vi.fn().mockResolvedValue([]),
    workersAnswer: vi.fn().mockRejectedValue(new Error("not mocked")),
    onWorkerUpdate: vi.fn().mockImplementation((fn: (w: WorkerView) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }),
    pickFolder: vi.fn().mockResolvedValue(null),
    contextStatus: vi.fn().mockResolvedValue({ supported: true, installed: true, upToDate: true, file: "D:\\games\\tide-pool\\CLAUDE.md" }),
    contextInstall: vi.fn().mockResolvedValue({ changed: [] }),
    onboardingState: vi.fn().mockResolvedValue({ done: true }),
    onboardingComplete: vi.fn().mockResolvedValue(undefined),
    agentChecks: vi.fn().mockResolvedValue([]),
    agentTest: vi.fn().mockResolvedValue({ ok: true, checks: [] }),
    projectDetect: vi.fn().mockResolvedValue([]),
    projectSetupGet: vi.fn().mockImplementation(async (projectId: string) => ({ projectId, status: "done" })),
    projectSetupSave: vi.fn().mockImplementation(async (state: unknown) => state),
    projectTestAll: vi.fn().mockResolvedValue([]),
    chatList: vi.fn().mockResolvedValue([]),
    chatGet: vi.fn().mockRejectedValue(new Error("not mocked")),
    chatCreate: vi.fn().mockRejectedValue(new Error("not mocked")),
    chatSend: vi.fn().mockRejectedValue(new Error("not mocked")),
    chatStop: vi.fn().mockResolvedValue(undefined),
    chatRename: vi.fn().mockRejectedValue(new Error("not mocked")),
    chatDelete: vi.fn().mockResolvedValue(true),
    onChatEvent: vi.fn().mockReturnValue(() => {}),
    buildsList: vi.fn().mockResolvedValue([]),
    buildsStart: vi.fn().mockRejectedValue(new Error("not mocked")),
    buildsCancel: vi.fn().mockResolvedValue(undefined),
    buildsPlayLatest: vi.fn().mockRejectedValue(new Error("not mocked")),
    onBuildUpdate: vi.fn().mockReturnValue(() => {}),
    releasePreview: vi.fn().mockRejectedValue(new Error("not mocked")),
    releasePush: vi.fn().mockRejectedValue(new Error("not mocked")),
    gitOverview: vi.fn().mockRejectedValue(new Error("not mocked")),
    gitFetch: vi.fn().mockRejectedValue(new Error("not mocked")),
    projectsRename: vi.fn().mockImplementation(async (id: string, name: string) => project({ id, name })),
    worktreeRootInfo: vi.fn().mockResolvedValue({ current: "C:\\Users\\me\\gl-worktrees", isDefault: true, defaultPath: "C:\\Users\\me\\gl-worktrees" }),
    assetsIndex: vi.fn().mockRejectedValue(new Error("not mocked")),
    assetsFile: vi.fn().mockRejectedValue(new Error("not mocked")),
    codeTree: vi.fn().mockRejectedValue(new Error("not mocked")),
    codeFile: vi.fn().mockRejectedValue(new Error("not mocked")),
    codeExplain: vi.fn().mockRejectedValue(new Error("not mocked")),
    workersCheck: vi.fn().mockRejectedValue(new Error("not mocked")),
    workersStopStuck: vi.fn().mockRejectedValue(new Error("not mocked")),
    workersCheckOpen: vi.fn().mockResolvedValue(undefined),
    gitShow: vi.fn().mockRejectedValue(new Error("not mocked")),
    releaseIgnoredPaths: vi.fn().mockResolvedValue([]),
    releaseSetIgnoredPaths: vi.fn().mockImplementation(async (_id: string, paths: string[]) => paths),
    assetsExport: vi.fn().mockRejectedValue(new Error("not mocked")),
    onAssetsExportUpdate: vi.fn().mockReturnValue(() => {}),
    quickChangeLaunch: vi.fn().mockRejectedValue(new Error("not mocked")),
    manualEditStart: vi.fn().mockRejectedValue(new Error("not mocked")),
    manualEditGet: vi.fn().mockRejectedValue(new Error("not mocked")),
    manualEditList: vi.fn().mockResolvedValue([]),
    manualEditRead: vi.fn().mockRejectedValue(new Error("not mocked")),
    manualEditWrite: vi.fn().mockRejectedValue(new Error("not mocked")),
    manualEditRevert: vi.fn().mockRejectedValue(new Error("not mocked")),
    manualEditFinish: vi.fn().mockRejectedValue(new Error("not mocked")),
    manualEditDiscard: vi.fn().mockResolvedValue(undefined),
    onManualEditUpdate: vi.fn().mockReturnValue(() => {}),
    assetsPreviewChange: vi.fn().mockRejectedValue(new Error("not mocked")),
    usageSummary: vi.fn().mockResolvedValue({ plan: "unknown", recentWindows: [], week: { start: "", end: "", totals: zeroUsage(), greenlight: zeroUsage() }, today: zeroUsage(), burnPerHour: 0, warnings: [] }),
    usageReport: vi.fn().mockImplementation(async (range: string) => ({ range, totals: zeroUsage(), greenlight: zeroUsage(), outside: zeroUsage(), days: [], byProject: [], byKind: [], byModel: [] })),
    usageRescan: vi.fn().mockResolvedValue({ plan: "unknown", recentWindows: [], week: { start: "", end: "", totals: zeroUsage(), greenlight: zeroUsage() }, today: zeroUsage(), burnPerHour: 0, warnings: [] }),
    usageSettingsGet: vi.fn().mockResolvedValue({ plan: "unknown", windowWarnTokens: null, weekWarnTokens: null, weeklyReset: null, includeOutside: true }),
    usageSettingsSave: vi.fn().mockImplementation(async (s: unknown) => s),
    onUsageUpdate: vi.fn().mockReturnValue(() => {}),
    designPlanGet: vi.fn().mockResolvedValue(null),
    designPlanning: vi.fn().mockResolvedValue([]),
    designPlanWait: vi.fn().mockResolvedValue(null),
    designPlanSave: vi.fn().mockResolvedValue(undefined),
    emitWorker: (w: WorkerView) => listeners.forEach((fn) => fn(w)),
    onIntegrateStage: vi.fn().mockImplementation((fn: (u: IntegrateStageUpdate) => void) => {
      stageListeners.add(fn);
      return () => stageListeners.delete(fn);
    }),
    emitStage: (u: IntegrateStageUpdate) => stageListeners.forEach((fn) => fn(u)),
    mergeStatus: vi.fn().mockResolvedValue({ running: false }),
    onMergeStatus: vi.fn().mockImplementation((fn: (u: MergeStatusUpdate) => void) => {
      mergeStatusListeners.add(fn);
      return () => mergeStatusListeners.delete(fn);
    }),
    emitMergeStatus: (u: MergeStatusUpdate) => mergeStatusListeners.forEach((fn) => fn(u)),
    // worker-lifecycle
    workersDiscard: vi.fn().mockImplementation(async (workerId: number) => ({ id: workerId, projectId: "p1", waveN: null, slug: `worker-${workerId}`, branch: `task/worker-${workerId}`, worktree: "", state: "discarded", bump: null, why: null, startedAt: null, finishedAt: null })),
    usagePause: vi.fn().mockResolvedValue({ paused: false }),
    onUsagePause: vi.fn().mockReturnValue(() => {}),
    usageForWave: vi.fn().mockImplementation(async (projectId: string, waveN: number) => ({ projectId, waveN, totals: zeroUsage(), runs: [] })),
    // planning-restart
    designPlanInterrupted: vi.fn().mockResolvedValue([]),
    designPlanReviewed: vi.fn().mockResolvedValue(undefined),
    // test-speed
    testDefaultLevel: vi.fn().mockResolvedValue("full"),
    testSetDefaultLevel: vi.fn().mockImplementation(async (_p: string, level: string) => level),
    testLevelChoice: vi.fn().mockResolvedValue({ level: "full", levels: ["full", "quick", "minimal"] }),
    testRuns: vi.fn().mockResolvedValue([]),
    testSafetyNet: vi.fn().mockResolvedValue({ mergesSinceFull: 0, lastFullAt: null }),
    testRunAllOnDev: vi.fn().mockRejectedValue(new Error("not mocked")),
    testCreep: vi.fn().mockResolvedValue({ runs: [], slowest: [] }),
    // resume-workers
    workersResume: vi.fn().mockImplementation(async (workerId: number) => ({ id: workerId, projectId: "p1", waveN: null, slug: `worker-${workerId}`, branch: `task/worker-${workerId}`, worktree: "", state: "running", bump: null, why: null, startedAt: null, finishedAt: null })),
    workersResumable: vi.fn().mockResolvedValue([]),
    workersInterrupted: vi.fn().mockResolvedValue([]),
    workersResumeAll: vi.fn().mockResolvedValue([]),
    workersDismissInterrupted: vi.fn().mockResolvedValue(undefined),
    workersResumes: vi.fn().mockResolvedValue([]),
    workerLimits: vi.fn().mockResolvedValue({ maxWorkers: 4, unityRuns: 2, unityFreeGb: 8 }),
    workerLimitsSet: vi.fn().mockImplementation(async (p: Record<string, number>) => ({ maxWorkers: 4, unityRuns: 2, unityFreeGb: 8, ...p })),
    workerUse: vi.fn().mockResolvedValue({ running: 0, waiting: 0, cap: 4 }),
    // update-notice
    updatesState: vi.fn().mockResolvedValue({ current: "0.9.0", latest: null, latestTag: null, available: false, dismissed: false, checkedAt: null, checking: false, error: null, releaseUrl: null }),
    updatesCheck: vi.fn().mockResolvedValue({ current: "0.9.0", latest: null, latestTag: null, available: false, dismissed: false, checkedAt: null, checking: false, error: null, releaseUrl: null }),
    updatesDismiss: vi.fn().mockResolvedValue({ current: "0.9.0", latest: null, latestTag: null, available: false, dismissed: true, checkedAt: null, checking: false, error: null, releaseUrl: null }),
    updatesOpenRelease: vi.fn().mockResolvedValue(undefined),
    onUpdatesState: vi.fn().mockReturnValue(() => {}),
    // unity-settings
    unitySettingsGet: vi.fn().mockResolvedValue({ timeoutMinutes: { compile: null, tests: null, build: null }, parallelTests: true }),
    unitySettingsSave: vi.fn().mockImplementation(async (s: unknown) => s),
    // history-resumes
    workersResumesFor: vi.fn().mockResolvedValue({}),
    // run-all-progress
    runAllProgress: vi.fn().mockResolvedValue(null),
    onRunAllProgress: vi.fn().mockImplementation((fn: (p: RunAllProgress) => void) => {
      runAllListeners.add(fn);
      return () => runAllListeners.delete(fn);
    }),
    emitRunAllProgress: (p: RunAllProgress) => runAllListeners.forEach((fn) => fn(p)),
    // test-timings
    testTimes: vi.fn().mockResolvedValue({ runs: [], slowest: [], fixtures: [], areas: [], slower: [] }),
    // crash-scan
    workersIntegrity: vi.fn().mockResolvedValue([]),
    // update-download
    updatesDownloadState: vi.fn().mockResolvedValue({ phase: "idle", version: null, startedAt: null, file: null, sizeBytes: null, error: null }),
    updatesDownload: vi.fn().mockResolvedValue({ phase: "idle", version: null, startedAt: null, file: null, sizeBytes: null, error: null }),
    updatesInstallCheck: vi.fn().mockResolvedValue({ runningWorkers: 0 }),
    updatesInstall: vi.fn().mockResolvedValue(undefined),
    updatesShowDownloaded: vi.fn().mockResolvedValue(undefined),
    onUpdatesDownload: vi.fn().mockImplementation((fn: (s: UpdateDownloadState) => void) => {
      downloadListeners.add(fn);
      return () => downloadListeners.delete(fn);
    }),
    emitUpdatesDownload: (s: UpdateDownloadState) => downloadListeners.forEach((fn) => fn(s)),
    // github-connect
    githubStatus: vi.fn().mockResolvedValue({ installed: false, signedIn: false }),
    githubReleaseWatch: vi.fn().mockResolvedValue(null),
    githubWatchRelease: vi.fn().mockRejectedValue(new Error("not mocked")),
    githubRerunFailed: vi.fn().mockRejectedValue(new Error("not mocked")),
    onReleaseWatch: vi.fn().mockImplementation((fn: (w: ReleaseWatch) => void) => {
      releaseWatchListeners.add(fn);
      return () => releaseWatchListeners.delete(fn);
    }),
    emitReleaseWatch: (w: ReleaseWatch) => releaseWatchListeners.forEach((fn) => fn(w)),
    // new-project
    newProjectOptions: vi.fn().mockResolvedValue({
      engines: [{ id: "unity", label: "Unity" }],
      editors: [{ version: "6000.2.1f1", path: "C:/Unity/6000.2.1f1/Editor/Unity.exe" }],
      defaultEditor: "6000.2.1f1",
      defaultLocation: "D:/games",
      hubUrl: "https://unity.com/download",
    }),
    newProjectTemplates: vi.fn().mockResolvedValue([{ id: "urp.tgz", label: "3D (URP)" }, { id: null, label: "Empty project (Unity's defaults)" }]),
    newProjectCheckPath: vi.fn().mockImplementation(async (location: string, name: string) => ({
      folderName: name.trim(),
      path: name.trim() ? `${location}/${name.trim()}` : "",
      ok: !!name.trim(),
      problem: name.trim() ? null : "Give the project a name.",
    })),
    newProjectPickLocation: vi.fn().mockResolvedValue(null),
    newProjectCreate: vi.fn().mockImplementation(async (request: NewProjectRequest) => ({
      id: "run1",
      request,
      path: `${request.location}/${request.name}`,
      status: "running",
      steps: NEW_PROJECT_STEPS.map((s, i) => ({ ...s, state: i === 0 ? "running" : "pending" })),
      logTail: null,
      project: null,
    })),
    newProjectRetry: vi.fn().mockRejectedValue(new Error("No run")),
    newProjectDeleteFolder: vi.fn().mockRejectedValue(new Error("No run")),
    onNewProjectUpdate: vi.fn().mockImplementation((fn: (r: NewProjectRun) => void) => {
      newProjectListeners.add(fn);
      return () => newProjectListeners.delete(fn);
    }),
    emitNewProject: (r: NewProjectRun) => newProjectListeners.forEach((fn) => fn(r)),
    // github-repo-share
    githubRepoInfo: vi.fn().mockImplementation(async (projectId: string) => ({
      projectId,
      gh: { installed: false, signedIn: false },
      origin: null,
      slug: null,
      url: null,
      suggestedName: "my-game",
      branch: "dev",
      missingIgnores: [],
      largeFiles: [],
    })),
    githubRepoAddIgnores: vi.fn().mockRejectedValue(new Error("not mocked")),
    githubRepoCreate: vi.fn().mockRejectedValue(new Error("not mocked")),
    githubSharing: vi.fn().mockImplementation(async () => ({ slug: "octo/game", collaborators: [], invites: [] })),
    githubInvite: vi.fn().mockRejectedValue(new Error("not mocked")),
    githubRemoveCollaborator: vi.fn().mockRejectedValue(new Error("not mocked")),
    githubCancelInvite: vi.fn().mockRejectedValue(new Error("not mocked")),
    // crash-history
    crashHistory: vi.fn().mockResolvedValue({ systemCrashes: 0, unexpectedExits: 0, showBanner: false, records: [] }),
    crashHistoryDismiss: vi.fn().mockResolvedValue({ systemCrashes: 0, unexpectedExits: 0, showBanner: false, records: [] }),
    // mem-gate: the worker memory setting and free memory now
    workerMemory: vi.fn().mockResolvedValue({ minFreeGb: 3, freeBytes: 9.8 * 1024 ** 3 }),
    workerMemorySet: vi.fn().mockImplementation(async (minFreeGb: number) => ({ minFreeGb, freeBytes: 9.8 * 1024 ** 3 })),
    // unity-light
    unityLightGet: vi.fn().mockResolvedValue({ lowPriority: true, jobWorkers: null }),
    unityLightSave: vi.fn().mockImplementation(async (s: unknown) => s),
    // rebrand: no renamed note by default (a fresh install)
    renamedNote: vi.fn().mockResolvedValue({ show: false }),
    renamedNoteDismiss: vi.fn().mockResolvedValue(undefined),
    // cleanup-perf: the status bar follows whatever gitOverview is mocked with
    gitStatus: vi.fn().mockImplementation(async (projectId: string) => {
      const o = await api.gitOverview(projectId);
      return { isRepo: o.isRepo !== false, branch: o.branch, changed: o.changes.length > 0 };
    }),
    // asset-coverage
    assetsCoverage: vi.fn().mockImplementation(async (projectId: string) => ({ projectId, missing: [], aboutMissing: 0, hasProvider: false, readyToExport: false, truncated: false })),
    assetsShowModels: vi.fn().mockRejectedValue(new Error("not mocked")),
    // asset-editor
    assetsEditModel: vi.fn().mockRejectedValue(new Error("not mocked")),
  };
  const complete: GreenlightApi = api; // fails to compile if the bridge grows a method this mock lacks
  Object.assign(complete, over);
  window.greenlight = api as unknown as GreenlightApi;
  return api as unknown as MockBridge;
}

/** Wave 8: an all-zero UsageTotals for mocks. */
export function zeroUsage() {
  return { input: 0, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, total: 0, costUsd: 0, messages: 0, sessions: 0 };
}
