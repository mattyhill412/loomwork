// Unity player builds: a small editor script Loomwork writes into the build worktree (never the main checkout),
// run in batch mode with -executeMethod, then removed again. Flags follow a typical hand-written Unity build script.
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CheckSummary } from "@shared/wave";
import type { PlayerBuildOptions, PlayerBuildResult } from "../../contracts";
import { LEGACY_EDITOR_SCRIPTS, LOG_PREFIX, removeLeftoverScript } from "./leftovers";
import { licenceFailure } from "./licence";
import { lastErrorLines, parseCompileErrors } from "./parse";

/** Where the build script goes, relative to the project. */
export const BUILD_SCRIPT_PATH = join("Assets", "Editor", "LoomworkBuild.cs");
export const BUILD_METHOD = "Loomwork.LoomworkBuild.Run";
/** Command-line flag the script reads for the exe path. */
export const BUILD_OUTPUT_FLAG = "-loomworkOutput";
/** Lines the script logs start with this, so the result can be found in Unity's log. */
export const BUILD_LOG_TAG = "[LoomworkBuild]";

export const BUILD_SCRIPT = `// Written by Loomwork for one player build, and deleted afterwards. Safe to delete.
#if UNITY_EDITOR
using System;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.Build.Reporting;
using UnityEngine;

namespace Loomwork
{
    public static class LoomworkBuild
    {
        public static void Run()
        {
            int code = 1;
            try
            {
                var args = Environment.GetCommandLineArgs();
                int i = Array.IndexOf(args, "${BUILD_OUTPUT_FLAG}");
                if (i < 0 || i + 1 >= args.Length) throw new ArgumentException("${BUILD_OUTPUT_FLAG} <exe path> is missing");
                string exe = args[i + 1];
                string[] scenes = EditorBuildSettings.scenes.Where(s => s.enabled).Select(s => s.path).ToArray();
                if (scenes.Length == 0)
                {
                    Debug.LogError("${BUILD_LOG_TAG} No scenes are enabled in Build Settings.");
                }
                else
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(exe));
                    var options = new BuildPlayerOptions
                    {
                        scenes = scenes,
                        locationPathName = exe,
                        target = BuildTarget.StandaloneWindows64,
                        targetGroup = BuildTargetGroup.Standalone,
                        options = BuildOptions.None,
                    };
                    BuildReport report = BuildPipeline.BuildPlayer(options);
                    var sum = report.summary;
                    Debug.Log("${BUILD_LOG_TAG} " + sum.result + ": " + exe + " (" + sum.totalErrors + " errors, " +
                              sum.totalWarnings + " warnings, " + (int)sum.totalTime.TotalSeconds + "s)");
                    code = sum.result == BuildResult.Succeeded ? 0 : 1;
                }
            }
            catch (Exception e)
            {
                Debug.LogError("${BUILD_LOG_TAG} Failed: " + e.Message);
                code = 1;
            }
            EditorApplication.Exit(code);
        }
    }
}
#endif
`;

