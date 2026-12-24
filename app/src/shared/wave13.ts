// Wave 13 contract (v0.9.5, the stability wave). Append-only. One section per task: add your types ONLY inside your own section.

// ---------- mem-gate ----------
// Workers wait for free memory before their agent starts (launch, resume, answer). Running workers are never touched.

/** Settings key (in the worker-limits settings) for the free memory a worker needs before it starts, in GB. */
import { PRODUCT_NAME } from "./wave14";
export const WORKER_FREE_GB_KEY = "workers.minFreeGb";
/** Default: 3 GB. 0 turns the check off. */
export const WORKER_FREE_GB_DEFAULT = 3;
export const WORKER_FREE_GB_RANGE = { min: 0, max: 64 } as const;
/** How often a waiting worker re-checks free memory. */
export const MEMORY_RECHECK_MS = 15_000;
/** With nothing at all running, a waiting worker starts anyway after this long (so a PC that's always low still works). */
export const MEMORY_STARVE_MS = 2 * 60_000;
/** The note on a worker that started anyway after the wait above. */
export const STARTED_LOW_MEMORY = "Started with low memory";

const GIB = 1024 ** 3;

/** Clamps a stored or typed value to a whole number of GB in range; anything else gives `fallback`. */
export function clampFreeGb(v: unknown, fallback = WORKER_FREE_GB_DEFAULT): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return Math.min(WORKER_FREE_GB_RANGE.max, Math.max(WORKER_FREE_GB_RANGE.min, Math.round(v)));
}

/** "9.8 GB" (one decimal place). */
export function formatGb(bytes: number): string {
  return `${(Math.max(0, bytes) / GIB).toFixed(1)} GB`;
}

/** "Waiting for free memory (2.1 GB free, needs 3 GB)". */
export function memoryWaitNote(freeBytes: number, needGb: number): string {
  return `Waiting for free memory (${formatGb(freeBytes)} free, needs ${needGb} GB)`;
}

/** The worker memory setting and how much memory is free right now. */
export interface WorkerMemory {
  /** Free memory a worker needs before it starts, in GB (0 = off). */
  minFreeGb: number;
  /** Free memory right now, in bytes. */
  freeBytes: number;
}

export interface MemGateApi {
  workerMemory(): Promise<WorkerMemory>;
  /** Saves and applies live: raising it never stops running workers; lowering it lets waiting ones start. */
  workerMemorySet(minFreeGb: number): Promise<WorkerMemory>;
}

export const MemGateChannels = {
  get: "workers:memory",
  set: "workers:setMemory",
} as const;

// ---------- unity-light ----------
// Gentler background processes: Unity batch runs and worker/commander Claude runs start at below-normal priority
// (default on), and Unity can optionally be told to use fewer job worker threads (-job-worker-count <N>).

/** Settings keys, read live at each spawn. `unity.lowPriority` is "true"/"false" (missing means on). */
export const UNITY_LOW_PRIORITY_KEY = "unity.lowPriority";
/** "2", "4" or "8"; missing (or anything else) means Auto: no flag. */
export const UNITY_JOB_WORKERS_KEY = "unity.jobWorkers";
/** The thread counts Settings offers besides Auto. */
export const UNITY_JOB_WORKER_CHOICES = [2, 4, 8] as const;
export type UnityJobWorkers = (typeof UNITY_JOB_WORKER_CHOICES)[number];
/** The Unity command-line flag for the job worker thread count. */
export const UNITY_JOB_WORKER_FLAG = "-job-worker-count";

export interface UnityLightSettings {
  /** Run Unity and workers at lower priority. Default true. */
  lowPriority: boolean;
  /** Unity's job worker threads; null is Auto (no flag). */
  jobWorkers: UnityJobWorkers | null;
}

/** Off only when the stored value says "false" (or false); missing or anything else means on. */
export function lowPriorityOf(raw: unknown): boolean {
  return !(raw === false || raw === "false");
}

/** A stored or sent thread count when it's one of the choices, else null (Auto). */
export function jobWorkersOf(raw: unknown): UnityJobWorkers | null {
  const n = typeof raw === "string" && raw.trim() ? Number(raw) : raw;
  return (UNITY_JOB_WORKER_CHOICES as readonly unknown[]).includes(n) ? (n as UnityJobWorkers) : null;
}

export const UnityLightChannels = {
  get: "unity:lightSettings",
  save: "unity:saveLightSettings",
} as const;

