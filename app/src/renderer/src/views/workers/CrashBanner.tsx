// crash-history: "Your PC restarted unexpectedly 3 times…" with Use lighter limits (after a confirm) and Dismiss (7 days).
import { useEffect, useState, type ReactElement } from "react";
import { LIGHTER_LIMITS, crashBannerSentence, type CrashSummary } from "@shared/wave13";
import { plainError } from "../../lib/format";
import { useIsMac } from "../../lib/platform";

interface Change {
  label: string;
  from: string;
  to: string;
}

const onOff = (b: boolean): string => (b ? "on" : "off");

export function CrashBanner(): ReactElement | null {
  const mac = useIsMac(); // read from the Windows System log
  const [summary, setSummary] = useState<CrashSummary | null>(null);
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const api = typeof window !== "undefined" ? window.greenlight : undefined;
    if (!api?.crashHistory) return;
    let live = true;
    api.crashHistory().then((s) => live && s && setSummary(s), () => {});
    return () => {
      live = false;
    };
  }, []);

  if (mac || !summary?.showBanner) return null;

  const run = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(plainError(e));
    } finally {
      setBusy(false);
    }
  };

  /** Shows what would change before anything is saved. */
  const ask = (): Promise<void> =>
    run(async () => {
      const [limits, unity] = await Promise.all([window.greenlight.workerLimits(), window.greenlight.unitySettingsGet()]);
      setChanges([
        { label: "Maximum workers at once", from: String(limits.maxWorkers), to: String(LIGHTER_LIMITS.maxWorkers) },
        { label: "Unity runs at once", from: String(limits.unityRuns), to: String(LIGHTER_LIMITS.unityRuns) },
        { label: "Second test copy", from: onOff(unity.parallelTests), to: onOff(LIGHTER_LIMITS.parallelTests) },
      ]);
    });

  const apply = (): Promise<void> =>
    run(async () => {
      await window.greenlight.workerLimitsSet({ maxWorkers: LIGHTER_LIMITS.maxWorkers, unityRuns: LIGHTER_LIMITS.unityRuns });
      const unity = await window.greenlight.unitySettingsGet();
      await window.greenlight.unitySettingsSave({ ...unity, parallelTests: LIGHTER_LIMITS.parallelTests });
      setChanges(null);
      setDone(true);
    });

  const dismiss = (): Promise<void> =>
    run(async () => {
      setSummary(await window.greenlight.crashHistoryDismiss());
    });

  return (
    <div className="card resume-banner" role="status" data-testid="crash-banner">
      <span className="chip warn">Restarts</span>
      <span className="small grow">{crashBannerSentence(summary.systemCrashes)}</span>
      {done ? (
        <>
          <span className="small" data-testid="crash-banner-done">
            Lighter limits are on. You can change them in Settings.
          </span>
          <button type="button" className="btn small" onClick={() => void dismiss()} disabled={busy}>
            Dismiss
          </button>
        </>
      ) : changes ? (
        <div style={{ flexBasis: "100%" }} data-testid="crash-banner-confirm">
          <p className="small">This will change:</p>
          <ul className="small">
            {changes.map((c) => (
              <li key={c.label}>
                {c.label}: {c.from} → {c.to}
              </li>
            ))}
          </ul>
          <div className="worker-actions">
            <button type="button" className="btn primary small" onClick={() => void apply()} disabled={busy}>
              {busy ? "Saving…" : "Change them"}
            </button>
            <button type="button" className="btn small" onClick={() => setChanges(null)} disabled={busy}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <>
          <button type="button" className="btn primary small" onClick={() => void ask()} disabled={busy}>
            Use lighter limits
          </button>
          <button type="button" className="btn small" onClick={() => void dismiss()} disabled={busy}>
            Dismiss
          </button>
        </>
      )}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
