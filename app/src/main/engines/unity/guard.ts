// Keeps batch Unity runs from hanging forever. Batch Unity sometimes logs that it is quitting and then never exits
// (seen as "Batchmode quit successfully invoked" followed by "Curl error 42: Callback aborted"), so the runner
// watches the -logFile: once Unity says it's done, it gets a grace period to exit before Loomwork closes it.
// Every run also has an overall time limit per kind.
import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import { PRODUCT_NAME } from "@shared/wave14"; // project-contract
import { execCapture } from "../../agents/exec";
import type { ProcessRunner, UnityCommand } from "./run";
import { applyLowPriority, withJobWorkers } from "./lightLoad"; // unity-light

export type UnityRunKind = "compile" | "tests" | "build";

/** Overall time limits per run kind (tests: per platform). */
export const DEFAULT_TIMEOUT_MINUTES: Record<UnityRunKind, number> = { compile: 20, tests: 45, build: 60 };

/** Settings keys that may override the limits (minutes). */
export const timeoutSettingKey = (kind: UnityRunKind): string => `unity.timeoutMinutes.${kind}`;

/** How long Unity gets to exit after it logged that it's quitting. */
export const DEFAULT_QUIT_GRACE_MS = 60_000;

/** Lines batch Unity logs when it has finished and is shutting down. */
export const QUIT_MARKERS = ["Batchmode quit successfully invoked", "Exiting batchmode successfully now!"] as const;

export const CLOSED_BY_GREENLIGHT = `Unity finished but didn't close; ${PRODUCT_NAME} closed it.`;

export const hasQuitMarker = (text: string): boolean => QUIT_MARKERS.some((m) => text.includes(m));

const KIND_LABEL: Record<UnityRunKind, string> = { compile: "the compile check", tests: "the tests", build: "the build" };

const formatLimit = (ms: number): string => {
  if (ms >= 60_000) {
    const min = Math.round(ms / 60_000);
    return `${min} minute${min === 1 ? "" : "s"}`;
  }
  const s = Math.max(1, Math.round(ms / 1000));
  return `${s} second${s === 1 ? "" : "s"}`;
};

/** The plain reason a run that hit its time limit fails with. */
export const timeoutMessage = (kind: UnityRunKind, ms: number): string =>
  `Unity didn't finish ${KIND_LABEL[kind]} within ${formatLimit(ms)}, so ${PRODUCT_NAME} stopped it.`;

/** The same reason for a model export (not a run kind with its own setting). */
export const exportTimeoutMessage = (ms: number): string =>
  `Unity didn't finish the model export within ${formatLimit(ms)}, so ${PRODUCT_NAME} stopped it.`;

export const TIMEOUT_HEADLINE = "Unity took too long";

/**
 * Polls a log file Unity is writing, reading only the new bytes, and calls `onQuit` once when a quit marker shows up.
 * Unity rewrites the file from the start when it opens it, so a shrinking file is read again from the top.
 */
