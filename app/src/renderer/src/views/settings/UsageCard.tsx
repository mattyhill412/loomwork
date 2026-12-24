import { useEffect, useState, type ReactElement } from "react";
import type { UsageSettings } from "@shared/wave8";
import { plainError } from "../../lib/format";
import { PlanSettingsForm } from "../usage/PlanSettings";

/** Settings: the user's plan, usage warning lines, weekly reset and whether to count use outside Greenlight. */
export function UsageCard(): ReactElement {
  const [s, setS] = useState<UsageSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    window.greenlight.usageSettingsGet().then(
      (v) => live && setS(v),
      (e) => live && setError(plainError(e)),
    );
    return () => {
      live = false;
    };
  }, []);
  return (
    <div className="card" aria-labelledby="usage-card-title" data-testid="usage-card">
      <h3 id="usage-card-title">Usage</h3>
      <p className="muted small">Your plan and the warning lines for the Usage view. Your plan's exact limits aren't published, so the lines are yours to set.</p>
      {s ? (
        <PlanSettingsForm idPrefix="usage-settings" initial={s} onSaved={setS} />
      ) : error ? (
        <p className="error" role="alert">
          Couldn't load your usage settings. {error}
        </p>
      ) : (
        <p className="muted small">Loading</p>
      )}
    </div>
  );
}