/** Reads `productName` from ProjectSettings/ProjectSettings.asset, or null. */
export async function readProductName(projectPath: string): Promise<string | null> {
  let text: string;
  try {
    text = await readFile(join(projectPath, "ProjectSettings", "ProjectSettings.asset"), "utf8");
  } catch {
    return null;
  }
  const m = /^\s*productName:\s*(.+?)\s*$/m.exec(text);
  if (!m) return null;
  return m[1].replace(/^(["'])(.*)\1$/, "$2").trim() || null;
}

/** "Pocket Orchard" -> "PocketOrchard.exe" (spaces and characters Windows refuses are dropped). */
export function exeNameFor(productName: string | null): string {
  const base = (productName ?? "").replace(/[\s<>:"/\\|?*\u0000-\u001f]+/g, "").replace(/\.+$/, "");
  return `${base || "Game"}.exe`;
}

/**
 * Writes the build script into the project. Returns a cleanup that removes the script, its .meta and,
 * if this created Assets/Editor, that folder and its .meta. An existing file at the path is put back as it was.
 */
export async function writeBuildScript(projectPath: string): Promise<() => Promise<void>> {
  await removeLeftoverScript(projectPath, LEGACY_EDITOR_SCRIPTS.build); // project-contract: a 0.9.5 leftover
  const editorDir = join(projectPath, "Assets", "Editor");
  const script = join(projectPath, BUILD_SCRIPT_PATH);
  const createdDir = !existsSync(editorDir);
  const previous = existsSync(script) ? await readFile(script) : null;
  await mkdir(editorDir, { recursive: true });
  await writeFile(script, BUILD_SCRIPT, "utf8");
  return async () => {
    if (previous) await writeFile(script, previous);
    else await rm(script, { force: true });
    if (!previous) await rm(`${script}.meta`, { force: true });
    if (createdDir) {
      await rm(editorDir, { recursive: true, force: true });
      await rm(`${editorDir}.meta`, { force: true });
    }
  };
}

/** Batch-mode arguments for a player build into `exePath`. */
export function buildArgs(projectPath: string, exePath: string, logPath: string): string[] {
  return [
    "-batchmode", "-quit", "-nographics", "-projectPath", projectPath, "-buildTarget", "Win64",
    "-executeMethod", BUILD_METHOD, BUILD_OUTPUT_FLAG, exePath, "-logFile", logPath,
  ];
}

/** Turns a finished build (log text, exit code, whether the exe exists) into a summary. */
export function summarizeBuild(log: string, exitCode: number | null, exeExists: boolean, logPath: string): CheckSummary {
  if (exitCode === 0 && exeExists) return { ok: true, headline: "Build OK", errors: [], logPath };
  const compile = parseCompileErrors(log);
  if (compile.length) {
    return { ok: false, headline: `The game has ${compile.length} compile error${compile.length === 1 ? "" : "s"}`, errors: compile, logPath };
  }
  const tagged = log.split(/\r?\n/).filter((l) => l.includes(BUILD_LOG_TAG)).map((l) => l.trim());
  const reason = tagged.at(-1)?.replace(BUILD_LOG_TAG, "").trim();
  const licence = reason ? null : licenceFailure(log, exitCode);
  if (licence) return { ok: false, headline: licence, errors: [], logPath };
  const headline =
    exitCode === 0 ? "Unity finished but didn't produce the game exe" : `Unity couldn't build the game (exit code ${exitCode ?? "unknown"})`;
  const lines = reason ? [reason] : lastErrorLines(log, 5);
  return { ok: false, headline, errors: lines.map((message) => ({ message })), logPath };
}

/** Runs Unity with these args (lock check, editor lookup and the gate), summarizing when it exits. */
export type GatedUnityRun = (
  args: string[],
  signal: AbortSignal | undefined,
  summarize: (code: number | null) => Promise<CheckSummary>,
) => Promise<CheckSummary>;

export async function buildUnityPlayer(
  projectPath: string,
  outDir: string,
  opts: PlayerBuildOptions | undefined,
  run: GatedUnityRun,
  editorOpen: (projectPath: string) => boolean,
): Promise<PlayerBuildResult> {
  // Never write the script into a project an editor has open (it would compile it into the user's session).
  if (editorOpen(projectPath)) return { ok: false, error: `A Unity Editor has ${projectPath} open. Close it and build again.` };
  const exePath = join(outDir, exeNameFor(await readProductName(projectPath)));
  const logPath = join(projectPath, "Logs", `${LOG_PREFIX}build.log`);
  await mkdir(outDir, { recursive: true });
  await mkdir(join(projectPath, "Logs"), { recursive: true });
  await rm(logPath, { force: true });
  const cleanup = await writeBuildScript(projectPath);
  let summary: CheckSummary;
  try {
    summary = await run(buildArgs(projectPath, exePath, logPath), opts?.signal, async (code) => {
      let log = "";
      try {
        log = await readFile(logPath, "utf8");
      } catch {
        // no log: summarizeBuild reports the exit code
      }
      return summarizeBuild(log, code, existsSync(exePath), logPath);
    });
  } finally {
    await cleanup();
  }
  if (summary.ok) return { ok: true, exePath, logPath };
  const detail = summary.errors.map((e) => e.message).find((m) => m && m !== summary.headline);
  return { ok: false, error: detail ? `${summary.headline}: ${detail}` : summary.headline, logPath: summary.logPath ?? logPath };
}
