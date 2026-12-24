// The Unity engine pack. Everything that starts a process (Unity, robocopy) or depends on the machine
// (editor roots, free RAM via the gate, the editor lock check) is injectable, so tests run a fake Unity.
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { CheckSummary } from "@shared/wave";
import type { EnginePack } from "../../contracts";
import { installUnityContext, UNITY_CONTEXT_MARKDOWN } from "./context";
import { DEFAULT_EDITOR_ROOTS, findUnityEditor, isUnityProject, readEditorVersion } from "./editor";
import { AbortedError, defaultUnityGate, GateTimeoutError, UnityGate } from "./gate";
import { isEditorOpen } from "./lock";
import {
  CLOSED_BY_GREENLIGHT,
  DEFAULT_QUIT_GRACE_MS,
  DEFAULT_TIMEOUT_MINUTES,
  killImportWorkers,
  runGuarded,
  TIMEOUT_HEADLINE,
  timeoutFromSettings,
  timeoutMessage,
  type ImportWorkerKiller,
  type SettingsReader,
  type UnityRunKind,
} from "./guard";
import { buildUnityPlayer } from "./buildPlayer";
import { LOG_PREFIX } from "./leftovers"; // project-contract
import { summarizeCompile, summarizeTests } from "./parse";
import { discoverRootNamespace, quickScopeFor } from "./quickTests";
import { partialTestCounts, sameCounts } from "./progress"; // run-all-progress
import type { TestCountProgress } from "@shared/wave10";
import { UNITY_ON_MAC_NOTE } from "@shared/wave16";
import {
  defaultGitDirs,
  envWithPath,
  LIBRARY_ROBOCOPY_FLAGS,
  realRobocopy,
  spawnProcess,
  type ProcessRunner,
  type Robocopy,
  type UnityCommand,
} from "./run";

export interface UnityPackOptions {
  /** Extra editor roots searched after the Unity Hub default (each holds `<version>\Editor\Unity.exe`). */
  extraEditorRoots?: string[];
  /** Replaces the editor roots entirely (tests). */
  editorRoots?: string[];
  /** Use this command instead of finding Unity.exe (tests: node + the fake Unity script). */
  unityCommand?: UnityCommand;
  runProcess?: ProcessRunner;
  robocopy?: Robocopy;
  gate?: UnityGate;
  /** Folders put in front of PATH for Unity (git for git-URL packages). */
  gitDirs?: string[];
  isEditorOpen?: (projectPath: string) => boolean;
  warn?: (message: string) => void;
  /** How long Unity gets to exit after logging its quit line (default 60 s). */
  quitGraceMs?: number;
  /** How often the -logFile is checked for the quit line (default 1 s). */
  logPollMs?: number;
  /** Overall time limit per run kind in ms; undefined keeps the default (compile 20, tests 45, build 60 minutes). */
  timeoutMs?: (kind: UnityRunKind) => number | undefined;
  /** Cleans up a killed Unity's import workers (tests: a fake). */
  killImportWorkers?: ImportWorkerKiller;
  /** mac-core: on "darwin" every Unity run is refused (default: this machine's). */
  platform?: NodeJS.Platform;
  /** run-all-progress: how often the results XML is read for live counts when a caller asks for progress (default 2 s). */
  progressPollMs?: number;
}

export const EDITOR_OPEN_HEADLINE = "A Unity Editor has this project open";

const fail = (headline: string, message: string = headline, logPath?: string): CheckSummary => ({
  ok: false,
  headline,
  errors: [{ message }],
  logPath,
});

const readText = async (path: string): Promise<string | null> => {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
};

