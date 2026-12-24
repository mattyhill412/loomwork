// usage-plus: tokens and API-equivalent cost for a wave (Design header, History) and its tasks (History).
import { useEffect, useState, type ReactElement } from "react";
import "./usage.css";
import type { UsageTotals } from "@shared/wave8";
import type { WaveUsage } from "@shared/wave9";
import { counted, useCountCacheReads } from "./basis";
import { formatMoney, formatTokens } from "./format";

export const WAVE_COST_TIP = "From your Claude's logs on this computer. The cost is what these tokens would cost at API list prices, not a bill.";

/** The wave's usage, reloaded when the project, wave or `refreshKey` changes. Null while loading or on error. */
export function useWaveUsage(projectId: string | null | undefined, waveN: number | null | undefined, refreshKey: unknown = null): WaveUsage | null {
  const [u, setU] = useState<WaveUsage | null>(null);
  useEffect(() => {
    setU(null);
    const api = typeof window !== "undefined" ? window.greenlight : undefined;
    if (!projectId || waveN === null || waveN === undefined || !api?.usageForWave) return;
    let live = true;
    api.usageForWave(projectId, waveN).then(
      (r) => live && setU(r),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [projectId, waveN, refreshKey]);
  return u;
}

/** "1.2M tokens · $4.20". */
export function costText(t: UsageTotals, countCacheReads: boolean): string {
  return `${formatTokens(counted(t, countCacheReads))} tokens · ${formatMoney(t.costUsd)}`;
}

/** A small "1.2M tokens · $4.20" chip; nothing when the totals are empty. */
export function CostLine({ totals, testId }: { totals: UsageTotals | undefined; testId?: string }): ReactElement | null {
  const [cacheReads] = useCountCacheReads();
  if (!totals || totals.messages === 0) return null;
  return (
    <span className="muted small usage-wave-cost" data-testid={testId} title={WAVE_COST_TIP}>
      {costText(totals, cacheReads)}
    </span>
  );
}

/** Loads and shows a wave's total (the Design header). */
export function WaveCost({ projectId, waveN, refreshKey }: { projectId: string; waveN: number; refreshKey?: unknown }): ReactElement | null {
  const u = useWaveUsage(projectId, waveN, refreshKey);
  return <CostLine totals={u?.totals} testId={`wave-cost-${waveN}`} />;
}
