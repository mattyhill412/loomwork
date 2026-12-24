// The usage service: scans Claude Code's session logs in the background (incrementally), stores the numbers, and
// answers UsageApi calls. Usage data stays in the local DB; nothing is sent anywhere.
import type { DatabaseSync } from "node:sqlite";
import type { UsageApi, UsageRange, UsageReport, UsageRunTag, UsageSettings, UsageSummary } from "@shared/wave8";
import type { StoredEntry } from "./repo";
import type { UsagePauseState, UsagePlusApi } from "@shared/wave9";
import { buildReport, DEFAULT_USAGE_SETTINGS, durationText, pauseState, rangeStart, sanitizeSettings, summarize, waveUsage, type AggregateInput } from "./aggregate";
import { setLaunchGate, type LaunchGate } from "./gate";
import { listLogFiles, logProjectOf, readAppended, type UsageEntry } from "./logs";
import { usageRepo } from "./repo";
import { setUsageTagSink } from "./tags";

export const USAGE_SETTINGS_KEY = "usage.settings";
export const SCAN_INTERVAL_MS = 60_000;

export interface UsageServiceDeps {
  db: DatabaseSync;
  settings: { get<T>(key: string): T | null; set(key: string, value: unknown): void };
  /** Claude Code's projects log folder, or null to never scan (smoke runs). */
  logsDir: string | null;
  projectName?: (id: string) => string | undefined;
  /** Pushed after a scan that found something new, and after settings change. */
  emit?: (s: UsageSummary) => void;
  now?: () => Date;
  intervalMs?: number;
  /** Lines between event-loop yields while reading a log. */
  yieldEvery?: number;
  /** usage-plus: pushed whenever new workers start or stop being held near the window line. */
  emitPause?: (s: UsagePauseState) => void;
}

export interface UsageService extends Omit<UsageApi, "onUsageUpdate">, Omit<UsagePlusApi, "onUsagePause"> {
  /** Starts the background scan (now, then every interval) and the tag sink. */
  start(): void;
  stop(): void;
  /** One incremental scan. Resolves true when new entries arrived. */
  scan(): Promise<boolean>;
  /** Records a tag directly (the app uses the runAgent hook instead). */
  saveTag(t: UsageRunTag): void;
  /** usage-plus: the launch gate the worker manager checks (plugged into the app-wide gate by start()). */
  gate: LaunchGate;
  /** usage-plus: recomputes the pause now (after scans and settings saves it happens on its own). */
  checkPause(): UsagePauseState;
}

const yieldNow = (): Promise<void> => new Promise((r) => setImmediate(r));

