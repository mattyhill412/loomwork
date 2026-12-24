// unity-light: gentler background processes. Unity batch runs and worker/commander Claude runs start at below-normal
// priority (Windows and Mac, setting `unity.lowPriority`, default on), and Unity batch runs can get `-job-worker-count <N>`
// (setting `unity.jobWorkers`, default Auto: no flag). Both settings are read live at each spawn.
import { constants as osConstants, setPriority as osSetPriority } from "node:os";
import { UNITY_JOB_WORKERS_KEY, UNITY_JOB_WORKER_FLAG, UNITY_LOW_PRIORITY_KEY, jobWorkersOf, lowPriorityOf, type UnityJobWorkers } from "@shared/wave13";

export type LightSettingsReader = (key: string) => unknown;

/** What lowering a priority needs; tests pass a fake. */
export interface PriorityDeps {
  platform: NodeJS.Platform;
  setPriority: (pid: number, priority: number) => void;
  belowNormal: number;
}

const realPriorityDeps = (): PriorityDeps => ({
  platform: process.platform,
  setPriority: (pid, priority) => osSetPriority(pid, priority),
  belowNormal: osConstants.priority.PRIORITY_BELOW_NORMAL,
});

let liveRead: LightSettingsReader | null = null;
let priorityDeps: PriorityDeps | null = null;

/** Gives this module the app's settings; null forgets them (defaults again: low priority on, Auto threads). */
export function setLightLoadSettings(read: LightSettingsReader | null): void {
  liveRead = read;
}

/** Tests only: replace how priorities are set (null goes back to the real os module). */
export function setPriorityDepsForTests(deps: PriorityDeps | null): void {
  priorityDeps = deps;
}

function readSafe(key: string): unknown {
  try {
    return liveRead?.(key);
  } catch {
    return undefined;
  }
}

/** Whether background processes should start at lower priority right now (missing setting means on). */
export const lowPriorityOn = (): boolean => lowPriorityOf(readSafe(UNITY_LOW_PRIORITY_KEY));

/** Unity's job worker thread limit right now, or null for Auto. */
export const liveJobWorkers = (): UnityJobWorkers | null => jobWorkersOf(readSafe(UNITY_JOB_WORKERS_KEY));

/** Sets a process to below-normal priority on Windows and Mac (its children inherit it). Never throws; true when it was set. */
export function lowerPriority(pid: number | undefined, deps: PriorityDeps = priorityDeps ?? realPriorityDeps()): boolean {
  if ((deps.platform !== "win32" && deps.platform !== "darwin") || typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    deps.setPriority(pid, deps.belowNormal);
    return true;
  } catch {
    return false; // the process already exited, or no rights: it just runs at normal priority
  }
}

/** Lowers a just-started background process's priority when the setting is on. Never throws. */
export function applyLowPriority(pid: number | undefined): boolean {
  return lowPriorityOn() ? lowerPriority(pid) : false;
}

/** Unity batch args with `-job-worker-count <N>` added when a limit is set (and not already there). */
export function withJobWorkers(args: string[], workers: UnityJobWorkers | null = liveJobWorkers()): string[] {
  if (workers === null || args.includes(UNITY_JOB_WORKER_FLAG)) return args;
  return [...args, UNITY_JOB_WORKER_FLAG, String(workers)];
}
