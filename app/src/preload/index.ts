import { contextBridge, ipcRenderer } from "electron";
import { Channels, type GreenlightApi, AgentChannels, type AgentEventMessage } from "@shared/ipc";
import { ContextChannels, WaveChannels, type WorkerView } from "@shared/wave";
import { DialogChannels } from "@shared/ipc";
import { SetupChannels } from "@shared/setup";
import { BuildChannels, GitViewChannels, ReleaseChannels, type BuildInfo } from "@shared/release";
import { ChatChannels, type ChatEvent } from "@shared/chat";
import { IntegrateStageChannels, type IntegrateStageUpdate } from "@shared/wave";
import { ChatSearchChannel } from "@shared/chat";
import { ProjectSetupExtraChannels } from "@shared/setup";
import { BuildExtraChannels } from "@shared/builds";
import { PolishChannels } from "@shared/ipc";
import { AssetChangeChannels, QuickChangeChannels, type ManualEdit } from "@shared/wave7";
import { UsageChannels, type UsageSummary } from "@shared/wave8";
import { AssetsChannels, CodeChannels, GitExtrasChannels, WorkerCheckChannels } from "@shared/wave6";
import { WorkerCheckOpenChannels } from "@shared/wave6";
import { AssetsExportChannels, type AssetExportUpdate } from "@shared/wave6";
import { MergeStatusChannels, type MergeStatusUpdate } from "@shared/wave8";
import { DesignFlowChannels } from "@shared/wave8";
import { WorkerLifecycleChannels } from "@shared/wave9";
import { UsagePlusChannels, type UsagePauseState } from "@shared/wave9";
import { PlanningRestartChannels } from "@shared/wave9";
import { TestSpeedChannels } from "@shared/wave9";
import { ResumeWorkersChannels } from "@shared/wave9";
import { UpdatesChannels, type UpdateState } from "@shared/wave9";
import { UnitySettingsChannels } from "@shared/wave10"; // unity-settings
import { HistoryResumesChannels } from "@shared/wave10"; // history-resumes
import { RunAllProgressChannels, type RunAllProgress } from "@shared/wave10";
import { TestTimesChannels } from "@shared/wave11"; // test-timings
import { CrashScanChannels } from "@shared/wave11"; // crash-scan
import { UpdateDownloadChannels, type UpdateDownloadState } from "@shared/wave12"; // update-download
import { GithubChannels, type ReleaseWatch } from "@shared/wave12"; // github-connect
import { NewProjectChannels, type NewProjectRun } from "@shared/wave12"; // new-project
import { GithubRepoChannels } from "@shared/wave12"; // github-repo-share
import { CrashHistoryChannels } from "@shared/wave13"; // crash-history
import { MemGateChannels } from "@shared/wave13"; // mem-gate
import { UnityLightChannels } from "@shared/wave13"; // unity-light
import { RenamedNoteChannels } from "@shared/wave14"; // rebrand
import { GitStatusChannels } from "@shared/wave17"; // cleanup-perf
import { AssetCoverageChannels } from "@shared/wave17"; // asset-coverage
import { AssetEditorChannels } from "@shared/wave17"; // asset-editor