export function createUnityPack(opts: UnityPackOptions = {}): EnginePack {
  const roots = opts.editorRoots ?? [...DEFAULT_EDITOR_ROOTS, ...(opts.extraEditorRoots ?? [])];
  const runProcess = opts.runProcess ?? spawnProcess;
  const robocopy = opts.robocopy ?? realRobocopy;
  const gate = opts.gate ?? defaultUnityGate;
  const editorOpen = opts.isEditorOpen ?? isEditorOpen;
  const warn = opts.warn ?? ((m: string) => console.warn(`[unity] ${m}`));

  const refusal = (opts.platform ?? process.platform) === "darwin" ? UNITY_ON_MAC_NOTE : null;

  const findEditor = (projectPath: string) => findUnityEditor(projectPath, roots);

  const quitGraceMs = opts.quitGraceMs ?? DEFAULT_QUIT_GRACE_MS;
  const logPollMs = opts.logPollMs ?? 1_000;
  const limitFor = (kind: UnityRunKind): number => opts.timeoutMs?.(kind) ?? DEFAULT_TIMEOUT_MINUTES[kind] * 60_000;
  const killWorkers = opts.killImportWorkers ?? killImportWorkers;

  /**
   * Shared preamble for check/runTests/buildPlayer: lock refusal, editor lookup, then a gated Unity run that
   * watches the -logFile (a Unity that logged its quit line but doesn't exit is closed after a grace period)
   * and stops at the kind's time limit.
   */
  async function runUnity(
    projectPath: string,
    kind: UnityRunKind,
    args: string[],
    signal: AbortSignal | undefined,
    summarize: (code: number | null) => Promise<CheckSummary>,
  ): Promise<CheckSummary> {
    if (refusal) return fail(refusal);
    if (editorOpen(projectPath)) {
      return fail(EDITOR_OPEN_HEADLINE, `A Unity Editor already has ${projectPath} open; close it or check a worktree instead.`);
    }
    let cmd = opts.unityCommand;
    if (!cmd) {
      const editor = await findEditor(projectPath);
      if (!editor) {
        const ver = await readEditorVersion(projectPath);
        return fail(ver ? `Unity ${ver} is not installed` : "Not a Unity project (no ProjectSettings/ProjectVersion.txt)");
      }
      cmd = { path: editor.path };
    }
    const command = cmd;
    await mkdir(join(projectPath, "Logs"), { recursive: true });
    const env = envWithPath(opts.gitDirs ?? defaultGitDirs(), process.env, command.env);
    const li = args.indexOf("-logFile");
    const logPath = li >= 0 ? args[li + 1] : undefined;
    try {
      return await gate.run(async (s) => {
        const limitMs = limitFor(kind);
        const { code, ending } = await runGuarded({
          runProcess, command, args, cwd: projectPath, env, signal: s, limitMs, quitGraceMs, logPollMs, killImportWorkers: killWorkers,
        });
        if (s?.aborted) throw new AbortedError();
        if (ending === "timeout") return fail(TIMEOUT_HEADLINE, timeoutMessage(kind, limitMs), logPath);
        if (ending === "closed") {
          warn(CLOSED_BY_GREENLIGHT);
          // Unity said it was done: the log and the results XML / exe decide, not the exit code of a killed process.
          return { ...(await summarize(0)), note: CLOSED_BY_GREENLIGHT };
        }
        return summarize(code);
      }, signal);
    } catch (e) {
      if (e instanceof AbortedError) return fail("Cancelled", "The Unity run was cancelled.");
      if (e instanceof GateTimeoutError) return fail("No free Unity slot", e.message);
      throw e;
    }
  }

  return {
    id: "unity",
    displayName: "Unity",

    async detect(projectPath) {
      return isUnityProject(projectPath);
    },

    findEditor,

    runRefusal: () => refusal,

    async prepareWorktree(mainPath, worktreePath) {
      if (refusal) return; // Library/ is only for Unity, and Unity won't run here
      const src = join(mainPath, "Library");
      if (!existsSync(src)) return;
      const code = await robocopy(src, join(worktreePath, "Library"), LIBRARY_ROBOCOPY_FLAGS);
      if (code === null || code >= 8) {
        // Same as new-task.ps1: not fatal, Unity rebuilds whatever is missing (just slower).
        warn(`robocopy reported failures (${code ?? "did not run"}) seeding Library/; Unity will rebuild missing data.`);
      }
    },

    check(projectPath, o) {
      const logPath = join(projectPath, "Logs", `${LOG_PREFIX}check.log`);
      const args = ["-batchmode", "-quit", "-nographics", "-projectPath", projectPath, "-logFile", logPath];
      return runUnity(projectPath, "compile", args, o?.signal, async (code) => summarizeCompile((await readText(logPath)) ?? "", code, logPath));
    },

    async runTests(projectPath, mode, o) {
      if (refusal) return fail(refusal);
      const platform = mode === "edit" ? "EditMode" : "PlayMode";
      const logPath = join(projectPath, "Logs", `${LOG_PREFIX}tests-${platform}.log`);
      const results = join(projectPath, "Logs", `${LOG_PREFIX}tests-${platform}.xml`);
      // -runTests must not be combined with -quit: Unity exits by itself when the run finishes.
      const args = [
        "-batchmode", "-nographics", "-projectPath", projectPath, "-logFile", logPath,
        "-runTests", "-testPlatform", platform, "-testResults", results,
      ];
      if (o?.filter) args.push("-testFilter", o.filter);
      if (o?.category) args.push("-testCategory", o.category); // test-speed: e.g. "!^Slow$" (Quick)
      if (!editorOpen(projectPath)) await rm(results, { force: true });
      // run-all-progress: optional live counts, read from the results file while Unity runs (never guessed).
      const onProgress = o?.onProgress;
      let last: TestCountProgress | null = null;
      const report = (c: TestCountProgress | null): void => {
        if (!onProgress || !c || sameCounts(c, last)) return;
        last = c;
        try {
          onProgress(c);
        } catch {
          // a broken listener must not break the run
        }
      };
      const poll = onProgress
        ? setInterval(() => {
            void readText(results).then((x) => report(x ? partialTestCounts(x) : null));
          }, opts.progressPollMs ?? 2_000)
        : null;
      try {
        const summary = await runUnity(projectPath, "tests", args, o?.signal, async (code) =>
          summarizeTests(mode, (await readText(logPath)) ?? "", await readText(results), code, logPath),
        );
        if (summary.tests) report({ ...summary.tests, total: summary.tests.passed + summary.tests.failed + summary.tests.skipped });
        return summary;
      } finally {
        if (poll) clearInterval(poll);
      }
    },

    contextMarkdown() {
      return UNITY_CONTEXT_MARKDOWN;
    },

    installContext(projectPath) {
      return installUnityContext(projectPath);
    },

    // Wave 5 (builds): Windows player build via a temporary editor script (buildPlayer.ts).
    async buildPlayer(projectPath, outDir, o) {
      if (refusal) return { ok: false, error: refusal };
      return buildUnityPlayer(projectPath, outDir, o, (args, signal, summarize) => runUnity(projectPath, "build", args, signal, summarize), editorOpen);
    },

    // test-speed: Quick narrows PlayMode to the features a change touched.
    testLevels: () => ["full", "quick", "minimal"],
    async quickTestFilter(projectPath, changedFiles) {
      return quickScopeFor(await discoverRootNamespace(projectPath), changedFiles);
    },
    parallelTestSlots: () => gate.freeSlots(),

    async commanderMcpConfig(projectPath) {
      const text = await readText(join(projectPath, ".mcp.json"));
      if (text === null) return null;
      try {
        JSON.parse(text);
        return text;
      } catch {
        return null;
      }
    },
  };
}

