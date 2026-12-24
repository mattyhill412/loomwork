import { useCallback, useEffect, useRef, useState } from "react";
import type { UsageRange, UsageReport, UsageSettings, UsageSummary } from "@shared/wave8";
import { plainError } from "../../lib/format";

/** How often a pushed update may re-request the report. */
export const REPORT_THROTTLE_MS = 5_000;

export interface UsageState {
  summary: UsageSummary | null;
  report: UsageReport | null;
  settings: UsageSettings | null;
  range: UsageRange;
  setRange: (r: UsageRange) => void;
  /** Loading the first summary failed. */
  loadError: string | null;
  refreshing: boolean;
  refreshError: string | null;
  refresh: () => Promise<void>;
  /** After the plan settings are saved. */
  settingsSaved: (s: UsageSettings) => void;
}

/** Loads the usage summary, the report for the picked range and the plan settings, and keeps them live. */
export function useUsage(): UsageState {
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [report, setReport] = useState<UsageReport | null>(null);
  const [settings, setSettings] = useState<UsageSettings | null>(null);
  const [range, setRangeRaw] = useState<UsageRange>("7d");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const rangeRef = useRef(range);
  const live = useRef(true);

  const loadReport = useCallback(async (r: UsageRange): Promise<void> => {
    try {
      const rep = await window.greenlight.usageReport(r);
      if (live.current && rangeRef.current === r) setReport(rep);
    } catch {
      // The summary error (if any) explains; an empty report just shows nothing.
    }
  }, []);

  useEffect(() => {
    live.current = true;
    const api = window.greenlight;
    api.usageSummary().then(
      (s) => live.current && setSummary(s),
      (e) => live.current && setLoadError(plainError(e)),
    );
    api.usageSettingsGet().then(
      (s) => live.current && setSettings(s),
      () => {},
    );
    void loadReport(rangeRef.current);

    // Pushed updates: take the new summary now, re-request the report at most every few seconds.
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = api.onUsageUpdate((s) => {
      if (!live.current) return;
      setSummary(s);
      if (timer) return;
      const wait = Math.max(0, last + REPORT_THROTTLE_MS - Date.now());
      timer = setTimeout(() => {
        timer = null;
        last = Date.now();
        void loadReport(rangeRef.current);
      }, wait);
    });
    return () => {
      live.current = false;
      if (timer) clearTimeout(timer);
      off();
    };
  }, [loadReport]);

  const setRange = useCallback(
    (r: UsageRange) => {
      rangeRef.current = r;
      setRangeRaw(r);
      void loadReport(r);
    },
    [loadReport],
  );

  const refresh = useCallback(async (): Promise<void> => {
    setRefreshing(true);
    setRefreshError(null);
    try {
      const s = await window.greenlight.usageRescan();
      if (!live.current) return;
      setSummary(s);
      setLoadError(null);
      await loadReport(rangeRef.current);
    } catch (e) {
      if (live.current) setRefreshError(`Couldn't refresh. ${plainError(e)}`);
    } finally {
      if (live.current) setRefreshing(false);
    }
  }, [loadReport]);

  const settingsSaved = useCallback(
    (s: UsageSettings) => {
      setSettings(s);
      window.greenlight.usageSummary().then(
        (sum) => live.current && setSummary(sum),
        () => {},
      );
      void loadReport(rangeRef.current);
    },
    [loadReport],
  );

  return { summary, report, settings, range, setRange, loadError, refreshing, refreshError, refresh, settingsSaved };
}

/** The current time, re-rendered every `everyMs`. */
export function useNow(everyMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}
