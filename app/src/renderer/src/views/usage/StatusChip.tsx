import { useContext, useEffect, useState, type ReactElement } from "react";
import "./usage.css";
import type { UsageSummary, UsageWarningState } from "@shared/wave8";
import { ViewContext } from "../../shell/useView";
import { pauseText, useUsagePause } from "./usePause";

/** The worst near/over warning, or null when everything is ok. */
export function worstWarning(s: UsageSummary | null): UsageWarningState | null {
  const hot = (s?.warnings ?? []).filter((w) => w.level !== "ok");
  if (!hot.length) return null;
  return hot.sort((a, b) => (a.level === b.level ? b.ratio - a.ratio : a.level === "over" ? -1 : 1))[0]!;
}

/** Status-bar chip: "Usage: 85 % of your window line", amber when near, red when over. Hidden otherwise. Opens Usage. */
export function UsageStatusChip(): ReactElement | null {
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const view = useContext(ViewContext);
  useEffect(() => {
    const api = typeof window !== "undefined" ? window.greenlight : undefined;
    if (!api?.usageSummary || !api.onUsageUpdate) return;
    let live = true;
    api.usageSummary().then(
      (s) => live && setSummary(s),
      () => {},
    );
    const off = api.onUsageUpdate((s) => live && setSummary(s));
    return () => {
      live = false;
      off();
    };
  }, []);
  const pause = useUsagePause();
  const w = worstWarning(summary);
  // usage-plus: held workers come first, since they're why nothing is starting.
  if (pause?.paused)
    return (
      <button type="button" className="chip warn sb-usage" data-testid="usage-status-chip" title={pauseText(pause, Date.now())} onClick={() => view?.setView("usage")}>
        Usage: new workers paused
      </button>
    );
  if (!w) return null;
  const text = `Usage: ${Math.round(w.ratio * 100)} % of your ${w.id === "window" ? "window" : "weekly"} line`;
  return (
    <button type="button" className={`chip ${w.level === "over" ? "bad" : "warn"} sb-usage`} data-testid="usage-status-chip" title="Open Usage" onClick={() => view?.setView("usage")}>
      {text}
    </button>
  );
}
