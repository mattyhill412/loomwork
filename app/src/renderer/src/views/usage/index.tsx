import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { PageHeader } from "../../shell/PageHeader";
import "./usage.css";
import type { UsageRange, UsageSettings, UsageSummary, UsageTotals, UsageWarningState } from "@shared/wave8";
import { CACHE_READS_TIP, counted, useCountCacheReads } from "./basis";
import { BreakdownList, ProjectTree, type CountFn } from "./Breakdowns";
import { DailyChart } from "./DailyChart";
import { dayTime, formatDuration, formatMoney, formatTokens, kindLabel, modelLabel, PLAN_LABEL, timeAgo } from "./format";
import { PlanSettingsModal } from "./PlanSettings";
import { useNow, useUsage } from "./useUsage";
import { PRODUCT_NAME } from "@shared/wave14";

const RANGES: { id: UsageRange; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "all", label: "All" },
];

export const USAGE_NOTE =
  "Estimates from Claude Code's logs on this computer. Your plan's exact limits aren't published, so warning lines are yours to set. Check /usage in Claude Code for the official numbers.";

const pct = (n: number, of: number): number => (of > 0 ? Math.round((n / of) * 100) : 0);

function WarnBar({ w, what }: { w: UsageWarningState | undefined; what: string }): ReactElement | null {
  if (!w) return null;
  const tone = w.level === "over" ? "bad" : w.level === "near" ? "warn" : "ok";
  return (
    <div className="usage-warn" data-testid={`usage-warn-${w.id}`}>
      <div className={`bar usage-bar ${tone}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(w.ratio * 100)} aria-label={`${what} warning line`}>
        <i style={{ width: `${Math.min(100, w.ratio * 100)}%` }} />
      </div>
      <span className="muted small">
        {Math.round(w.ratio * 100)} % of your {formatTokens(w.limitTokens)} line
      </span>
    </div>
  );
}

function WindowCard({ summary, now, count }: { summary: UsageSummary; now: number; count: CountFn }): ReactElement {
  const win = summary.window?.active ? summary.window : undefined;
  const warn = summary.warnings.find((w) => w.id === "window");
  return (
    <div className="meter usage-card" data-testid="usage-window">
      <span className="label">This 5-hour window</span>
      {win ? (
        <>
          <span className="val">{formatTokens(count(win.totals))}</span>
          <span className="small">Resets in {formatDuration(new Date(win.end).getTime() - now)}</span>
          <span className="muted small">
            {formatTokens(summary.burnPerHour)}/h · {PRODUCT_NAME} {formatTokens(count(win.greenlight))}
          </span>
          <WarnBar w={warn} what="Window" />
        </>
      ) : (
        <p className="muted small">No active window. One starts with your next message.</p>
      )}
    </div>
  );
}

function WeekCard({ summary, settings, count }: { summary: UsageSummary; settings: UsageSettings | null; count: CountFn }): ReactElement {
  const since = settings?.weeklyReset && summary.week.start ? `since ${dayTime(summary.week.start)}` : "last 7 days";
  return (
    <div className="meter usage-card" data-testid="usage-week">
      <span className="label">This week</span>
      <span className="val">{formatTokens(count(summary.week.totals))}</span>
      <span className="muted small">
        {since} · {PRODUCT_NAME} {formatTokens(count(summary.week.greenlight))}
      </span>
      <WarnBar w={summary.warnings.find((w) => w.id === "week")} what="Week" />
    </div>
  );
}

function TodayCard({ today, count }: { today: UsageTotals; count: CountFn }): ReactElement {
  return (
    <div className="meter usage-card" data-testid="usage-today">
      <span className="label">Today</span>
      <span className="val">{formatTokens(count(today))}</span>
      <span className="muted small">
        {today.messages} {today.messages === 1 ? "message" : "messages"}
      </span>
    </div>
  );
}

function CostCard({ summary }: { summary: UsageSummary }): ReactElement {
  const api = summary.plan === "api";
  const tip = "What these tokens would cost at API list prices. It's a way to compare, not a bill: your plan covers it.";
  return (
    <div className="meter usage-card" data-testid="usage-cost" title={api ? undefined : tip}>
      <span className="label">
        {api ? "Cost" : "API-equivalent value"}
        {api ? null : (
          <span className="usage-info" aria-label={tip} title={tip}>
            ?
          </span>
        )}
      </span>
      <span className="val">{formatMoney(summary.week.totals.costUsd)}</span>
      <span className="muted small">this week · today {formatMoney(summary.today.costUsd)}</span>
    </div>
  );
}

export default function UsageView(): ReactElement {
  const u = useUsage();
  const now = useNow();
  const [planOpen, setPlanOpen] = useState(false);
  const { summary, report, settings } = u;
  const plan = settings?.plan ?? summary?.plan ?? "unknown";
  const planText = plan === "unknown" ? "Set your plan" : PLAN_LABEL[plan];
  // usage-plus: count cache reads or not (this machine's choice), mirrored into the settings so warnings match.
  const [cacheReads, setCacheReads] = useCountCacheReads();
  const count = useCallback<CountFn>((t) => counted(t, cacheReads), [cacheReads]);
  const { settingsSaved } = u;
  const syncing = useRef(false);
  useEffect(() => {
    if (!settings || (settings.countCacheReads === true) === cacheReads || syncing.current) return;
    syncing.current = true;
    window.greenlight.usageSettingsSave({ ...settings, countCacheReads: cacheReads }).then(
      (out) => {
        syncing.current = false;
        settingsSaved(out);
      },
      () => {
        syncing.current = false;
      },
    );
  }, [settings, cacheReads, settingsSaved]);

  const head = (
    <PageHeader
      eyebrow="Claude Code on this computer"
      title="Usage"
      titleId="view-title-usage"
      subtitle={<span data-testid="usage-checked">Last checked {timeAgo(summary?.scannedAt, now)}</span>}
      actions={
        <>
          <label className="usage-check usage-cache-toggle" title={CACHE_READS_TIP}>
            <input type="checkbox" checked={cacheReads} onChange={(e) => setCacheReads(e.target.checked)} data-testid="usage-cache-reads" />
            Count cache reads
            <span className="usage-info" aria-label={CACHE_READS_TIP} title={CACHE_READS_TIP}>
              ?
            </span>
          </label>
          <button type="button" className={`chip ${plan === "unknown" ? "warn" : "accent"} plain usage-plan-chip`} onClick={() => setPlanOpen(true)} title="Your plan and warning lines">
            {planText}
          </button>
          <button type="button" className="btn" onClick={() => void u.refresh()} disabled={u.refreshing} aria-busy={u.refreshing}>
            {u.refreshing ? <span className="code-spinner usage-spinner" aria-hidden="true" /> : null}
            {u.refreshing ? "Refreshing" : "Refresh"}
          </button>
        </>
      }
    />
  );

  const missing = summary?.logsMissing ? (
    <div className="empty usage-missing" data-testid="usage-missing">
      <b>We couldn't find your Claude's logs on this computer.</b>
      <span>
        {PRODUCT_NAME} looks in <span className="mono">{summary.logsDir ?? "your Claude Code logs folder"}</span>. They appear once you've used Claude Code here.
        {report && report.greenlight.total > 0 ? ` ${PRODUCT_NAME}'s own counts still show below.` : ""}
      </span>
    </div>
  ) : null;

  const total = report ? count(report.totals) : 0;
  const glPct = pct(report ? count(report.greenlight) : 0, total);

  return (
    <section className="view pad usage" aria-labelledby="view-title-usage">
      {head}
      {u.refreshError ? (
        <p className="error" role="alert">
          {u.refreshError}
        </p>
      ) : null}
      {!summary ? (
        u.loadError ? (
          <p className="error" role="alert">
            Couldn't load your usage. {u.loadError}
          </p>
        ) : (
          <p className="muted">Loading your usage</p>
        )
      ) : (
        <>
          {missing}
          <div className="meters usage-meters">
            <WindowCard summary={summary} now={now} count={count} />
            <WeekCard summary={summary} settings={settings} count={count} />
            <TodayCard today={summary.today} count={count} />
            <CostCard summary={summary} />
          </div>
          <p className="muted small usage-note">{USAGE_NOTE}</p>

          <div className="card usage-section">
            <div className="card-head">
              <h3>Tokens per day</h3>
              <div className="q-options" role="group" aria-label="Range">
                {RANGES.map((r) => (
                  <button key={r.id} type="button" className={`opt${u.range === r.id ? " chosen" : ""}`} aria-pressed={u.range === r.id} onClick={() => u.setRange(r.id)}>
                    {r.label}
                  </button>
                ))}
              </div>
            </div>
            {report ? (
              <>
                <DailyChart days={report.days} count={count} />
                {total > 0 ? (
                  <div className="usage-split" data-testid="usage-split">
                    <div className="usage-split-bar" aria-hidden="true">
                      <i style={{ width: `${glPct}%` }} />
                    </div>
                    <span className="small">
                      {PRODUCT_NAME} {glPct} % · Claude Code outside {PRODUCT_NAME} {100 - glPct} %
                    </span>
                  </div>
                ) : null}
              </>
            ) : (
              <p className="muted small">Loading</p>
            )}
          </div>

          {report ? (
            <div className="usage-grid-2">
              <div className="card usage-section">
                <h3>By project</h3>
                <ProjectTree rows={report.byProject} count={count} />
              </div>
              <div className="usage-col">
                <div className="card usage-section">
                  <h3>By kind</h3>
                  <BreakdownList rows={report.byKind} label={(b) => kindLabel(b.key)} testId="usage-kinds" count={count} />
                </div>
                <div className="card usage-section">
                  <h3>By model</h3>
                  <BreakdownList rows={report.byModel} label={(b) => modelLabel(b.key)} testId="usage-models" count={count} />
                </div>
              </div>
            </div>
          ) : null}

          <div className="card usage-section">
            <h3>Recent 5-hour windows</h3>
            {summary.recentWindows.length ? (
              <ul className="usage-windows" data-testid="usage-windows">
                {summary.recentWindows.map((w) => (
                  <li key={w.start}>
                    <span>
                      {dayTime(w.start)}
                      {w.active ? <span className="chip ok usage-now">Now</span> : null}
                    </span>
                    <span className="num">{formatTokens(count(w.totals))}</span>
                    <span className="num muted">{PRODUCT_NAME} {formatTokens(count(w.greenlight))}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small">No windows yet.</p>
            )}
          </div>
        </>
      )}
      {planOpen ? <PlanSettingsModal onClose={() => setPlanOpen(false)} onSaved={u.settingsSaved} /> : null}
    </section>
  );
}
