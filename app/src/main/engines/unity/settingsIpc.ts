// unity-settings: the Unity card in Settings. Time limits go to the existing `unity.timeoutMinutes.<kind>` keys (read
// live by guard.ts at each run); the second test copy goes to `unity.parallelTests` (read live by the commander).
import {
  UNITY_PARALLEL_TESTS_KEY,
  UNITY_TIMEOUT_RANGE,
  UnitySettingsChannels,
  type UnitySettings,
  type UnityTimeoutKind,
} from "@shared/wave10";
import { timeoutSettingKey } from "./guard";
import {
  UNITY_JOB_WORKERS_KEY,
  UNITY_JOB_WORKER_CHOICES,
  UNITY_LOW_PRIORITY_KEY,
  UnityLightChannels,
  jobWorkersOf,
  lowPriorityOf,
  type UnityLightSettings,
} from "@shared/wave13"; // unity-light

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

export interface UnitySettingsStore {
  get<T = unknown>(key: string): T | null;
  /** null deletes the key. */
  set(key: string, value: unknown): void;
}

const KINDS: UnityTimeoutKind[] = ["compile", "tests", "build"];

/** A stored or sent limit as whole minutes in range, or null (use the default). */
function minutesOf(raw: unknown): number | null {
  const n = typeof raw === "string" && raw.trim() ? Number(raw) : raw;
  if (typeof n !== "number" || !Number.isInteger(n)) return null;
  return n >= UNITY_TIMEOUT_RANGE.min && n <= UNITY_TIMEOUT_RANGE.max ? n : null;
}

/** Whether PlayMode tests may run in a second copy: off only when the setting says "false"; missing means on. */
export function parallelTestsFromSettings(read: (key: string) => unknown): boolean {
  let raw: unknown;
  try {
    raw = read(UNITY_PARALLEL_TESTS_KEY);
  } catch {
    return true;
  }
  return !(raw === false || raw === "false");
}

export function getUnitySettings(settings: UnitySettingsStore): UnitySettings {
  const timeoutMinutes = {} as UnitySettings["timeoutMinutes"];
  for (const k of KINDS) timeoutMinutes[k] = minutesOf(settings.get(timeoutSettingKey(k)));
  return { timeoutMinutes, parallelTests: parallelTestsFromSettings((key) => settings.get(key)) };
}

export function saveUnitySettings(settings: UnitySettingsStore, s: UnitySettings): UnitySettings {
  if (typeof s !== "object" || s === null || typeof s.timeoutMinutes !== "object" || s.timeoutMinutes === null || typeof s.parallelTests !== "boolean") {
    throw new Error("unity:saveSettings needs the Unity settings");
  }
  for (const k of KINDS) {
    const v = s.timeoutMinutes[k];
    if (v !== null && v !== undefined && minutesOf(v) === null) {
      throw new Error(`Time limits must be whole minutes from ${UNITY_TIMEOUT_RANGE.min} to ${UNITY_TIMEOUT_RANGE.max}.`);
    }
  }
  for (const k of KINDS) settings.set(timeoutSettingKey(k), minutesOf(s.timeoutMinutes[k]));
  settings.set(UNITY_PARALLEL_TESTS_KEY, s.parallelTests ? "true" : "false");
  return getUnitySettings(settings);
}

export function registerUnitySettingsIpc(ipc: IpcMainLike, settings: UnitySettingsStore): void {
  ipc.handle(UnitySettingsChannels.get, () => getUnitySettings(settings));
  ipc.handle(UnitySettingsChannels.save, (_e, s) => saveUnitySettings(settings, s as UnitySettings));
}

// ---------- unity-light: lower priority and Unity's thread limit (Settings > Unity), read live by lightLoad.ts ----------

export function getUnityLightSettings(settings: UnitySettingsStore): UnityLightSettings {
  return { lowPriority: lowPriorityOf(settings.get(UNITY_LOW_PRIORITY_KEY)), jobWorkers: jobWorkersOf(settings.get(UNITY_JOB_WORKERS_KEY)) };
}

export function saveUnityLightSettings(settings: UnitySettingsStore, s: UnityLightSettings): UnityLightSettings {
  if (typeof s !== "object" || s === null || typeof s.lowPriority !== "boolean") throw new Error("unity:saveLightSettings needs the settings");
  if (s.jobWorkers !== null && s.jobWorkers !== undefined && jobWorkersOf(s.jobWorkers) === null) {
    throw new Error(`Unity's threads can be Auto, ${UNITY_JOB_WORKER_CHOICES.join(", ")}.`);
  }
  settings.set(UNITY_LOW_PRIORITY_KEY, s.lowPriority ? "true" : "false");
  const n = jobWorkersOf(s.jobWorkers);
  settings.set(UNITY_JOB_WORKERS_KEY, n === null ? null : String(n));
  return getUnityLightSettings(settings);
}

export function registerUnityLightIpc(ipc: IpcMainLike, settings: UnitySettingsStore): void {
  ipc.handle(UnityLightChannels.get, () => getUnityLightSettings(settings));
  ipc.handle(UnityLightChannels.save, (_e, s) => saveUnityLightSettings(settings, s as UnityLightSettings));
}
