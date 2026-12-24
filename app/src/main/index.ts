import "./paths/profileHook"; // profile-move: must stay the first import. Picks and moves the profile before anything uses userData.
import { join } from "node:path";
import { app, BrowserWindow, ipcMain, Menu, shell } from "electron";
import { Channels, isOpenableUrl, type AppInfo } from "@shared/ipc";
import { DB_FILE, openStore, type Store } from "./store";
import { registerStoreIpc } from "./store/ipc";
import { registerAgentIpc } from "./agents/ipc";
import { existsSync } from "node:fs";
import { git } from "./git";
import { createWorkerManager, locateClaude, registerWorkerIpc, windowsSender } from "./workers";
import { createWorkerDiscard, registerWorkerDiscardIpc } from "./workers"; // worker-lifecycle
import { createAppCommander, registerCommanderIpc, windowsStageSender } from "./commander";
import { unityPack } from "./engines";
import type { EnginePack } from "./contracts";

/** The engine pack for a project, from the engine the store detected when it was added. */
const enginePackFor = (p: { engine: string }): EnginePack | null => (p.engine === "unity" ? unityPack : null);

/** Where worktrees (and the commander's integration worktrees) go. See paths/worktreeRoot.ts for the rules. */
function worktreeRoot(s: Store): string {
  return resolveWorktreeRoot({ setting: s.settings.get<string>("worktreeRoot"), homedir: homedir(), isDir });
}
import { homedir } from "node:os";
import { isDir, resolveWorktreeRoot } from "./paths/worktreeRoot";
import { registerDialogIpc } from "./dialog";

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: `${PRODUCT_NAME}`,
    backgroundColor: "#10132A",
    icon: join(__dirname, "../../build/icon.png"), // installer: window + taskbar icon (build/icon.png ships in the app)
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.once("ready-to-show", () => win.show());
  // External links open in the user's browser (or Unity Hub for unityhub://), never inside the app. Allowlist: https:, unityhub:.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isOpenableUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  // Smoke test (GREENLIGHT_SMOKE=1): print what the page shows, then quit. Lets agents check the real window without looking at it.
  if (process.env["GREENLIGHT_SMOKE"] === "1") {
    win.webContents.once("did-finish-load", () => {
      setTimeout(async () => {
        const text: string = await win.webContents.executeJavaScript("document.body.innerText");
        process.stdout.write(`SMOKE ${JSON.stringify(text)}\n`);
        app.exit(text.includes("…") ? 1 : 0);
      }, 1500);
    });
  }
  const devUrl = process.env["ELECTRON_RENDERER_URL"];
  if (!app.isPackaged && devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(__dirname, "../renderer/index.html"));
}

ipcMain.handle(Channels.appInfo, (): AppInfo => ({
  name: app.getName(),
  version: app.getVersion(),
  platform: process.platform,
}));
const agentIpc = registerAgentIpc({ logsDir: join(app.getPath("userData"), "agent-logs") });

// mac-core: get the user's PATH from their login shell (Mac only). The window opens meanwhile; whatever needs PATH waits.
startPathFix({ smoke: process.env["GREENLIGHT_SMOKE"] === "1" });

let store: Store | null = null;