export interface UnityLightApi {
  unityLightGet(): Promise<UnityLightSettings>;
  /** Writes both settings; returns what's stored. */
  unityLightSave(s: UnityLightSettings): Promise<UnityLightSettings>;
}

// ---------- crash-history ----------
// Notice unexpected exits of Greenlight and system crashes (from the Windows System log), and suggest lighter limits.

/** "unexpected": Greenlight's last session didn't end cleanly. "system-crash": and Windows restarted unexpectedly near that time. */
export type CrashKind = "unexpected" | "system-crash";

export interface CrashRecord {
  /** ISO time of the last heartbeat of the session that ended badly (close to when it ended). */
  at: string;
  kind: CrashKind;
  /** The Windows bugcheck code, like "0x1A", when the System log had one. */
  bugcheck?: string | null;
}

export interface CrashSummary {
  /** System crashes in the last CRASH_WINDOW_DAYS days. */
  systemCrashes: number;
  /** Unclean exits without a known system cause in the last CRASH_WINDOW_DAYS days. */
  unexpectedExits: number;
  /** Whether the Workers view shows the banner (2+ system crashes and not dismissed). */
  showBanner: boolean;
  /** Most recent first, at most CRASH_KEEP. */
  records: CrashRecord[];
}

export const CRASH_KEEP = 20;
export const CRASH_WINDOW_DAYS = 7;
export const CRASH_BANNER_MIN = 2;
export const CRASH_MATCH_MINUTES = 10;
export const CRASH_DISMISS_DAYS = 7;
export const CRASH_HEARTBEAT_MS = 60_000;
/** Settings keys. */
export const CRASH_RECORDS_KEY = "crashes.records";
export const CRASH_DISMISSED_UNTIL_KEY = "crashes.bannerDismissedUntil";

/** What "Use lighter limits" sets. */
export const LIGHTER_LIMITS = { maxWorkers: 2, unityRuns: 1, parallelTests: false } as const;

export const CrashHistoryChannels = {
  summary: "crashes:summary",
  dismiss: "crashes:dismiss",
} as const;

export interface CrashHistoryApi {
  /** Crash counts for the last 7 days and whether to show the banner. */
  crashHistory(): Promise<CrashSummary>;
  /** Hides the banner for CRASH_DISMISS_DAYS days. */
  crashHistoryDismiss(): Promise<CrashSummary>;
}

const DAY_MS = 24 * 60 * 60_000;

/** Counts and the banner decision, from stored records, the dismissal time and now. */
export function crashSummaryOf(records: CrashRecord[], dismissedUntil: string | null, now: Date): CrashSummary {
  const since = now.getTime() - CRASH_WINDOW_DAYS * DAY_MS;
  const recent = records.filter((r) => {
    const t = Date.parse(r.at);
    return Number.isFinite(t) && t >= since && t <= now.getTime() + 60_000;
  });
  const systemCrashes = recent.filter((r) => r.kind === "system-crash").length;
  const unexpectedExits = recent.length - systemCrashes;
  const until = dismissedUntil ? Date.parse(dismissedUntil) : NaN;
  const dismissed = Number.isFinite(until) && now.getTime() < until;
  return { systemCrashes, unexpectedExits, showBanner: systemCrashes >= CRASH_BANNER_MIN && !dismissed, records };
}

/** The banner text. */
export function crashBannerSentence(n: number): string {
  const times = n === 1 ? "once" : `${n} times`;
  return `Your PC restarted unexpectedly ${times} in the last ${CRASH_WINDOW_DAYS} days while ${PRODUCT_NAME} was busy. That usually means the PC is unstable under heavy load (often memory or overclock settings). Running fewer things at once can help.`;
}

/** The Settings line, or null when there's nothing to say. */
export function crashSettingsLine(s: Pick<CrashSummary, "systemCrashes" | "unexpectedExits">): string | null {
  const parts: string[] = [];
  if (s.systemCrashes > 0) parts.push(`${s.systemCrashes} unexpected restart${s.systemCrashes === 1 ? "" : "s"} this week`);
  if (s.unexpectedExits > 0) parts.push(`${PRODUCT_NAME} closed unexpectedly ${s.unexpectedExits === 1 ? "once" : `${s.unexpectedExits} times`} this week`);
  return parts.length ? `${parts.join(". ")}.` : null;
}
