// crash-history: turns a leftover session marker into a record (matched against system restarts), keeps the last 20,
// and answers the renderer's summary / dismiss.
import {
  CRASH_DISMISS_DAYS,
  CRASH_DISMISSED_UNTIL_KEY,
  CRASH_KEEP,
  CRASH_MATCH_MINUTES,
  CRASH_RECORDS_KEY,
  crashSummaryOf,
  type CrashRecord,
  type CrashSummary,
} from "@shared/wave13";
import type { SystemRestartEvent } from "./eventLog";

export interface CrashSettings {
  get<T = unknown>(key: string): T | null;
  set(key: string, value: unknown): void;
}

/** A record for an unclean exit at `at`: a system crash if any restart event is within ±10 minutes of it. */
export function matchCrash(at: string, events: SystemRestartEvent[] | null): CrashRecord {
  const t = Date.parse(at);
  const window = CRASH_MATCH_MINUTES * 60_000;
  const near = (events ?? []).filter((e) => Math.abs(Date.parse(e.at) - t) <= window);
  if (!near.length) return { at, kind: "unexpected" };
  const code = near.find((e) => e.bugcheck)?.bugcheck ?? null;
  return { at, kind: "system-crash", bugcheck: code };
}

function isRecord(r: unknown): r is CrashRecord {
  if (typeof r !== "object" || r === null) return false;
  const o = r as Record<string, unknown>;
  return typeof o["at"] === "string" && (o["kind"] === "unexpected" || o["kind"] === "system-crash");
}

export function createCrashHistory(deps: { settings: CrashSettings; now: () => Date }) {
  const records = (): CrashRecord[] => {
    const raw = deps.settings.get<unknown>(CRASH_RECORDS_KEY);
    return Array.isArray(raw) ? raw.filter(isRecord) : [];
  };
  const summary = (): CrashSummary => crashSummaryOf(records(), deps.settings.get<string>(CRASH_DISMISSED_UNTIL_KEY), deps.now());
  return {
    records,
    /** Adds a record, newest first, keeping the last CRASH_KEEP. */
    add(r: CrashRecord): void {
      const next = [r, ...records()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, CRASH_KEEP);
      deps.settings.set(CRASH_RECORDS_KEY, next);
    },
    summary,
    dismiss(): CrashSummary {
      deps.settings.set(CRASH_DISMISSED_UNTIL_KEY, new Date(deps.now().getTime() + CRASH_DISMISS_DAYS * 24 * 60 * 60_000).toISOString());
      return summary();
    },
  };
}
export type CrashHistory = ReturnType<typeof createCrashHistory>;