export function createUsageService(deps: UsageServiceDeps): UsageService {
  const repo = usageRepo(deps.db);
  const now = deps.now ?? (() => new Date());
  let scannedAt: string | undefined;
  let logsMissing = false;
  let running: Promise<boolean> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let restoreSink: (() => void) | null = null;
  let restoreGate: (() => void) | null = null;

  const settings = (): UsageSettings => sanitizeSettings({ ...DEFAULT_USAGE_SETTINGS, ...(deps.settings.get<UsageSettings>(USAGE_SETTINGS_KEY) ?? {}) });

  const inputOf = (entries: StoredEntry[], tags: UsageRunTag[], at: number): AggregateInput => ({
    entries,
    tags: new Map(tags.map((t) => [t.sessionId, t])),
    settings: settings(),
    now: at,
  });

  const summary = (): UsageSummary =>
    summarize(inputOf(repo.entries(), repo.tags(), now().getTime()), {
      ...(scannedAt ? { scannedAt } : {}),
      ...(logsMissing ? { logsMissing: true } : {}),
      ...(deps.logsDir ? { logsDir: deps.logsDir } : {}),
    });

  // --- usage-plus: hold new workers near the 5-hour line ---
  let pause: UsagePauseState = { paused: false };
  let pauseTimer: ReturnType<typeof setTimeout> | null = null;
  const gateListeners = new Set<() => void>();

  /** The reason with a fresh "Resets in". */
  const liveReason = (p: UsagePauseState): string | undefined =>
    p.paused && p.resetsAt ? `Waiting: your usage is near your 5-hour line. Resets in ${durationText(Date.parse(p.resetsAt) - now().getTime())}.` : p.reason;

  /** `fresh`: a summary the caller just made, so the entries aren't read twice. */
  function checkPause(fresh?: UsageSummary): UsagePauseState {
    const s = settings();
    // Only worth reading the entries when the setting is on.
    const next = s.pauseNearLine ? pauseState(fresh ?? summary(), s, now().getTime()) : { paused: false };
    const changed = next.paused !== pause.paused || next.resetsAt !== pause.resetsAt;
    pause = next;
    if (pauseTimer) clearTimeout(pauseTimer);
    pauseTimer = null;
    if (next.paused && next.resetsAt) {
      // Re-check just after the window resets, so held workers start on their own.
      pauseTimer = setTimeout(() => void checkPause(), Math.max(0, Date.parse(next.resetsAt) - now().getTime()) + 1000);
      pauseTimer.unref?.();
    }
    if (changed) {
      deps.emitPause?.(next);
      for (const l of [...gateListeners]) {
        try {
          l();
        } catch {
          // ignore
        }
      }
    }
    return next;
  }

  const gate: LaunchGate = {
    blocked() {
      // A window that ended since the last check no longer holds anything.
      if (pause.paused && pause.resetsAt && now().getTime() >= Date.parse(pause.resetsAt)) checkPause();
      return pause.paused ? (liveReason(pause) ?? "Waiting for your usage window to reset.") : null;
    },
    onChange(listener) {
      gateListeners.add(listener);
      return () => gateListeners.delete(listener);
    },
  };

  async function scanOnce(): Promise<boolean> {
    const root = deps.logsDir;
    if (!root) return false;
    let files: string[];
    try {
      files = await listLogFiles(root);
      logsMissing = false;
    } catch {
      logsMissing = true;
      scannedAt = now().toISOString();
      return false;
    }
    const includeOutside = settings().includeOutside;
    const keep = (batch: UsageEntry[]): UsageEntry[] => (includeOutside ? batch : batch.filter((e) => repo.hasTag(e.sessionId)));
    let changed = false;
    for (const file of files) {
      try {
        const r = await readAppended(file, logProjectOf(root, file), repo.fileState(file), (b) => repo.saveEntries(keep(b)), deps.yieldEvery);
        if (r) {
          repo.saveFileState(file, r);
          if (r.count > 0) changed = true;
        }
      } catch {
        // A file that vanished or can't be read is skipped; it's retried next scan.
      }
      await yieldNow();
    }
    scannedAt = now().toISOString();
    return changed;
  }

  function scan(): Promise<boolean> {
    if (running) return running;
    running = scanOnce()
      .then((changed) => {
        const fresh = changed && deps.emit ? summary() : undefined;
        if (fresh) deps.emit?.(fresh);
        checkPause(fresh);
        return changed;
      })
      .finally(() => {
        running = null;
      });
    return running;
  }

  return {
    start() {
      if (!restoreSink) restoreSink = setUsageTagSink((t) => repo.saveTag(t));
      if (!restoreGate) {
        restoreGate = setLaunchGate(gate);
        checkPause();
      }
      if (!deps.logsDir || timer) return;
      void scan().catch(() => {});
      timer = setInterval(() => void scan().catch(() => {}), deps.intervalMs ?? SCAN_INTERVAL_MS);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      restoreSink?.();
      restoreSink = null;
      restoreGate?.();
      restoreGate = null;
      if (pauseTimer) clearTimeout(pauseTimer);
      pauseTimer = null;
    },
    gate,
    checkPause: () => checkPause(),
    async usagePause() {
      return pause.paused ? { ...pause, reason: liveReason(pause) } : { paused: false };
    },
    async usageForWave(projectId: string, waveN: number) {
      if (typeof projectId !== "string" || !Number.isInteger(waveN)) throw new Error("usageForWave needs a project id and a wave number");
      const { entries, tags } = repo.forWave(projectId, waveN);
      return waveUsage(inputOf(entries, tags, now().getTime()), projectId, waveN);
    },
    scan,
    saveTag: (t) => repo.saveTag(t),
    async usageSummary() {
      return summary();
    },
    async usageReport(range: UsageRange): Promise<UsageReport> {
      const r: UsageRange = range === "today" || range === "7d" || range === "30d" || range === "all" ? range : "7d";
      const at = now().getTime();
      const from = rangeStart(r, at);
      const entries = repo.entries(from === undefined ? undefined : new Date(from).toISOString());
      return buildReport(inputOf(entries, repo.tags(), at), r, deps.projectName ?? (() => undefined));
    },
    async usageRescan() {
      if (running) await running.catch(() => false);
      await scan().catch(() => false);
      return summary();
    },
    async usageSettingsGet() {
      return settings();
    },
    async usageSettingsSave(s: UsageSettings) {
      const before = settings();
      const next = sanitizeSettings(s);
      deps.settings.set(USAGE_SETTINGS_KEY, next);
      // Turning outside use back on: re-read every log so the skipped entries come back.
      if (next.includeOutside && !before.includeOutside) {
        void (async () => {
          if (running) await running.catch(() => false);
          repo.resetFiles();
          await scan();
        })().catch(() => {});
      }
      const fresh = deps.emit ? summary() : undefined;
      if (fresh) deps.emit?.(fresh);
      checkPause(fresh);
      return next;
    },
  };
}
