// test-speed: the testing level control, the safety-net warning and the Tests card. Shared by Workers, Code,
// Assets, Settings, Builds and Release.
import { useCallback, useEffect, useState, type ReactElement } from "react";
import "./testing.css";
import {
  safetyNetSentence,
  SLOW_TEST_HINT,
  TEST_LEVEL_HELP,
  TEST_LEVEL_LABEL,
  testingSentence,
  type TestCreep,
  type TestingSummary,
  type TestLevel,
  type TestRunRecord,
  type TestSafetyNet,
} from "@shared/wave9";
import { plainError } from "../../lib/format";
import { useIsMac } from "../../lib/platform";
import { UnityOnMacNote } from "../../shell/UnityOnMacNote";
import { isRunAllRunning, RunAllProgressView, useRunAllProgress } from "./RunAllProgress"; // run-all-progress

const api = () => (typeof window !== "undefined" ? window.greenlight : undefined);

/** The level a merge will use, its choices, and a setter. Starts at the worker's plan level or the project default. */
export function useTestLevel(projectId: string | null | undefined, workerId?: number): {
  level: TestLevel;
  levels: TestLevel[];
  setLevel: (l: TestLevel) => void;
  /** The level to send, only once the user changed it (otherwise main picks the same default itself). */
  picked: TestLevel | undefined;
} {
  const [level, setLevelState] = useState<TestLevel>("full");
  const [picked, setPicked] = useState<TestLevel | undefined>(undefined);
  const setLevel = useCallback((l: TestLevel) => {
    setLevelState(l);
    setPicked(l);
  }, []);
  const [levels, setLevels] = useState<TestLevel[]>(["full", "quick", "minimal"]);
  useEffect(() => {
    let live = true;
    const a = api();
    if (!projectId || !a?.testLevelChoice) return;
    a.testLevelChoice(projectId, workerId).then(
      (c) => {
        if (!live || !c) return;
        setLevelState(c.level);
        setLevels(c.levels);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [projectId, workerId]);
  return { level, levels, setLevel, picked };
}

export interface TestLevelPickerProps {
  value: TestLevel;
  levels: TestLevel[];
  onChange: (l: TestLevel) => void;
  disabled?: boolean;
  /** Accessible label, default "Testing". */
  label?: string;
}

/** "Testing: Full / Quick / Minimal", with the chosen level's trade-off in plain words. */
export function TestLevelPicker({ value, levels, onChange, disabled, label = "Testing" }: TestLevelPickerProps): ReactElement {
  return (
    <span className="test-level">
      <label className="small">
        {label}:{" "}
        <select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as TestLevel)}>
          {levels.map((l) => (
            <option key={l} value={l}>
              {TEST_LEVEL_LABEL[l]}
            </option>
          ))}
        </select>
      </label>
      {value !== "full" ? <span className="muted small test-level-help">{TEST_LEVEL_HELP[value]}</span> : null}
    </span>
  );
}

/** The outcome's "Quick test: 214 of 884 PlayMode tests ran…" line. */
export function TestingLine({ testing }: { testing: TestingSummary }): ReactElement {
  const tone = testing.reused ? "plain" : !testing.ok ? "bad" : testing.level === "full" ? "ok" : "warn";
  return (
    <p className="testing-line small" data-testid="testing-line">
      <span className={`chip ${tone}`}>{TEST_LEVEL_LABEL[testing.reused?.level ?? testing.level]}</span> {testingSentence(testing)}
    </p>
  );
}

/** A small level badge for History rows. */
export function LevelBadge({ run }: { run: Pick<TestRunRecord, "level" | "reused" | "ok"> }): ReactElement {
  const tone = !run.ok ? "bad" : run.level === "full" ? "ok" : "warn";
  return (
    <span className={`chip ${tone} level-badge`} title={run.reused ? "Tests skipped: the same code already passed" : `Tested at ${TEST_LEVEL_LABEL[run.level]}`}>
      {TEST_LEVEL_LABEL[run.level]} test{run.reused ? " (reused)" : ""}
    </span>
  );
}

/** "3 merges since dev last passed every test" with a Run all tests on dev button. Nothing when dev is covered. */
export function SafetyNet({ projectId }: { projectId: string | null | undefined }): ReactElement | null {
  const mac = useIsMac();
  const [net, setNet] = useState<TestSafetyNet | null>(null);
  const [starting, setRunning] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // run-all-progress: main's stage list for this project (kept after the run, and across leaving the view).
  const [progress, setProgress] = useRunAllProgress(projectId);
  const running = starting || isRunAllRunning(progress);
  const load = useCallback(() => {
    const a = api();
    if (!projectId || !a?.testSafetyNet) return;
    a.testSafetyNet(projectId).then((n) => setNet(n ?? null), () => setNet(null));
  }, [projectId]);
  useEffect(load, [load]);

  const runAll = async (): Promise<void> => {
    if (!projectId) return;
    setRunning(true);
    setError(null);
    setNote(null);
    setProgress(null); // the previous run's list goes once a new one starts
    try {
      const r = await window.greenlight.testRunAllOnDev(projectId);
      setNote(r.ok ? "dev passed every test." : "Some tests failed on dev. Check the Tests card for details.");
      load();
    } catch (e) {
      setError(plainError(e));
    } finally {
      setRunning(false);
    }
  };

  const sentence = net ? safetyNetSentence(net) : null;
  if (!sentence && !note && !error && !progress) return null;
  return (
    <div className="safety-net blocked-box" role="status" data-testid="safety-net">
      {sentence ? (
        <>
          <b>{sentence}</b>
          <p className="small">Some merges used lighter testing, so a bug could be hiding in dev. You can still release; this is only a warning.</p>
          {mac ? (
            <UnityOnMacNote />
          ) : (
            <div className="worker-actions">
              <button type="button" className="btn small" disabled={running} onClick={() => void runAll()}>
                {running ? "Running all tests…" : "Run all tests on dev"}
              </button>
            </div>
          )}
        </>
      ) : null}
      {progress ? <RunAllProgressView progress={progress} /> : null}
      {note ? <p className="small">{note}</p> : null}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

const mins = (ms: number | null): string => (ms === null ? "-" : ms >= 60_000 ? `${(ms / 60_000).toFixed(1)} min` : `${Math.round(ms / 1000)} s`);

/** Suite time per full run as a simple line, scaled to the slowest run. */
function DurationLine({ runs }: { runs: TestCreep["runs"] }): ReactElement {
  const w = 240;
  const h = 48;
  const max = Math.max(...runs.map((r) => r.durationMs), 1);
  const pts = runs.map((r, i) => `${runs.length === 1 ? w / 2 : (i / (runs.length - 1)) * w},${h - 4 - (r.durationMs / max) * (h - 8)}`);
  return (
    <svg className="tests-line" viewBox={`0 0 ${w} ${h}`} width={w} height={h} role="img" aria-label={`Suite time over the last ${runs.length} full runs`}>
      <polyline points={pts.join(" ")} fill="none" stroke="currentColor" strokeWidth="2" />
      {pts.map((p, i) => {
        const [x, y] = p.split(",");
        return <circle key={i} cx={x} cy={y} r="2.5" fill="currentColor" />;
      })}
    </svg>
  );
}

/** The Tests card: suite time creep, latest per-mode times, and the 10 slowest tests from the last full run. */
export function TestsCard({ projectId }: { projectId: string | null | undefined }): ReactElement | null {
  const mac = useIsMac();
  const [creep, setCreep] = useState<TestCreep | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    const a = api();
    if (!projectId || !a?.testCreep) return;
    a.testCreep(projectId).then((c) => live && setCreep(c ?? null), () => {});
    return () => {
      live = false;
    };
  }, [projectId]);
  if (!projectId) return null;
  const last = creep?.runs[creep.runs.length - 1];
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(SLOW_TEST_HINT);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <section className="card tests-card" aria-label="Tests">
      <div className="card-head">
        <h3>Tests</h3>
        {last ? <span className="muted small">Last full run: {mins(last.durationMs)}</span> : null}
      </div>
      {!creep || !creep.runs.length ? (
        <p className="muted">{mac ? "No full test runs yet." : "No full test runs yet. Merge with Full testing, or run all tests on dev, to see how long the suite takes."}</p>
      ) : (
        <>
          <DurationLine runs={creep.runs} />
          <p className="small" data-testid="tests-latest">
            EditMode {mins(last!.editMs)} · PlayMode {mins(last!.playMs)}
          </p>
        </>
      )}
      {creep?.slowest.length ? (
        <>
          <b className="small">Slowest tests in the last full run</b>
          <ol className="mono small slowest">
            {creep.slowest.map((t) => (
              <li key={`${t.mode}:${t.name}`}>
                <span className="muted">{t.seconds.toFixed(1)} s</span> {t.name}
              </li>
            ))}
          </ol>
        </>
      ) : null}
      <p className="small muted">
        <code>{SLOW_TEST_HINT}</code>{" "}
        <button type="button" className="btn small" onClick={() => void copy()}>
          {copied ? "Copied" : "Copy"}
        </button>
      </p>
    </section>
  );
}
