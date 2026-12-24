import { useEffect, useMemo, useRef, useState, type ReactElement, type RefObject } from "react";
import type { UsageBucket } from "@shared/wave8";
import { ALL, type CountFn } from "./Breakdowns";
import { dayLabel, formatMoney, formatTokens, modelLabel } from "./format";

/** How many model colours the theme defines (--usage-m1 .. --usage-m5); the rest share the last one. */
const COLORS = 5;
/** Fallback width before the chart is measured (and in tests). */
const DEFAULT_W = 720;
const H = 200;
const PAD_L = 44;
const PAD_B = 22;
const PAD_T = 8;

export function modelColor(i: number): string {
  return `var(--usage-m${Math.min(i, COLORS - 1) + 1})`;
}

/** Models across all days, biggest first, so colours stay stable across bars. */
export function modelOrder(days: UsageBucket[], count: CountFn = ALL): string[] {
  const sums = new Map<string, number>();
  for (const d of days) for (const [m, t] of Object.entries(d.byModel ?? {})) sums.set(m, (sums.get(m) ?? 0) + count(t));
  return [...sums.entries()].sort((a, b) => b[1] - a[1]).map(([m]) => m);
}

/** A daily bar chart stacked by model. Plain SVG; hovering (or focusing) a day shows its numbers. */
export function DailyChart({ days, count = ALL }: { days: UsageBucket[]; count?: CountFn }): ReactElement {
  const [hover, setHover] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const W = useWidth(box);
  const models = useMemo(() => modelOrder(days, count), [days, count]);
  const max = Math.max(1, ...days.map((d) => count(d.totals)));
  const plotW = W - PAD_L;
  const plotH = H - PAD_B - PAD_T;
  const slot = days.length ? plotW / days.length : plotW;
  const barW = Math.max(2, Math.min(36, slot * 0.7));
  const labelEvery = Math.max(1, Math.ceil(days.length / 10));

  if (!days.some((d) => count(d.totals) > 0)) {
    return (
      <div className="usage-chart" ref={box}>
        <p className="muted small usage-chart-empty">No use in this range yet.</p>
      </div>
    );
  }

  const h = hover !== null ? days[hover] : undefined;
  return (
    <div className="usage-chart" ref={box} onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Tokens per day, by model" data-testid="usage-chart">
        {[0, 0.5, 1].map((f) => {
          const y = PAD_T + plotH * (1 - f);
          return (
            <g key={f} className="usage-grid">
              <line x1={PAD_L} x2={W} y1={y} y2={y} />
              <text x={PAD_L - 6} y={y + 4} textAnchor="end">
                {formatTokens(max * f)}
              </text>
            </g>
          );
        })}
        {days.map((d, i) => {
          const x = PAD_L + slot * i + (slot - barW) / 2;
          let y = PAD_T + plotH;
          const segs = models
            .map((m, mi) => {
              const t = d.byModel?.[m];
              return { m, mi, v: t ? count(t) : 0 };
            })
            .filter((s) => s.v > 0);
          // Days without a per-model split still get one bar.
          if (!segs.length && count(d.totals) > 0) segs.push({ m: "", mi: COLORS - 1, v: count(d.totals) });
          return (
            <g
              key={d.key}
              className={`usage-day${hover === i ? " hover" : ""}`}
              data-testid={`usage-day-${d.key}`}
              tabIndex={0}
              aria-label={`${d.label || dayLabel(d.key)}: ${formatTokens(count(d.totals))} tokens`}
              onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
            >
              <rect className="usage-hit" x={PAD_L + slot * i} y={PAD_T} width={slot} height={plotH} />
              {segs.map((s) => {
                const hh = (s.v / max) * plotH;
                y -= hh;
                return <rect key={s.m} x={x} y={y} width={barW} height={Math.max(0, hh)} rx={1.5} style={{ fill: modelColor(s.mi) }} />;
              })}
              {i % labelEvery === 0 ? (
                <text className="usage-axis" x={x + barW / 2} y={H - 6} textAnchor="middle">
                  {d.label || dayLabel(d.key)}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      {h ? (
        <div
          className={`usage-tip ${hover! < days.length / 2 ? "right" : "left"}`}
          role="tooltip"
          data-testid="usage-tip"
          style={{ left: `${((PAD_L + slot * (hover! + 0.5)) / W) * 100}%` }}
        >
          <b>{h.label || dayLabel(h.key)}</b>
          <div className="usage-tip-row">
            <span>Total</span>
            <span>
              {formatTokens(count(h.totals))} · {formatMoney(h.totals.costUsd)}
            </span>
          </div>
          {models
            .filter((m) => {
              const t = h.byModel?.[m];
              return t !== undefined && count(t) > 0;
            })
            .map((m) => (
              <div key={m} className="usage-tip-row">
                <span>
                  <i className="dot" style={{ background: modelColor(models.indexOf(m)) }} /> {modelLabel(m)}
                </span>
                <span>{formatTokens(count(h.byModel![m]!))}</span>
              </div>
            ))}
        </div>
      ) : null}
      <div className="usage-legend">
        {models.map((m, i) => (
          <span key={m}>
            <i className="dot" style={{ background: modelColor(i) }} /> {modelLabel(m)}
          </span>
        ))}
      </div>
    </div>
  );
}

/** The element's width in CSS pixels, so the SVG draws 1:1 and its text never scales. */
function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [w, setW] = useState(DEFAULT_W);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => {
      const next = Math.round(e?.contentRect.width ?? 0);
      if (next > 100) setW(next);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}
