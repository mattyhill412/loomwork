// The PATH fix for Macs. An app opened from Finder gets a minimal PATH, so claude, git, gh and the tools Claude calls are
// missing. Once at startup we ask the user's login shell for its PATH and nothing else: the shell runs `printenv PATH`
// between two unique markers, everything outside the markers is dropped, and no other variable is ever asked for or logged.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { posix } from "node:path";

export const SHELL_PATH_TIMEOUT_MS = 5_000;
const MAX_OUTPUT = 1024 * 1024;

/** Runs `shell args` and resolves with what it printed up to `endMarker`, or null (failed, too slow, no marker). */
export type ShellRunner = (shell: string, args: string[], endMarker: string, timeoutMs: number) => Promise<string | null>;

export interface ShellPathDeps {
  platform: NodeJS.Platform;
  /** Read for SHELL and PATH. Only PATH is ever written. */
  env: NodeJS.ProcessEnv;
  homedir: string;
  run?: ShellRunner;
  timeoutMs?: number;
  marker?: string;
}

/** Its own process group (and no terminal), so a shell that hangs can be stopped with everything its startup files began. */
export const runShell: ShellRunner = (shell, args, endMarker, timeoutMs) =>
  new Promise((resolve) => {
    let out = "";
    let settled = false;
    const child = spawn(shell, args, { stdio: ["ignore", "pipe", "ignore"], detached: true });
    const finish = (value: string | null, kill: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.destroy();
      if (kill && child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // already gone
        }
      }
      child.unref();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null, true), timeoutMs);
    child.on("error", () => finish(null, false));
    child.on("close", () => finish(null, false));
    child.stdout.on("error", () => {});
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      out += d;
      // Done at the end marker, not at exit: something the startup files left running can hold the output open.
      if (out.includes(endMarker)) finish(out, false);
      else if (out.length > MAX_OUTPUT) finish(null, true);
    });
  });

const absolute = (path: string | undefined | null): string[] => (path ?? "").split(":").filter((d) => d.startsWith("/"));

/** Joins PATH lists in order: absolute folders only, each one once. */
export const mergePath = (...lists: (string | undefined | null)[]): string => [...new Set(lists.flatMap(absolute))].join(":");

/** The folders tools usually live in, for when the shell can't tell us. */
export const usualFolders = (home: string): string[] => [posix.join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];

/** The login shell's PATH, or null when it couldn't say. */
export async function askShellForPath(deps: ShellPathDeps): Promise<string | null> {
  const shell = deps.env["SHELL"]?.startsWith("/") ? deps.env["SHELL"] : "/bin/zsh";
  const id = deps.marker ?? randomUUID();
  const begin = `__LOOMWORK_PATH_${id}__`;
  const end = `__LOOMWORK_END_${id}__`;
  // printenv, not "$PATH": it prints the same text whatever the shell's own syntax is (fish keeps PATH as a list).
  const script = `/usr/bin/printf %s ${begin}; /usr/bin/printenv PATH; /usr/bin/printf %s ${end}`;
  // -i as well as -l: many tools add their folder in .zshrc, which only an interactive shell reads.
  const out = await (deps.run ?? runShell)(shell, ["-ilc", script], end, deps.timeoutMs ?? SHELL_PATH_TIMEOUT_MS).catch(() => null);
  if (out === null) return null;
  const from = out.lastIndexOf(begin);
  const to = out.indexOf(end, from);
  if (from < 0 || to < 0) return null;
  return mergePath(out.slice(from + begin.length, to).trim()) || null;
}

/** Puts the shell's PATH into `env.PATH`, keeping what was there; without an answer, adds the usual folders at the end. */
export async function fixMacPath(deps: ShellPathDeps): Promise<void> {
  if (deps.platform !== "darwin") return;
  const found = await askShellForPath(deps);
  deps.env["PATH"] = found ? mergePath(found, deps.env["PATH"]) : mergePath(deps.env["PATH"], usualFolders(deps.homedir).join(":"));
}

let pending: Promise<void> | null = null;

/** Starts the fix without waiting for it, so the window opens right away. Does nothing off a Mac or under smoke. */
export function startPathFix(o: { smoke: boolean } & Partial<ShellPathDeps>): void {
  const deps: ShellPathDeps = { platform: process.platform, env: process.env, homedir: homedir(), ...o };
  if (deps.platform !== "darwin" || o.smoke) return;
  const run: Promise<void> = fixMacPath(deps)
    .catch(() => {})
    .then(() => {
      if (pending === run) pending = null;
    });
  pending = run;
}

/** What code that starts a user's tool waits for first: the running fix, or null when PATH is ready (always on Windows). */
export const pathPending = (): Promise<void> | null => pending;
