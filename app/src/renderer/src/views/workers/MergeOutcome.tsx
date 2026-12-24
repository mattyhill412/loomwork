import { useState, type ReactElement } from "react";
import type { IntegrateOutcome, TestRunResult } from "@shared/wave";
import { TestingLine } from "../testing"; // test-speed

const MODE_LABEL: Record<TestRunResult["mode"], string> = { edit: "EditMode", play: "PlayMode" };
/** Name lists longer than this start collapsed. */
const OPEN_LIMIT = 5;

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** e.g. "EditMode 2095 passed" or "PlayMode 883 passed, 1 flaky, 2 failing". */
export function testRunLine(t: TestRunResult): string {
  const parts: string[] = [];
  if (t.summary.tests) parts.push(`${t.summary.tests.passed} passed`);
  else if (!t.failing.length && !t.flaky.length) parts.push(t.summary.headline);
  if (t.flaky.length) parts.push(`${t.flaky.length} flaky`);
  if (t.failing.length) parts.push(`${t.failing.length} failing`);
  return `${MODE_LABEL[t.mode]} ${parts.join(", ")}`;
}

/** What blocked the merge, in plain words: "1 test fails" / "the check fails and 2 tests fail". */
export function heldBackReason(o: IntegrateOutcome): string {
  const failing = (o.tests ?? []).reduce((n, t) => n + t.failing.length, 0);
  const parts: string[] = [];
  if (o.check && !o.check.ok) parts.push("the check fails");
  if (failing) parts.push(`${plural(failing, "test")} ${failing === 1 ? "fails" : "fail"}`);
  return parts.length ? parts.join(" and ") : "the check or tests fail";
}

const upperFirst = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

function NameList({ title, names }: { title: string; names: string[] }): ReactElement | null {
  if (!names.length) return null;
  return (
    <details open={names.length <= OPEN_LIMIT}>
      <summary className="small">
        {title} ({names.length})
      </summary>
      <ul className="mono small">
        {names.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
    </details>
  );
}

export interface MergeOutcomeProps {
  outcome: IntegrateOutcome;
  /** The worker can still be merged (it's done and nothing is running). */
  canForce: boolean;
  /** Set while another merge runs: Merge anyway is disabled with this as its tooltip. */
  forceBlocked?: string;
  onForce: () => Promise<void> | void;
  /** test-speed: retry a lighter-tested merge with every test. */
  onRetryFull?: () => Promise<void> | void;
}

export function MergeOutcome({ outcome: o, canForce, forceBlocked, onForce, onRetryFull }: MergeOutcomeProps): ReactElement {
  const [confirming, setConfirming] = useState(false);
  const failing = (o.tests ?? []).flatMap((t) => t.failing);
  const flaky = (o.tests ?? []).flatMap((t) => t.flaky);
  const reason = o.heldBack ? heldBackReason(o) : "";
  const chip = o.merged ? { tone: "ok", text: "Merged into dev" } : o.heldBack ? { tone: "warn", text: "Held back" } : { tone: "bad", text: "Not merged" };

  return (
    <section className="outcome" aria-label={`Merge result for ${o.slug}`}>
      <div className="worker-top">
        <h4>Commander's review</h4>
        <span className={`chip ${chip.tone}`}>{chip.text}</span>
      </div>

      {o.heldBack ? (
        <div className="blocked-box">
          <b>Not merged: {reason} after merging. dev is unchanged.</b>
          <p>The merge was tried in a separate copy first. Fix the worker's branch, or merge it anyway if you know why it fails.</p>
          {canForce && !confirming ? (
            <div className="worker-actions">
              <button
                type="button"
                className="btn small"
                onClick={() => setConfirming(true)}
                disabled={forceBlocked !== undefined}
                title={forceBlocked}
              >
                Merge anyway
              </button>
            </div>
          ) : null}
          {canForce && confirming ? (
            <div className="worker-actions" role="group" aria-label="Confirm merge anyway">
              <span className="small">{upperFirst(reason)}. Merge into dev anyway?</span>
              <button
                type="button"
                className="btn primary small"
                disabled={forceBlocked !== undefined}
                title={forceBlocked}
                onClick={() => {
                  setConfirming(false);
                  void onForce();
                }}
              >
                Yes, merge anyway
              </button>
              <button type="button" className="btn small" onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {o.testing ? <TestingLine testing={o.testing} /> : null}
      {o.testing && o.testing.level !== "full" && !o.merged && canForce && onRetryFull ? (
        <div className="worker-actions">
          <button type="button" className="btn small" disabled={forceBlocked !== undefined} title={forceBlocked} onClick={() => void onRetryFull()}>
            Merge again with full tests
          </button>
        </div>
      ) : null}
      <p className="review">{o.review}</p>
      {o.conflicts?.length ? (
        <div>
          <b className="small">Conflicts</b>
          <ul className="mono small">
            {o.conflicts.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {o.check ? (
        <div className="check">
          <div className="worker-top">
            <b className="small">Check</b>
            <span className={`chip ${o.check.ok ? "ok" : "bad"}`}>{o.check.headline}</span>
            {o.check.tests ? (
              <span className="muted small">
                Tests: {o.check.tests.passed} passed, {o.check.tests.failed} failed, {o.check.tests.skipped} skipped
              </span>
            ) : null}
          </div>
          {o.check.errors.length ? (
            <ul className="mono small">
              {o.check.errors.map((e, i) => (
                <li key={i}>
                  {e.file ? `${e.file}${e.line !== undefined ? `:${e.line}` : ""}: ` : ""}
                  {e.message}
                </li>
              ))}
            </ul>
          ) : null}
          {o.check.logPath ? <p className="muted small mono">Log: {o.check.logPath}</p> : null}
        </div>
      ) : null}
      {o.tests?.length ? (
        <div className="check" aria-label="Tests">
          <b className="small">Tests</b>
          {o.tests.map((t) => (
            <div className="worker-top" key={t.mode}>
              <span className={`chip ${t.failing.length ? "bad" : t.flaky.length ? "warn" : "ok"}`}>{testRunLine(t)}</span>
              {t.summary.logPath ? <span className="muted small mono">Log: {t.summary.logPath}</span> : null}
            </div>
          ))}
          <NameList title="Failing" names={failing} />
          <NameList title="Flaky (failed, then passed on a rerun)" names={flaky} />
        </div>
      ) : null}
    </section>
  );
}
