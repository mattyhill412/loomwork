// test-timings: the Test times section. Suite time per run, the slowest tests, tests getting slower, and time by area.
// test-fixtures: the slowest test classes, and Copy list (the top tests and classes as plain text).
import { useEffect, useState, type ReactElement } from "react";
import "./testing.css";
import { splitTestName, type TestTimes as TestTimesData, type TestTimesRun, type TestTrend } from "@shared/wave11";
import type { TestFixtureSort, TestFixtureTime } from "@shared/wave12";

const api = () => (typeof window !== "undefined" ? window.greenlight : undefined);

/** "0.42 s", "12.3 s", "2.1 min". */
export function secs(s: number): string {
  if (s >= 60) return `${(s / 60).toFixed(1)} min`;
  if (s >= 10) return `${s.toFixed(1)} s`;
  return `${s.toFixed(2)} s`;
}

const TREND: Record<TestTrend, { mark: string; label: string; tone: string }> = {
  up: { mark: "▲", label: "Slower than before", tone: "bad" },
  down: { mark: "▼", label: "Faster than before", tone: "ok" },
  flat: { mark: "▬", label: "About the same as before", tone: "plain" },
};

function Trend({ trend }: { trend: TestTrend | null }): ReactElement {
  if (!trend) return <span className="test-trend muted" title="No earlier runs to compare" aria-label="New" />;
  const t = TREND[trend];
  return (
    <span className={`test-trend ${t.tone}`} title={t.label} aria-label={t.label}>
      {t.mark}
    </span>
  );
}

/** Summed test time per run, one bar each, scaled to the slowest run. */
function RunBars({ runs }: { runs: TestTimesRun[] }): ReactElement {
  const w = 240;
  const h = 48;
  const max = Math.max(...runs.map((r) => r.seconds), 0.001);
  const gap = 2;
  const bw = Math.max(2, (w - gap * (runs.length - 1)) / runs.length);
  return (
    <svg className="test-times-bars" viewBox={`0 0 ${w} ${h}`} width={w} height={h} role="img" aria-label={`Total test time over the last ${runs.length} runs`}>
      {runs.map((r, i) => {
        const bh = Math.max(1, (r.seconds / max) * (h - 2));
        return (
          <rect key={r.runId} x={i * (bw + gap)} y={h - bh} width={bw} height={bh} rx="1.5" fill="currentColor">
            <title>{`${new Date(r.finishedAt).toLocaleDateString()}: ${secs(r.seconds)} across ${r.tests} tests`}</title>
          </rect>
        );
      })}
    </svg>
  );
}

/** "DashTests" from "PocketOrchard.Tests.Player.DashTests". */
export function shortName(fixture: string): string {
  return splitTestName(fixture).pop() || fixture;
}

const avgOf = (f: TestFixtureTime): number => f.avgSec ?? (f.tests ? f.seconds / f.tests : 0);

/** Classes sorted by total or average time, slowest first (ties by name). */
export function sortFixtures(fixtures: TestFixtureTime[], by: TestFixtureSort): TestFixtureTime[] {
  const key = by === "average" ? avgOf : (f: TestFixtureTime) => f.seconds;
  return [...fixtures].sort((a, b) => key(b) - key(a) || a.name.localeCompare(b.name));
}

const oneDp = (s: number): string => `${s.toFixed(1)} s`;
const platformTag = (p: string | undefined): string => (p ? ` (${p})` : "");

/**
 * The top 20 slowest tests and classes as plain text, for a design doc or a test-speed wave plan:
 * "1. PocketOrchard.Tests.Player.DashTests (PlayMode) - 42 tests, 61.2 s".
 */
export function copyListText(data: TestTimesData, top = 20): string {
  const tests = data.slowest.slice(0, top).map((t, i) => `${i + 1}. ${t.name}${platformTag(t.platform)} - ${oneDp(t.seconds)}`);
  const classes = sortFixtures(data.fixtures as TestFixtureTime[], "total")
    .slice(0, top)
    .map((f, i) => `${i + 1}. ${f.name}${platformTag(f.platform)} - ${f.tests} test${f.tests === 1 ? "" : "s"}, ${oneDp(f.seconds)}`);
  return ["Slowest tests", ...tests, "", "Slowest test classes", ...classes].join("\n");
}

