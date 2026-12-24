// update-notice: the update state from the main process, kept live by its pushes.
import { useCallback, useEffect, useState } from "react";
import type { UpdateState } from "@shared/wave9";
import type { UpdateDownloadState } from "@shared/wave12";

export interface UseUpdates {
  state: UpdateState | null;
  check(): Promise<void>;
  dismiss(): Promise<void>;
  openRelease(): void;
  /** update-download: the installer download, kept live by the main process's pushes. */
  download: UpdateDownloadState | null;
  startDownload(): Promise<void>;
  showDownloaded(): void;
}

export function useUpdates(): UseUpdates {
  const [state, setState] = useState<UpdateState | null>(null);
  const [download, setDownload] = useState<UpdateDownloadState | null>(null);
  useEffect(() => {
    const api = typeof window !== "undefined" ? window.greenlight : undefined;
    if (!api?.updatesState) return;
    let live = true;
    api.updatesState().then(
      (s) => live && s && setState(s),
      () => {},
    );
    const off = api.onUpdatesState?.((s) => live && setState(s));
    // update-download
    api.updatesDownloadState?.().then(
      (d) => live && d && setDownload(d),
      () => {},
    );
    const offDl = api.onUpdatesDownload?.((d) => live && setDownload(d));
    return () => {
      live = false;
      off?.();
      offDl?.();
    };
  }, []);

  const check = useCallback(async () => {
    setState((s) => (s ? { ...s, checking: true } : s));
    try {
      setState(await window.greenlight.updatesCheck());
    } catch {
      setState((s) => (s ? { ...s, checking: false } : s));
    }
  }, []);
  const tag = state?.latestTag ?? null;
  const dismiss = useCallback(async () => {
    if (!tag) return;
    setState((s) => (s ? { ...s, dismissed: true } : s));
    try {
      setState(await window.greenlight.updatesDismiss(tag));
    } catch {
      // stays hidden for this session
    }
  }, [tag]);
  const openRelease = useCallback(() => {
    void window.greenlight.updatesOpenRelease().catch(() => {});
  }, []);
  const startDownload = useCallback(async () => {
    try {
      setDownload(await window.greenlight.updatesDownload());
    } catch {
      // the main process pushes a failed state
    }
  }, []);
  const showDownloaded = useCallback(() => {
    void window.greenlight.updatesShowDownloaded().catch(() => {});
  }, []);
  return { state, check, dismiss, openRelease, download, startDownload, showDownloaded };
}

/** "Nov 21, 2026, 3:04 PM", or "Never". */
export function formatChecked(iso: string | null): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

/** "0:07", "1:23", "1:02:05": time since `startedAt`. */
export function formatElapsed(startedAt: string | null, now: number): string {
  const t = startedAt ? Date.parse(startedAt) : NaN;
  const secs = Number.isNaN(t) ? 0 : Math.max(0, Math.floor((now - t) / 1000));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = String(secs % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** Re-renders every second while `on`, returning Date.now(). */
export function useTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}