export function watchLogForQuit(path: string, pollMs: number, onQuit: () => void): { stop(): void } {
  let offset = 0;
  let tail = "";
  let busy = false;
  let stopped = false;
  const longest = Math.max(...QUIT_MARKERS.map((m) => m.length));
  const poll = async (): Promise<void> => {
    if (busy || stopped) return;
    busy = true;
    try {
      const fh = await open(path, "r");
      try {
        const { size } = await fh.stat();
        if (size < offset) {
          offset = 0;
          tail = "";
        }
        if (size > offset) {
          const buf = Buffer.alloc(size - offset);
          const { bytesRead } = await fh.read(buf, 0, buf.length, offset);
          offset += bytesRead;
          const text = tail + buf.subarray(0, bytesRead).toString("utf8");
          if (hasQuitMarker(text) && !stopped) {
            stopped = true;
            clearInterval(timer);
            onQuit();
            return;
          }
          tail = text.slice(-longest);
        }
      } finally {
        await fh.close();
      }
    } catch {
      // not written yet, or briefly locked: try again next poll
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void poll(), pollMs);
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}

/** Kills a killed Unity's leftover import workers (`-name AssetImportWorker*` with `-parentPid <pid>`). */
export type ImportWorkerKiller = (parentPid: number) => Promise<void>;

export const killImportWorkers: ImportWorkerKiller = async (parentPid) => {
  if (process.platform !== "win32" || !Number.isInteger(parentPid)) return;
  const script =
    `Get-CimInstance Win32_Process -Filter "Name='Unity.exe'" | Where-Object { ` +
    `$_.CommandLine -match '-name\\s+"?AssetImportWorker' -and $_.CommandLine -match '-parentPid\\s+"?${parentPid}\\b' } | ` +
    `ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
  await execCapture("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { timeoutMs: 30_000 });
};

/** Removes a Temp/UnityLockfile a killed Unity left behind (best effort: a file still held stays). */
export async function removeStaleLockfile(projectPath: string): Promise<void> {
  try {
    await rm(join(projectPath, "Temp", "UnityLockfile"), { force: true });
  } catch {
    // still held by something: the next run's editor check reports it
  }
}

/** How a guarded Unity run ended: Unity exited by itself, Loomwork closed it after its quit line, or it hit the limit. */
export type GuardedEnding = "exited" | "closed" | "timeout";

export interface GuardedRunOptions {
  runProcess: ProcessRunner;
  command: UnityCommand;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Aborts the run (cancel). The caller decides what a cancel means. */
  signal?: AbortSignal;
  /** Overall time limit for this run. */
  limitMs: number;
  /** How long Unity gets to exit after logging its quit line. */
  quitGraceMs: number;
  /** How often the -logFile is checked for the quit line. */
  logPollMs: number;
  killImportWorkers: ImportWorkerKiller;
}

export interface GuardedRunResult {
  code: number | null;
  ending: GuardedEnding;
  /** True when the run was stopped for any reason (cancel, timeout, closed after quitting). */
  killed: boolean;
}

/**
 * The hang guard every batch Unity run shares (check, tests, build, model export): watches the -logFile from `args`
 * (a Unity that logged its quit line but doesn't exit is closed after `quitGraceMs`), stops at `limitMs`, and after
 * any kill cleans up Unity's import workers and the leftover lockfile in `cwd`.
 */
export async function runGuarded(o: GuardedRunOptions): Promise<GuardedRunResult> {
  const li = o.args.indexOf("-logFile");
  const logPath = li >= 0 ? o.args[li + 1] : undefined;
  // An old log still holds the last run's quit line: never let it end this run early.
  if (logPath) await rm(logPath, { force: true }).catch(() => {});
  const inner = new AbortController();
  const onOuter = (): void => inner.abort();
  if (o.signal?.aborted) inner.abort();
  o.signal?.addEventListener("abort", onOuter, { once: true });
  let pid: number | undefined;
  let quitSeen = false;
  let ending: "closed" | "timeout" | null = null;
  const end = (why: "closed" | "timeout"): void => {
    if (ending || inner.signal.aborted) return;
    ending = why;
    inner.abort();
  };
  const limit = setTimeout(() => end(quitSeen ? "closed" : "timeout"), o.limitMs);
  let grace: ReturnType<typeof setTimeout> | undefined;
  const watcher = logPath
    ? watchLogForQuit(logPath, o.logPollMs, () => {
        quitSeen = true;
        grace = setTimeout(() => end("closed"), o.quitGraceMs);
      })
    : null;
  let code: number | null;
  try {
    // unity-light: Auto threads unless Settings > Unity sets a limit; below-normal priority unless turned off.
    code = await o.runProcess(o.command.path, [...(o.command.prefixArgs ?? []), ...withJobWorkers(o.args)], {
      cwd: o.cwd,
      env: o.env,
      signal: inner.signal,
      onSpawn: (p) => {
        pid = p;
        applyLowPriority(p);
      },
    });
  } finally {
    clearTimeout(limit);
    clearTimeout(grace);
    watcher?.stop();
    o.signal?.removeEventListener("abort", onOuter);
  }
  const killed = inner.signal.aborted;
  if (killed) {
    if (pid !== undefined) await o.killImportWorkers(pid).catch(() => {});
    await removeStaleLockfile(o.cwd);
  }
  return { code, ending: ending ?? "exited", killed };
}

/** Reads one setting (the store's settings repo once it's open). */
export type SettingsReader = (key: string) => unknown;

/** A run kind's limit in ms from its `unity.timeoutMinutes.<kind>` setting; undefined when unset or not a positive number. */
export function timeoutFromSettings(read: SettingsReader | null | undefined, kind: UnityRunKind): number | undefined {
  if (!read) return undefined;
  let raw: unknown;
  try {
    raw = read(timeoutSettingKey(kind));
  } catch {
    return undefined;
  }
  const min = typeof raw === "string" && raw.trim() ? Number(raw) : raw;
  return typeof min === "number" && Number.isFinite(min) && min > 0 ? Math.round(min * 60_000) : undefined;
}

// --- new-project (Wave 12): the time limit for creating a project (`Unity.exe -createProject`). Append-only. ---

/** Creating a new project gets its own limit (default 20 minutes), read from `unity.timeoutMinutes.create`. */
export const CREATE_TIMEOUT_MINUTES = 20;
export const CREATE_TIMEOUT_SETTING = "unity.timeoutMinutes.create";

/** The create limit in ms: the setting when it's a positive number of minutes, else the default. */
export function createTimeoutMs(read: SettingsReader | null | undefined): number {
  let raw: unknown;
  try {
    raw = read?.(CREATE_TIMEOUT_SETTING);
  } catch {
    raw = undefined;
  }
  const min = typeof raw === "string" && raw.trim() ? Number(raw) : raw;
  return typeof min === "number" && Number.isFinite(min) && min > 0 ? Math.round(min * 60_000) : CREATE_TIMEOUT_MINUTES * 60_000;
}

/** The plain reason a project creation that hit its time limit fails with. */
export const createTimeoutMessage = (ms: number): string =>
  `Unity didn't finish creating the project within ${formatLimit(ms)}, so ${PRODUCT_NAME} stopped it.`;