/** The slowest test classes: short name (full name on hover), platform, test count, total and average, and a bar. */
function FixtureList({ fixtures }: { fixtures: TestFixtureTime[] }): ReactElement {
  const [by, setBy] = useState<TestFixtureSort>("total");
  const sorted = sortFixtures(fixtures, by);
  const value = by === "average" ? avgOf : (f: TestFixtureTime) => f.seconds;
  const max = Math.max(...sorted.map(value), 0.001);
  return (
    <div>
      <div className="test-fixtures-head">
        <b className="small">Slowest test classes</b>
        <span className="kind-chips" role="group" aria-label="Sort classes by">
          {(["total", "average"] as const).map((k) => (
            <button key={k} type="button" className={`kind-chip${by === k ? " active" : ""}`} aria-pressed={by === k} onClick={() => setBy(k)}>
              {k === "total" ? "Total" : "Average"}
            </button>
          ))}
        </span>
      </div>
      {sorted.length ? (
        <ol className="test-fixtures small" data-testid="test-times-fixtures">
          {sorted.map((f) => (
            <li key={f.name}>
              <span className="test-fixtures-name">
                <span className="mono" title={f.name}>
                  {shortName(f.name)}
                </span>
                {f.platform ? <span className="chip plain bump test-fixtures-platform">{f.platform}</span> : null}
              </span>
              <span className="test-fixtures-facts muted">
                {f.tests} test{f.tests === 1 ? "" : "s"} · <span className="mono">{secs(f.seconds)}</span> total · <span className="mono">{secs(avgOf(f))}</span> each
              </span>
              <span className="test-times-area-bar" aria-hidden="true" data-testid="test-fixtures-bar">
                <span style={{ width: `${Math.max(2, (value(f) / max) * 100)}%` }} />
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="small muted">No test classes in the latest run.</p>
      )}
    </div>
  );
}

/** The Test times section of the Testing view. */
export function TestTimes({ projectId }: { projectId: string | null | undefined }): ReactElement | null {
  const [data, setData] = useState<TestTimesData | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    const a = api();
    if (!projectId || !a?.testTimes) return;
    a.testTimes(projectId).then((d) => live && setData(d ?? null), () => {});
    return () => {
      live = false;
    };
  }, [projectId]);
  if (!projectId) return null;
  const last = data?.runs[data.runs.length - 1];
  const maxArea = Math.max(...(data?.areas ?? []).map((a) => a.seconds), 0.001);
  const copy = async (): Promise<void> => {
    if (!data) return;
    try {
      await navigator.clipboard.writeText(copyListText(data));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <section className="card test-times" aria-label="Test times" data-testid="test-times">
      <div className="card-head">
        <h3>Test times</h3>
        {last ? <span className="muted small">Latest run: {secs(last.seconds)} across {last.tests} tests</span> : null}
        {last ? (
          <button type="button" className="btn small" onClick={() => void copy()} title="Copy the slowest tests and classes as plain text">
            {copied ? "Copied" : "Copy list"}
          </button>
        ) : null}
      </div>
      <p className="small muted">Use this to find tests worth speeding up.</p>
      {!data || !data.runs.length ? (
        <p className="muted" data-testid="test-times-empty">
          Run all tests on dev once to see test times.
        </p>
      ) : (
        <>
          <RunBars runs={data.runs} />
          <div className="test-times-grid">
            <div>
              <b className="small">Slowest tests</b>
              <ol className="test-times-list small" data-testid="test-times-slowest">
                {data.slowest.map((t) => (
                  <li key={`${t.platform}:${t.name}`}>
                    <span className="test-times-sec mono">{secs(t.seconds)}</span>
                    <Trend trend={t.trend} />
                    <span className="test-times-name">
                      <span className="mono">{t.name.slice(t.fixture.length + 1) || t.name}</span>
                      <span className="muted"> in {t.fixture}</span>
                    </span>
                  </li>
                ))}
              </ol>
            </div>
            <FixtureList fixtures={data.fixtures as TestFixtureTime[]} />
            <div>
              <b className="small">Getting slower</b>
              {data.slower.length ? (
                <ul className="test-times-list small" data-testid="test-times-slower">
                  {data.slower.map((t) => (
                    <li key={`${t.platform}:${t.name}`}>
                      <span className="test-times-sec mono">
                        {secs(t.beforeSec)} → {secs(t.afterSec)}
                      </span>
                      <span className="test-times-name mono">{t.name}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="small muted">No tests are getting slower. This needs at least 4 runs.</p>
              )}
              <b className="small">Time by area</b>
              <ul className="test-times-areas small" data-testid="test-times-areas">
                {data.areas.map((a) => (
                  <li key={a.name}>
                    <span className="test-times-area-name">{a.name}</span>
                    <span className="test-times-area-bar" aria-hidden="true">
                      <span style={{ width: `${Math.max(2, (a.seconds / maxArea) * 100)}%` }} />
                    </span>
                    <span className="test-times-sec mono">{secs(a.seconds)}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
