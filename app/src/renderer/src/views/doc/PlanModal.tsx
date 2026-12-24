import type { ReactElement, RefObject } from "react";
import type { WavePlan } from "@shared/wave";
import { BUMP_LABEL } from "../../lib/format";
import { Modal } from "../../shell/Modal";
import { START_HINT } from "./flow";
import { TEST_LEVEL_HELP, TEST_LEVEL_LABEL, type TestLevel } from "@shared/wave9"; // test-speed

export interface PlanModalProps {
  plan: WavePlan;
  onPick: (questionId: number, label: string) => void;
  onClose: () => void;
  onLaunch: () => void;
  launching: boolean;
  error: string | null;
  /** A subtle line under the title, e.g. "Planned in 1:52 · $0.67 of your Claude usage". */
  note?: string | null;
  returnFocusTo?: RefObject<HTMLElement | null>;
  /** test-speed: sets a task's testing level (undefined = the project default). Without it, no control shows. */
  onTestLevel?: (slug: string, level: TestLevel | undefined) => void;
  /** test-speed: levels the project's engine supports. */
  testLevels?: TestLevel[];
}

/** Fills unanswered questions with the commander's recommended option (or the first one). */
export function withDefaultPicks(plan: WavePlan): WavePlan {
  return {
    ...plan,
    questions: plan.questions.map((q) =>
      q.pick !== null || !q.options.length ? q : { ...q, pick: (q.options.find((o) => o.recommended) ?? q.options[0]!).label },
    ),
  };
}

/** The wave plan, as in the prototype: tasks, checks, version impact and the commander's questions. */
export function PlanModal({ plan, onPick, onClose, onLaunch, launching, error, note, returnFocusTo, onTestLevel, testLevels = ["full", "quick", "minimal"] }: PlanModalProps): ReactElement {
  const n = plan.tasks.length;
  const startsNow = plan.tasks.filter((t) => !t.after).length;
  const unanswered = plan.questions.filter((q) => q.pick === null).length;
  const vi = plan.versionImpact;
  return (
    <Modal labelledBy="plan-title" onClose={onClose} returnFocusTo={returnFocusTo}>
      <div className="modal-head">
        <span className="label">Wave {plan.waveN} plan</span>
        <h2 id="plan-title">
          {n} {n === 1 ? "task" : "tasks"}, {startsNow} {startsNow === 1 ? "starts" : "start"} now
        </h2>
        <p className="muted small">{START_HINT}</p>
        {note ? (
          <p className="muted small" data-testid="plan-modal-note">
            {note}
          </p>
        ) : null}
      </div>
      <div className="modal-body">
        {plan.questions.length ? (
          <section className="plan-questions" aria-labelledby="plan-q-title">
            <h3 id="plan-q-title">The commander's questions</h3>
            {plan.questions.map((q) => (
              <div className="card" key={q.id} role="group" aria-label={q.text}>
                <p>{q.text}</p>
                <div className="q-options">
                  {q.options.map((o) => {
                    const chosen = q.pick === o.label;
                    return (
                      <button
                        key={o.label}
                        type="button"
                        className={chosen ? "opt chosen" : "opt"}
                        aria-pressed={chosen}
                        title={o.detail}
                        onClick={() => onPick(q.id, o.label)}
                      >
                        {o.label}
                        {o.recommended ? <span className="rec"> (Recommended)</span> : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </section>
        ) : null}

        {plan.tasks.map((t) => (
          <div className="plan-task" key={t.slug} data-testid={`plan-task-${t.slug}`}>
            <div>
              <b className="mono" style={{ fontSize: 14 }}>
                {t.slug}
              </b>
              <p className="small" style={{ marginTop: 2 }}>
                {t.goal}
              </p>
            </div>
            <div className="plan-chips">
              {t.after ? <span className="chip warn plain">After {t.after}</span> : <span className="chip info plain">Starts now</span>}
              {t.editorSteps ? <span className="chip idle plain">Needs editor steps</span> : null}
              <span className="chip plain bump" title={t.why}>
                {BUMP_LABEL[t.bump]}
              </span>
            </div>
            <p className="muted small why">{t.why}</p>
            <div className="owns">
              {t.owns.map((o) => (
                <span key={o}>{o}</span>
              ))}
              {t.uses.length ? <span className="uses">uses {t.uses.join(", ")}</span> : null}
            </div>
            {onTestLevel ? (
              <div className="test-level">
                <label className="small">
                  Testing:{" "}
                  <select
                    aria-label={`Testing for ${t.slug}`}
                    value={t.testLevel ?? ""}
                    onChange={(e) => onTestLevel(t.slug, e.target.value ? (e.target.value as TestLevel) : undefined)}
                  >
                    <option value="">Project default</option>
                    {testLevels.map((l) => (
                      <option key={l} value={l}>
                        {TEST_LEVEL_LABEL[l]}
                      </option>
                    ))}
                  </select>
                </label>
                {t.testLevel && t.testLevel !== "full" ? <span className="muted small test-level-help">{TEST_LEVEL_HELP[t.testLevel]}</span> : null}
              </div>
            ) : null}
          </div>
        ))}

        <div className="checks" aria-label="Checks">
          {plan.checks.map((c, i) => (
            <div key={i}>
              <span className="k ok-k" aria-hidden="true">
                ✓
              </span>
              {c}
            </div>
          ))}
          <div>
            <span className="k info-k" aria-hidden="true">
              v
            </span>
            <span>
              Version impact: <b>{BUMP_LABEL[vi.bump].toLowerCase()}</b> ({vi.why.replace(/\.$/, "")}). When you push, this becomes{" "}
              <span className="mono">{vi.next}</span>
              {vi.from ? (
                <>
                  {" "}
                  (now <span className="mono">{vi.from}</span>)
                </>
              ) : null}
              .
            </span>
          </div>
          {unanswered ? (
            <div>
              <span className="k warn-k" aria-hidden="true">
                !
              </span>
              {unanswered} {unanswered === 1 ? "question is" : "questions are"} unanswered. Starting the wave picks the recommended option.
            </div>
          ) : null}
        </div>
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>
          Back to notes
        </button>
        <button type="button" className="btn primary" onClick={onLaunch} disabled={launching || n === 0}>
          {launching ? "Starting" : "Start wave"}
        </button>
      </div>
    </Modal>
  );
}