// The app's settings, once the store is open (main/index.ts). Read at the start of every run, so a changed time limit
// applies to the next run without a restart.
let liveSettings: SettingsReader | null = null;

/** Gives the Unity pack the app's settings (`unity.timeoutMinutes.<kind>`); null forgets them (defaults again). */
export function setUnitySettings(read: SettingsReader | null): void {
  liveSettings = read;
}

/** The time limit the app's settings give a run kind right now, in ms; undefined keeps the default. */
export const liveTimeoutMs = (kind: UnityRunKind): number | undefined => timeoutFromSettings(liveSettings, kind);

export const unityPack: EnginePack = createUnityPack({ timeoutMs: liveTimeoutMs });

export { UnityGate, defaultUnityGate } from "./gate";
export type { UnityGateOptions } from "./gate";
export type { UnityCommand, ProcessRunner, Robocopy } from "./run";
export { parseCompileErrors, parseNUnitXml, summarizeCompile, summarizeTests } from "./parse";
export { slowestTests } from "./parse";
export { discoverRootNamespace, featureOf, quickScopeFor, NOT_SLOW_CATEGORY } from "./quickTests";
export { BEGIN_MARKER, END_MARKER, CHECK_SCRIPT_PATH } from "./context";
// project-contract: the old names still read, and the check script a project actually has.
export { LEGACY_BEGIN_MARKER, LEGACY_END_MARKER, LEGACY_CHECK_SCRIPT_PATH, checkScriptFor } from "./context";
export { BUILD_SCRIPT_PATH, BUILD_METHOD, exeNameFor, readProductName } from "./buildPlayer";
export {
  CLOSED_BY_GREENLIGHT,
  DEFAULT_QUIT_GRACE_MS,
  DEFAULT_TIMEOUT_MINUTES,
  QUIT_MARKERS,
  TIMEOUT_HEADLINE,
  timeoutFromSettings,
  timeoutSettingKey,
} from "./guard";
export type { ImportWorkerKiller, SettingsReader, UnityRunKind } from "./guard";
