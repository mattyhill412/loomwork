// Starting batch Unity processes, and Library/ seeding with robocopy. Both are injectable so tests use fakes.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, isAbsolute } from "node:path";
import { getGitExecutable } from "../../git";
import { killTree } from "../../agents/exec";
import { ownTree, TREE_SPAWN } from "../../agents/processTree";

/** How to start Unity. In the app: { path: "...\Unity.exe" }. In tests: node + the fake Unity script. */
export interface UnityCommand {
  path: string;
  prefixArgs?: string[];
  env?: NodeJS.ProcessEnv;
}

export interface SpawnOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  /** Called with the child's pid once it has started (for cleaning up its import workers after a kill). */
  onSpawn?: (pid: number | undefined) => void;
}

/** Starts a process and resolves with its exit code (null if killed or it failed to start). Never rejects. */
export type ProcessRunner = (file: string, args: string[], opts: SpawnOptions) => Promise<number | null>;

export const spawnProcess: ProcessRunner = (file, args, opts) =>
  new Promise((resolve) => {
    if (opts.signal?.aborted) return resolve(null);
    const child = spawn(file, args, { cwd: opts.cwd, env: opts.env, windowsHide: true, stdio: "ignore", ...TREE_SPAWN });
    ownTree(child);
    opts.onSpawn?.(child.pid);
    const onAbort = (): void => killTree(child.pid, () => child.kill());
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    let settled = false;
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      opts.signal?.removeEventListener("abort", onAbort);
      resolve(code);
    };
    child.on("error", () => finish(null));
    child.on("exit", (code) => finish(code));
  });

/** Folders that hold git.exe, for Unity's git-URL packages. */
export function defaultGitDirs(): string[] {
  const dirs = ["C:\\Program Files\\Git\\cmd"];
  const exe = getGitExecutable();
  if (isAbsolute(exe)) dirs.unshift(dirname(exe));
  return dirs.filter((d) => existsSync(d));
}

/** process.env with the given folders put in front of PATH (Windows env keys are case-insensitive: keep the existing key). */
export function envWithPath(extraDirs: string[], base: NodeJS.ProcessEnv = process.env, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, ...extra };
  const key = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
  env[key] = [...extraDirs, env[key] ?? ""].filter(Boolean).join(delimiter);
  return env;
}

/** The robocopy flags new-task.ps1 uses to seed Library/: skip lock files and the folders Unity rebuilds anyway. */
export const LIBRARY_ROBOCOPY_FLAGS = [
  "/E", "/MT:16", "/R:1", "/W:1",
  "/XF", "*-lock", "UnityLockfile",
  "/XD", "ScriptAssemblies", "Bee",
  "/NFL", "/NDL", "/NJH", "/NJS", "/NP",
];

/** Copies a folder with robocopy. Resolves with robocopy's exit code (below 8 means success). */
export type Robocopy = (src: string, dst: string, flags: string[]) => Promise<number | null>;

export const realRobocopy: Robocopy = (src, dst, flags) =>
  spawnProcess("robocopy", [src, dst, ...flags], { cwd: dirname(dst), env: process.env });