app.whenReady().then(() => {
  // project-store: open the DB and register its handlers before any window can call them.
  store = openStore(join(app.getPath("userData"), DB_FILE));
  registerStoreIpc(store, ipcMain);
  // worker-manager and commander share the agents' registry, so one cap covers every Claude Code process the app runs.
  const root = worktreeRoot(store);
  const workers = createWorkerManager({ store, registry: agentIpc.registry, git: (p) => git(p), enginePackFor, worktreeRoot: root, claude: locateClaude, logsDir: join(app.getPath("userData"), "agent-logs"), now: () => new Date() });
  registerWorkerIpc(workers, ipcMain, windowsSender(BrowserWindow));
  const commander = createAppCommander(store, app.getPath("userData"), { workers, enginePackFor, registry: agentIpc.registry, integrationRoot: root, onStage: windowsStageSender(BrowserWindow) }); // quick-changes: kept so quick changes share its one-merge-per-project lock
  registerCommanderIpc(ipcMain, commander); // commander: waves:* and commander:* (+ commander:integrateStage push)
  registerDialogIpc(ipcMain);
  registerContextIpc(ipcMain, createContext({ getProject: (id) => store!.projects.get(id), enginePackFor })); // context:* (CLAUDE.md agent rules)
  registerOnboardingIpc(ipcMain, createOnboarding({ store })); // first-run: setup:onboardingState/onboardingComplete/agentChecks/agentTest
  registerChatIpc(ipcMain, createChatService({ db: store.db, registry: agentIpc.registry, claude: locateClaude, cwd: join(app.getPath("userData"), "chat"), logsDir: join(app.getPath("userData"), "agent-logs"), emit: chatWindowsSender(BrowserWindow) })); // chat:* (general Chat, no project)
  registerAppProjectSetup(ipcMain, store, { enginePackFor, worktreeRoot: root }); // project-setup: setup:project* (detect, answers, test all)
  registerAppGitView(ipcMain, store); // git-view: gitview:overview, gitview:fetch (read-only)
  registerReleaseIpc(ipcMain, createRelease({ store })); // releases: release:preview / release:push (pushes dev as a version branch, never dev)
  registerAppBuilds(ipcMain, store, { userData: app.getPath("userData"), integrationRoot: root, enginePackFor, windows: BrowserWindow, showItem: (p) => shell.showItemInFolder(p) }); // builds:* (player builds, Play latest)
  registerAppWorkerCheck(ipcMain, store, { workers, worktreeRoot: root, userData: app.getPath("userData"), openPath: (p) => shell.openPath(p), mergeStatus: (id) => commander.mergeStatus(id) }); // worker-check: workers:check / workers:stopStuck / workers:checkOpen
  registerAppCode(ipcMain, store, { userData: app.getPath("userData"), registry: agentIpc.registry }); // code:* (Code view: tree, file, read-only explain)
  registerAppGitExtras(ipcMain, store); // git-extras: gitview:show, release:ignoredPaths / release:setIgnoredPaths
  registerAppAssets(ipcMain, store, { userData: app.getPath("userData"), worktreeRoot: root, enginePackFor, windows: BrowserWindow }); // assets:* (Assets view, Unity model export in <root>/<id>/_assets)
  registerAppQuick(ipcMain, store, { workers, commander, enginePackFor, windows: BrowserWindow }); // quick:* and manualEdit:* (quick changes and manual edits outside a wave)
  registerAppUsage(ipcMain, store, { windows: BrowserWindow }); // usage:* (Claude usage from Claude Code's local logs; tags Greenlight's runs; no scan under smoke)
  registerMergeStatusIpc(ipcMain, commander, BrowserWindow); // merge-status: merge:status + merge:statusUpdate push (one merge per project)
  registerWorkerDiscardIpc(ipcMain, createWorkerDiscard({ store, workers, mergeStatus: (id) => commander.mergeStatus(id) })); // worker-lifecycle: workers:discard (throw a worker away for good)
  setUnitySettings((key) => store?.settings.get(key) ?? null); // unity-sturdy: Unity time limits (unity.timeoutMinutes.<kind>) read live at each run
  registerAppTestSpeed(ipcMain, store, commander); // test-speed: tests:* (test levels, recorded runs, safety net, Run all tests on dev, Tests card)
  registerResumeWorkersIpc(ipcMain, workers, createWorkerLimits({ settings: store.settings, registry: agentIpc.registry, gate: defaultUnityGate })); // resume-workers: workers:resume* (resume after a crash) and workers:limits / setLimits / use (Settings > Workers)
  const updates = registerAppUpdates(ipcMain, store, { version: app.getVersion(), appPath: app.getAppPath(), cwd: app.getPath("userData"), windows: BrowserWindow, openExternal: (u) => shell.openExternal(u) }); // update-notice: updates:* (newer Greenlight releases via git ls-remote tags; off under smoke)
  registerUnitySettingsIpc(ipcMain, store.settings); // unity-settings: unity:settings / unity:saveSettings (Settings > Unity: time limits, second test copy)
  registerHistoryResumesIpc(ipcMain, workers); // history-resumes: workers:resumesFor (batched resume history for the History view)
  registerRunAllProgressIpc(ipcMain, commander, BrowserWindow); // run-all-progress: testing:runAllProgressGet + testing:runAllProgress push
  registerAppTestTimes(ipcMain, store); // test-timings: tests:times (per-test times for the Test times section)
  registerCrashScanIpc(ipcMain, workers); // crash-scan: workers:integrity (files a crash damaged, shown before Resume)
  registerAppUpdateDownload(ipcMain, updates, { appPath: app.getAppPath(), tempDir: app.getPath("temp"), windows: BrowserWindow, openExternal: (u) => shell.openExternal(u), showItem: (p) => shell.showItemInFolder(p), quit: () => app.quit(), registry: agentIpc.registry }); // update-download: updates:download* / install (installer via the user's gh; off under smoke)
  registerAppGithub(ipcMain, store, { windows: BrowserWindow }); // github-connect: github:* (gh sign-in state, watch GitHub build a pushed version; off under smoke)
  registerAppNewProject(store); // new-project: newProject:* (create a game project from scratch)
  registerAppGithubRepo(ipcMain, store); // github-repo-share: githubRepo:* (put a project on GitHub, invite friends; gh off under smoke)
  crashWatch = startCrashWatch({ userData: app.getPath("userData"), settings: store.settings, now: () => new Date(), pid: process.pid, platform: process.platform, wevtutil: realWevtutil }); // crash-history: session marker + System log match (read only, never sent)
  registerCrashHistoryIpc(ipcMain, crashWatch.history); // crash-history: crashes:summary / crashes:dismiss
  // mem-gate: workers wait for free memory before their agent starts; workers:memory / setMemory (Settings > Workers)
  const memGate = new MemoryGate({ othersRunning: () => defaultUnityGate.running }); // mem-gate
  registerMemGateIpc(ipcMain, createWorkerMemory({ settings: store.settings, registry: agentIpc.registry, gate: memGate })); // mem-gate
  agentIpc.registry.setStartGate(memGate); // mem-gate
  setLightLoadSettings((key) => store?.settings.get(key) ?? null); // unity-light: unity.lowPriority / unity.jobWorkers read live at each Unity or Claude spawn
  registerUnityLightIpc(ipcMain, store.settings); // unity-light: unity:lightSettings / unity:saveLightSettings (Settings > Unity)
  registerRenamedNoteIpc(ipcMain, createRenamedNote({ profileDir: app.getPath("userData"), settings: store.settings })); // rebrand: rebrand:renamedNote / rebrand:renamedNoteDismiss
  const menu = appMenuTemplate(process.platform); // mac-core
  if (menu) Menu.setApplicationMenu(Menu.buildFromTemplate(menu));
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// project-store
app.on("will-quit", () => {
  store?.close();
  store = null;
  stopOwnedTrees(); // mac-core: agent runs have their own process groups on a Mac and would outlive the app
});
import { appMenuTemplate } from "./menu"; // mac-core
import { startPathFix } from "./paths/shellPath"; // mac-core
import { stopOwnedTrees } from "./agents/processTree"; // mac-core
import { createContext, registerContextIpc } from "./context";
import { createOnboarding, registerOnboardingIpc } from "./onboarding";
import { chatWindowsSender, createChatService, registerChatIpc } from "./chat";
import { registerAppProjectSetup } from "./projectSetup";
import { registerAppGitView } from "./gitview";
import { registerAppGitExtras } from "./gitview/extras";
import { createRelease, registerReleaseIpc } from "./release";
import { registerAppBuilds } from "./builds";
import { registerAppWorkerCheck } from "./workercheck";
import { setUnitySettings } from "./engines/unity";
import { registerAppCode } from "./code";
import { registerAppAssets } from "./assets";
import { registerAppQuick } from "./quick";
import { registerAppUsage } from "./usage";
import { registerMergeStatusIpc } from "./commander";
import { registerAppTestSpeed } from "./testruns";
import { createWorkerLimits, registerResumeWorkersIpc } from "./workers"; // resume-workers
import { defaultUnityGate } from "./engines/unity"; // resume-workers
import { registerHistoryResumesIpc } from "./workers"; // history-resumes
import { registerAppUpdates } from "./updates";
import { registerUnitySettingsIpc } from "./engines/unity/settingsIpc"; // unity-settings
import { registerRunAllProgressIpc } from "./commander/runAllProgressIpc"; // run-all-progress
import { registerAppTestTimes } from "./testruns"; // test-timings
import { registerCrashScanIpc } from "./workers"; // crash-scan
import { registerAppUpdateDownload } from "./updates"; // update-download
import { registerAppGithub } from "./github"; // github-connect
import { registerAppNewProject } from "./newProject"; // new-project
import { registerAppGithubRepo } from "./projectSetup/github"; // github-repo-share
import { realWevtutil, registerCrashHistoryIpc, startCrashWatch, type CrashWatch } from "./crashes"; // crash-history
let crashWatch: CrashWatch | null = null; // crash-history
app.on("will-quit", () => crashWatch?.stop()); // crash-history: a clean quit removes the session marker
import { createWorkerMemory, MemoryGate, registerMemGateIpc } from "./workers"; // mem-gate
import { setLightLoadSettings } from "./engines/unity/lightLoad"; // unity-light
import { registerUnityLightIpc } from "./engines/unity/settingsIpc"; // unity-light
import { PRODUCT_NAME } from "@shared/wave14"; // rebrand: the window title
import { createRenamedNote, registerRenamedNoteIpc } from "./rebrand"; // rebrand