// The renderer's only door to the main process. Append new methods; don't reorder others'.
const api: GreenlightApi = {
  appInfo: () => ipcRenderer.invoke(Channels.appInfo),
  // project-store
  projectsList: () => ipcRenderer.invoke(Channels.projectsList),
  projectsAdd: (path) => ipcRenderer.invoke(Channels.projectsAdd, path),
  projectsRemove: (id) => ipcRenderer.invoke(Channels.projectsRemove, id),
  projectsTouch: (id) => ipcRenderer.invoke(Channels.projectsTouch, id),
  settingsGet: (key) => ipcRenderer.invoke(Channels.settingsGet, key),
  settingsSet: (key, value) => ipcRenderer.invoke(Channels.settingsSet, key, value),
  findClaude: () => ipcRenderer.invoke(AgentChannels.findClaude),
  checkSignedIn: () => ipcRenderer.invoke(AgentChannels.checkSignedIn),
  onAgentEvent: (listener) => {
    const handler = (_e: unknown, msg: AgentEventMessage): void => listener(msg);
    ipcRenderer.on(AgentChannels.event, handler);
    return () => ipcRenderer.removeListener(AgentChannels.event, handler);
  },
  // Wave 2 contract (shared/wave.ts). Main-side handlers: commander (waves:*, commander:*) and worker-manager (workers:*).
  wavesList: (projectId) => ipcRenderer.invoke(WaveChannels.wavesList, projectId),
  wavesSaveDoc: (projectId, waveN, designText) => ipcRenderer.invoke(WaveChannels.wavesSaveDoc, projectId, waveN, designText),
  commanderPlan: (projectId, waveN) => ipcRenderer.invoke(WaveChannels.commanderPlan, projectId, waveN),
  commanderLaunch: (plan) => ipcRenderer.invoke(WaveChannels.commanderLaunch, plan),
  commanderIntegrate: (workerId, opts) => ipcRenderer.invoke(WaveChannels.commanderIntegrate, workerId, opts),
  workersList: (projectId) => ipcRenderer.invoke(WaveChannels.workersList, projectId),
  workersAnswer: (workerId, answer) => ipcRenderer.invoke(WaveChannels.workersAnswer, workerId, answer),
  onWorkerUpdate: (listener) => {
    const handler = (_e: unknown, w: WorkerView): void => listener(w);
    ipcRenderer.on(WaveChannels.workerUpdate, handler);
    return () => ipcRenderer.removeListener(WaveChannels.workerUpdate, handler);
  },
  // dialog (views-core)
  pickFolder: () => ipcRenderer.invoke(DialogChannels.pickFolder),
  // context (wave 3)
  contextStatus: (projectId) => ipcRenderer.invoke(ContextChannels.status, projectId),
  contextInstall: (projectId) => ipcRenderer.invoke(ContextChannels.install, projectId),
  // integrate stages (merge-gate follow-up)
  onIntegrateStage: (listener) => {
    const handler = (_e: unknown, u: IntegrateStageUpdate): void => listener(u);
    ipcRenderer.on(IntegrateStageChannels.stage, handler);
    return () => ipcRenderer.removeListener(IntegrateStageChannels.stage, handler);
  },
  // setup (wave 4)
  onboardingState: () => ipcRenderer.invoke(SetupChannels.onboardingState),
  onboardingComplete: () => ipcRenderer.invoke(SetupChannels.onboardingComplete),
  agentChecks: () => ipcRenderer.invoke(SetupChannels.agentChecks),
  agentTest: () => ipcRenderer.invoke(SetupChannels.agentTest),
  projectDetect: (projectId) => ipcRenderer.invoke(SetupChannels.projectDetect, projectId),
  projectSetupGet: (projectId) => ipcRenderer.invoke(SetupChannels.projectSetupGet, projectId),
  projectSetupSave: (state) => ipcRenderer.invoke(SetupChannels.projectSetupSave, state),
  projectTestAll: (projectId) => ipcRenderer.invoke(SetupChannels.projectTestAll, projectId),
  // chat (wave 4)
  chatList: () => ipcRenderer.invoke(ChatChannels.list),
  chatGet: (id) => ipcRenderer.invoke(ChatChannels.get, id),
  chatCreate: (firstMessage, opts) => ipcRenderer.invoke(ChatChannels.create, firstMessage, opts),
  chatSend: (id, text) => ipcRenderer.invoke(ChatChannels.send, id, text),
  chatStop: (id) => ipcRenderer.invoke(ChatChannels.stop, id),
  chatRename: (id, title) => ipcRenderer.invoke(ChatChannels.rename, id, title),
  chatDelete: (id) => ipcRenderer.invoke(ChatChannels.delete, id),
  onChatEvent: (listener) => {
    const handler = (_e: unknown, ev: ChatEvent): void => listener(ev);
    ipcRenderer.on(ChatChannels.event, handler);
    return () => ipcRenderer.removeListener(ChatChannels.event, handler);
  },
  // chat: search (chat task)
  chatSearch: (query) => ipcRenderer.invoke(ChatSearchChannel, query),
  // project-setup (wave 4)
  projectCompileCheck: (projectId) => ipcRenderer.invoke(ProjectSetupExtraChannels.compileCheck, projectId),
  projectCreateDevBranch: (projectId) => ipcRenderer.invoke(ProjectSetupExtraChannels.createDevBranch, projectId),
  // builds, releases, git view (wave 5)
  buildsList: (projectId) => ipcRenderer.invoke(BuildChannels.list, projectId),
  buildsStart: (projectId, opts) => ipcRenderer.invoke(BuildChannels.start, projectId, opts),
  buildsCancel: (buildId) => ipcRenderer.invoke(BuildChannels.cancel, buildId),
  buildsPlayLatest: (projectId) => ipcRenderer.invoke(BuildChannels.playLatest, projectId),
  onBuildUpdate: (listener) => {
    const handler = (_e: unknown, b: BuildInfo): void => listener(b);
    ipcRenderer.on(BuildChannels.update, handler);
    return () => ipcRenderer.removeListener(BuildChannels.update, handler);
  },
  releasePreview: (projectId) => ipcRenderer.invoke(ReleaseChannels.preview, projectId),
  releasePush: (projectId, version, notes) => ipcRenderer.invoke(ReleaseChannels.push, projectId, version, notes),
  gitOverview: (projectId) => ipcRenderer.invoke(GitViewChannels.overview, projectId),
  gitFetch: (projectId) => ipcRenderer.invoke(GitViewChannels.fetch, projectId),
  // builds extras (builds task)
  buildsScreenshot: (buildId, index) => ipcRenderer.invoke(BuildExtraChannels.screenshot, buildId, index),
  buildsShowInFolder: (buildId) => ipcRenderer.invoke(BuildExtraChannels.showInFolder, buildId),
  buildsPlay: (buildId) => ipcRenderer.invoke(BuildExtraChannels.play, buildId),
  // polish: project rename + worker folder info
  projectsRename: (id, name) => ipcRenderer.invoke(PolishChannels.projectsRename, id, name),
  worktreeRootInfo: () => ipcRenderer.invoke(PolishChannels.worktreeRootInfo),
  // wave 6: assets, code, worker check, git/release extras
  assetsIndex: (projectId) => ipcRenderer.invoke(AssetsChannels.index, projectId),
  assetsFile: (projectId, relPath) => ipcRenderer.invoke(AssetsChannels.file, projectId, relPath),
  codeTree: (projectId) => ipcRenderer.invoke(CodeChannels.tree, projectId),
  codeFile: (projectId, relPath) => ipcRenderer.invoke(CodeChannels.file, projectId, relPath),
  codeExplain: (projectId, relPath) => ipcRenderer.invoke(CodeChannels.explain, projectId, relPath),
  workersCheck: (workerId) => ipcRenderer.invoke(WorkerCheckChannels.check, workerId),
  workersStopStuck: (workerId, pid) => ipcRenderer.invoke(WorkerCheckChannels.stopStuck, workerId, pid),
  gitShow: (projectId, sha) => ipcRenderer.invoke(GitExtrasChannels.show, projectId, sha),
  releaseIgnoredPaths: (projectId) => ipcRenderer.invoke(GitExtrasChannels.ignoredPaths, projectId),
  releaseSetIgnoredPaths: (projectId, paths) => ipcRenderer.invoke(GitExtrasChannels.setIgnoredPaths, projectId, paths),
  // worker-check: open the log / folder a check points at
  workersCheckOpen: (workerId, target) => ipcRenderer.invoke(WorkerCheckOpenChannels.open, workerId, target),
  // assets: Unity model export (assets task)
  assetsExport: (projectId) => ipcRenderer.invoke(AssetsExportChannels.export, projectId),
  onAssetsExportUpdate: (listener) => {
    const handler = (_e: unknown, u: AssetExportUpdate): void => listener(u);
    ipcRenderer.on(AssetsExportChannels.update, handler);
    return () => ipcRenderer.removeListener(AssetsExportChannels.update, handler);
  },
  // wave 7: quick changes, manual code edits, asset change previews
  quickChangeLaunch: (req) => ipcRenderer.invoke(QuickChangeChannels.launch, req),
  manualEditStart: (projectId, title) => ipcRenderer.invoke(QuickChangeChannels.editStart, projectId, title),
  manualEditGet: (workerId) => ipcRenderer.invoke(QuickChangeChannels.editGet, workerId),
  manualEditList: (projectId) => ipcRenderer.invoke(QuickChangeChannels.editList, projectId),
  manualEditRead: (workerId, relPath) => ipcRenderer.invoke(QuickChangeChannels.editRead, workerId, relPath),
  manualEditWrite: (workerId, relPath, text) => ipcRenderer.invoke(QuickChangeChannels.editWrite, workerId, relPath, text),
  manualEditRevert: (workerId, relPath) => ipcRenderer.invoke(QuickChangeChannels.editRevert, workerId, relPath),
  manualEditFinish: (workerId, opts) => ipcRenderer.invoke(QuickChangeChannels.editFinish, workerId, opts),
  manualEditDiscard: (workerId) => ipcRenderer.invoke(QuickChangeChannels.editDiscard, workerId),
  onManualEditUpdate: (listener) => {
    const handler = (_e: unknown, m: ManualEdit): void => listener(m);
    ipcRenderer.on(QuickChangeChannels.editUpdate, handler);
    return () => ipcRenderer.removeListener(QuickChangeChannels.editUpdate, handler);
  },
  assetsPreviewChange: (projectId, workerId, assetPath) => ipcRenderer.invoke(AssetChangeChannels.preview, projectId, workerId, assetPath),
  // wave 8: usage tracking
  usageSummary: () => ipcRenderer.invoke(UsageChannels.summary),
  usageReport: (range) => ipcRenderer.invoke(UsageChannels.report, range),
  usageRescan: () => ipcRenderer.invoke(UsageChannels.rescan),
  usageSettingsGet: () => ipcRenderer.invoke(UsageChannels.settingsGet),
  usageSettingsSave: (s) => ipcRenderer.invoke(UsageChannels.settingsSave, s),
  onUsageUpdate: (listener) => {
    const handler = (_e: unknown, s: UsageSummary): void => listener(s);
    ipcRenderer.on(UsageChannels.update, handler);
    return () => ipcRenderer.removeListener(UsageChannels.update, handler);
  },
  // merge-status: whether a merge holds the project's merge lock
  mergeStatus: (projectId) => ipcRenderer.invoke(MergeStatusChannels.get, projectId),
  onMergeStatus: (listener) => {
    const handler = (_e: unknown, u: MergeStatusUpdate): void => listener(u);
    ipcRenderer.on(MergeStatusChannels.update, handler);
    return () => ipcRenderer.removeListener(MergeStatusChannels.update, handler);
  },
  // design-flow: stored plans and planning runs
  designPlanGet: (projectId, waveN) => ipcRenderer.invoke(DesignFlowChannels.planGet, projectId, waveN),
  designPlanning: (projectId) => ipcRenderer.invoke(DesignFlowChannels.planning, projectId),
  designPlanWait: (projectId, waveN) => ipcRenderer.invoke(DesignFlowChannels.planWait, projectId, waveN),
  designPlanSave: (plan) => ipcRenderer.invoke(DesignFlowChannels.planSave, plan),
  // worker-lifecycle: throw a worker away
  workersDiscard: (workerId) => ipcRenderer.invoke(WorkerLifecycleChannels.discard, workerId),
  // usage-plus: new workers held near the window line, per-wave usage
  usagePause: () => ipcRenderer.invoke(UsagePlusChannels.pause),
  onUsagePause: (listener) => {
    const handler = (_e: unknown, st: UsagePauseState): void => listener(st);
    ipcRenderer.on(UsagePlusChannels.pauseUpdate, handler);
    return () => ipcRenderer.removeListener(UsagePlusChannels.pauseUpdate, handler);
  },
  usageForWave: (projectId, waveN) => ipcRenderer.invoke(UsagePlusChannels.forWave, projectId, waveN),
  // planning-restart: interrupted planning runs and remembered reviews
  designPlanInterrupted: (projectId) => ipcRenderer.invoke(PlanningRestartChannels.interrupted, projectId),
  designPlanReviewed: (projectId, waveN) => ipcRenderer.invoke(PlanningRestartChannels.reviewed, projectId, waveN),
  // test-speed: test levels, recorded runs, safety net and the Tests card
  testDefaultLevel: (projectId) => ipcRenderer.invoke(TestSpeedChannels.defaultGet, projectId),
  testSetDefaultLevel: (projectId, level) => ipcRenderer.invoke(TestSpeedChannels.defaultSet, projectId, level),
  testLevelChoice: (projectId, workerId) => ipcRenderer.invoke(TestSpeedChannels.choice, projectId, workerId),
  testRuns: (projectId, limit) => ipcRenderer.invoke(TestSpeedChannels.runs, projectId, limit),
  testSafetyNet: (projectId) => ipcRenderer.invoke(TestSpeedChannels.safetyNet, projectId),
  testRunAllOnDev: (projectId) => ipcRenderer.invoke(TestSpeedChannels.runAllOnDev, projectId),
  testCreep: (projectId) => ipcRenderer.invoke(TestSpeedChannels.creep, projectId),
  // resume-workers: resume workers cut off by a crash, and the Workers limits
  workersResume: (workerId, note) => ipcRenderer.invoke(ResumeWorkersChannels.resume, workerId, note),
  workersResumable: (projectId) => ipcRenderer.invoke(ResumeWorkersChannels.resumable, projectId),
  workersInterrupted: (projectId) => ipcRenderer.invoke(ResumeWorkersChannels.interrupted, projectId),
  workersResumeAll: (projectId) => ipcRenderer.invoke(ResumeWorkersChannels.resumeAll, projectId),
  workersDismissInterrupted: (projectId) => ipcRenderer.invoke(ResumeWorkersChannels.dismissInterrupted, projectId),
  workersResumes: (workerId) => ipcRenderer.invoke(ResumeWorkersChannels.resumes, workerId),
  workerLimits: () => ipcRenderer.invoke(ResumeWorkersChannels.limitsGet),
  workerLimitsSet: (p) => ipcRenderer.invoke(ResumeWorkersChannels.limitsSet, p),
  workerUse: () => ipcRenderer.invoke(ResumeWorkersChannels.use),
  // update-notice: newer Greenlight releases
  updatesState: () => ipcRenderer.invoke(UpdatesChannels.state),
  updatesCheck: () => ipcRenderer.invoke(UpdatesChannels.check),
  updatesDismiss: (tag) => ipcRenderer.invoke(UpdatesChannels.dismiss, tag),
  updatesOpenRelease: () => ipcRenderer.invoke(UpdatesChannels.openRelease),
  onUpdatesState: (listener) => {
    const handler = (_e: unknown, st: UpdateState): void => listener(st);
    ipcRenderer.on(UpdatesChannels.stateUpdate, handler);
    return () => ipcRenderer.removeListener(UpdatesChannels.stateUpdate, handler);
  },
  // unity-settings: the Unity card in Settings
  unitySettingsGet: () => ipcRenderer.invoke(UnitySettingsChannels.get),
  unitySettingsSave: (s) => ipcRenderer.invoke(UnitySettingsChannels.save, s),
  // history-resumes: batched resume history for the History view
  workersResumesFor: (workerIds) => ipcRenderer.invoke(HistoryResumesChannels.resumesFor, workerIds),
  // run-all-progress: stages of "Run all tests on dev"
  runAllProgress: (projectId) => ipcRenderer.invoke(RunAllProgressChannels.get, projectId),
  onRunAllProgress: (listener) => {
    const handler = (_e: unknown, p: RunAllProgress): void => listener(p);
    ipcRenderer.on(RunAllProgressChannels.update, handler);
    return () => ipcRenderer.removeListener(RunAllProgressChannels.update, handler);
  },
  // test-timings: per-test times
  testTimes: (projectId) => ipcRenderer.invoke(TestTimesChannels.get, projectId),
  // crash-scan: files a crash damaged
  workersIntegrity: (workerId) => ipcRenderer.invoke(CrashScanChannels.integrity, workerId),
  // update-download: download the installer, then offer to run it
  updatesDownloadState: () => ipcRenderer.invoke(UpdateDownloadChannels.state),
  updatesDownload: () => ipcRenderer.invoke(UpdateDownloadChannels.download),
  updatesInstallCheck: () => ipcRenderer.invoke(UpdateDownloadChannels.installCheck),
  updatesInstall: () => ipcRenderer.invoke(UpdateDownloadChannels.install),
  updatesShowDownloaded: () => ipcRenderer.invoke(UpdateDownloadChannels.showDownloaded),
  onUpdatesDownload: (listener) => {
    const handler = (_e: unknown, st: UpdateDownloadState): void => listener(st);
    ipcRenderer.on(UpdateDownloadChannels.update, handler);
    return () => ipcRenderer.removeListener(UpdateDownloadChannels.update, handler);
  },
  // github-connect: GitHub CLI sign-in state and the release build watch
  githubStatus: () => ipcRenderer.invoke(GithubChannels.status),
  githubReleaseWatch: (projectId, version) => ipcRenderer.invoke(GithubChannels.watchGet, projectId, version),
  githubWatchRelease: (projectId, version) => ipcRenderer.invoke(GithubChannels.watchStart, projectId, version),
  githubRerunFailed: (projectId, version) => ipcRenderer.invoke(GithubChannels.rerunFailed, projectId, version),
  onReleaseWatch: (listener) => {
    const handler = (_e: unknown, w: ReleaseWatch): void => listener(w);
    ipcRenderer.on(GithubChannels.watchUpdate, handler);
    return () => ipcRenderer.removeListener(GithubChannels.watchUpdate, handler);
  },
  // new-project: create a game project from scratch
  newProjectOptions: () => ipcRenderer.invoke(NewProjectChannels.options),
  newProjectTemplates: (editorVersion) => ipcRenderer.invoke(NewProjectChannels.templates, editorVersion),
  newProjectCheckPath: (location, name) => ipcRenderer.invoke(NewProjectChannels.checkPath, location, name),
  newProjectPickLocation: () => ipcRenderer.invoke(NewProjectChannels.pickLocation),
  newProjectCreate: (req) => ipcRenderer.invoke(NewProjectChannels.create, req),
  newProjectRetry: (runId) => ipcRenderer.invoke(NewProjectChannels.retry, runId),
  newProjectDeleteFolder: (runId) => ipcRenderer.invoke(NewProjectChannels.deleteFolder, runId),
  onNewProjectUpdate: (listener) => {
    const handler = (_e: unknown, run: NewProjectRun): void => listener(run);
    ipcRenderer.on(NewProjectChannels.update, handler);
    return () => ipcRenderer.removeListener(NewProjectChannels.update, handler);
  },
  // github-repo-share: put a project on GitHub, invite friends
  githubRepoInfo: (projectId) => ipcRenderer.invoke(GithubRepoChannels.info, projectId),
  githubRepoAddIgnores: (projectId) => ipcRenderer.invoke(GithubRepoChannels.addIgnores, projectId),
  githubRepoCreate: (req) => ipcRenderer.invoke(GithubRepoChannels.create, req),
  githubSharing: (projectId) => ipcRenderer.invoke(GithubRepoChannels.sharing, projectId),
  githubInvite: (projectId, login) => ipcRenderer.invoke(GithubRepoChannels.invite, projectId, login),
  githubRemoveCollaborator: (projectId, login) => ipcRenderer.invoke(GithubRepoChannels.removeCollaborator, projectId, login),
  githubCancelInvite: (projectId, inviteId) => ipcRenderer.invoke(GithubRepoChannels.cancelInvite, projectId, inviteId),
  // crash-history: unexpected restarts and the lighter-limits banner
  crashHistory: () => ipcRenderer.invoke(CrashHistoryChannels.summary),
  crashHistoryDismiss: () => ipcRenderer.invoke(CrashHistoryChannels.dismiss),
  // mem-gate: the worker memory setting and free memory now
  workerMemory: () => ipcRenderer.invoke(MemGateChannels.get),
  workerMemorySet: (minFreeGb) => ipcRenderer.invoke(MemGateChannels.set, minFreeGb),
  // unity-light: lower priority and Unity's thread limit
  unityLightGet: () => ipcRenderer.invoke(UnityLightChannels.get),
  unityLightSave: (s) => ipcRenderer.invoke(UnityLightChannels.save, s),
  // rebrand: the one-time renamed note
  renamedNote: () => ipcRenderer.invoke(RenamedNoteChannels.get),
  renamedNoteDismiss: () => ipcRenderer.invoke(RenamedNoteChannels.dismiss),
  // cleanup-perf: the status bar's branch and clean/dirty dot
  gitStatus: (projectId) => ipcRenderer.invoke(GitStatusChannels.status, projectId),
  // asset-coverage: models built in code that the Assets view doesn't show yet
  assetsCoverage: (projectId) => ipcRenderer.invoke(AssetCoverageChannels.coverage, projectId),
  assetsShowModels: (req) => ipcRenderer.invoke(AssetCoverageChannels.showModels, req),
  // asset-editor: exact edits to a model, saved as a quick change
  assetsEditModel: (req) => ipcRenderer.invoke(AssetEditorChannels.edit, req),
};

contextBridge.exposeInMainWorld("greenlight", api);
