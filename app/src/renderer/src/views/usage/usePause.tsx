// usage-plus: whether new workers are held near the 5-hour line (pushed by main), for the Workers view and status bar.
import { useContext, useEffect, useState, type ReactElement } from "react";
import "./usage.css";
import type { UsagePauseState } from "@shared/wave9";
import { ViewContext } from "../../shell/useView";
import { formatDuration } from "./format";
import { useNow } from "./useUsage";

export function useUsagePause(): UsagePauseState | null {
  const [state, setState] = useState<UsagePauseState | null>(null);
  useEffect(() => {
    const api = typeof window !== "undefined" ? window.greenlight : undefined;
    if (!api?.usagePause || !api.onUsagePause) return;
    let live = true;
    api.usagePause().then(
      (s) => live && setState(s),
      () => {},
    );
    const off = api.onUsagePause((s) => live && setState(s));
    return () => {
      live = false;
      off();
    };
  }, []);
  return state;
}

/** "Waiting: your usage is near your 5-hour line. Resets in 1 h 12 min.", with a live countdown. */
export function pauseText(p: UsagePauseState, now: number): string {
  if (p.resetsAt) return `Waiting: your usage is near your 5-hour line. Resets in ${formatDuration(new Date(p.resetsAt).getTime() - now)}.`;
  return p.reason ?? "Waiting: your usage is near your 5-hour line.";
}

/** A note in the Workers view while new workers are held. Hidden otherwise. */
export function UsagePauseNote(): ReactElement | null {
  const p = useUsagePause();
  const now = useNow(30_000);
  const view = useContext(ViewContext);
  if (!p?.paused) return null;
  return (
    <div className="card usage-paused" role="status" data-testid="usage-pause-note">
      <span className="chip warn">New workers paused</span>
      <span className="small">{pauseText(p, now)} Running workers keep going.</span>
      <button type="button" className="btn small" onClick={() => view?.setView("usage")}>
        Open Usage
      </button>
    </div>
  );
}
