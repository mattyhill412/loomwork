// Edit mode's pieces: the bar at the top, the test stepper, and the small dialogs (start, discard, revert).
import { useRef, useState, type ReactElement, type ReactNode } from "react";
import type { ManualEdit, ManualEditError } from "@shared/wave7";
import { plainError } from "../../lib/format";
import { Modal } from "../../shell/Modal";
import { Markdown } from "../chat/Markdown";
import { BUSY_TIP, compileErrors, errorLabel, filesChanged, integrationProblem, isBusy, testCounts } from "./editSupport";
import { nameOf } from "./tree";
import { TestingLine, TestLevelPicker, type TestLevelPickerProps } from "../testing"; // test-speed

export const COPY_NOTE = "Your edit happens on its own copy of the game, so Unity and dev aren't touched until it passes its tests and merges.";

export function EditBar({
  edit,
  busy,
  mergeBlocked,
  tested,
  error,
  onOpen,
  onTest,
  onDiscard,
  testLevel,
}: {
  edit: ManualEdit;
  busy: boolean;
  /** merge-status: set while another merge runs in the project; disables "Test my changes" with this as its tooltip. */
  mergeBlocked?: string;
  /** A test has run in this edit, so the button reads "Test again". */
  tested: boolean;
  error: string | null;
  onOpen: (path: string) => void;
  onTest: () => void;
  onDiscard: () => void;
  /** test-speed: the testing level for "Test my changes". */
  testLevel?: Pick<TestLevelPickerProps, "value" | "levels" | "onChange">;
}): ReactElement {
  const [listOpen, setListOpen] = useState(false);
  const n = edit.changedFiles.length;
  const tip = busy ? BUSY_TIP : undefined;
  return (
    <div className="code-editbar" role="region" aria-label="Your edit">
      <div className="code-editbar-row">
        <span className="label">Editing</span>
        <b className="code-editbar-title" title={edit.title}>
          {edit.title}
        </b>
        <button type="button" className="btn small" aria-expanded={listOpen} disabled={n === 0} onClick={() => setListOpen((o) => !o)}>
          {filesChanged(n)}
        </button>
        <span className="spacer" />
        <button type="button" className="btn small danger" disabled={busy} title={tip} onClick={onDiscard}>
          Discard edit
        </button>
        <button
          type="button"
          className="btn small primary"
          disabled={busy || n === 0 || mergeBlocked !== undefined}
          title={tip ?? (n === 0 ? "Change a file first." : mergeBlocked)}
          onClick={onTest}
        >
          {busy ? "Testing…" : tested ? "Test again" : "Test my changes"}
        </button>
      </div>
      {testLevel ? (
        <div className="code-editbar-row">
          <TestLevelPicker {...testLevel} disabled={busy} />
        </div>
      ) : null}
      <p className="muted small code-editbar-note">{COPY_NOTE}</p>
      {listOpen && n > 0 && (
        <ul className="code-changed-list" aria-label="Files changed">
          {edit.changedFiles.map((p) => (
            <li key={p}>
              <button
                type="button"
                className="linkish mono"
                onClick={() => {
                  setListOpen(false);
                  onOpen(p);
                }}
              >
                {p}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

type StepStatus = "pending" | "running" | "failed" | "done";

const ICON: Record<StepStatus, string> = { pending: "○", running: "", failed: "✗", done: "✓" };
const STATUS_TEXT: Record<StepStatus, string> = { pending: "Waiting", running: "Running", failed: "Failed", done: "Passed" };

function Step({ n, title, status, children }: { n: number; title: string; status: StepStatus; children?: ReactNode }): ReactElement {
  return (
    <li className={`code-step ${status}`} data-testid={`code-step-${n}`} data-status={status}>
      <span className="code-step-icon" aria-hidden="true">
        {status === "running" ? <span className="code-spinner" /> : ICON[status]}
      </span>
      <div className="code-step-body">
        <b>
          {n}. {title}
        </b>
        <span className="code-sr-only"> ({STATUS_TEXT[status]})</span>
        {children}
      </div>
    </li>
  );
}

function compileStatus(run: ManualEdit): StepStatus {
  if (run.state === "compiling") return "running";
  if (run.state === "compile-failed") return "failed";
  if (run.state === "testing" || run.state === "test-failed" || run.state === "merged" || run.compile?.ok) return "done";
  return "pending";
}

function integrateStatus(run: ManualEdit): StepStatus {
  if (run.state === "testing") return "running";
  if (run.state === "test-failed") return "failed";
  if (run.state === "merged") return "done";
  return "pending";
}

/** The test's three steps, fed by onManualEditUpdate. */
export function TestStepper({ run, onOpenError }: { run: ManualEdit; onOpenError: (e: ManualEditError) => void }): ReactElement {
  const c = compileStatus(run);
  const i = integrateStatus(run);
  const errors = compileErrors(run);
  const counts = testCounts(run.integrate);
  return (
    <ol className="code-stepper" aria-label="Testing your change" aria-live="polite">
      <Step n={1} title="Compile your copy" status={c}>
        {c === "running" && <span className="muted small">{run.stage ?? "Compiling your copy…"}</span>}
        {c === "done" && <span className="muted small">{run.compile?.headline ?? "Compile OK"}</span>}
        {c === "failed" && (
          <div className="code-step-detail">
            <span className="code-explain-error">{run.compile?.headline ?? "Your copy didn't compile."} Fix the lines below, then test again.</span>
            {errors.length > 0 && (
              <ul className="code-errors" aria-label="Compile errors">
                {errors.map((e, k) => (
                  <li key={k}>
                    {e.file ? (
                      <button type="button" className="linkish mono" title={`Open ${nameOf(e.file)}${e.line ? ` at line ${e.line}` : ""}`} onClick={() => onOpenError(e)}>
                        {errorLabel(e)}
                      </button>
                    ) : (
                      <span className="mono">{errorLabel(e)}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Step>
      <Step n={2} title="Integration test" status={i}>
        {i === "running" && <span className="muted small">{run.stage ?? "Testing your change with dev…"}</span>}
        {(i === "failed" || i === "done") && (
          <div className="code-step-detail">
            {counts.length > 0 && (
              <ul className="code-test-counts">
                {counts.map((t) => (
                  <li key={t.label} data-testid={`code-tests-${t.label}`}>
                    <b>{t.label}:</b> {t.passed} passed, {t.failed} failed{t.skipped ? `, ${t.skipped} skipped` : ""}
                  </li>
                ))}
              </ul>
            )}
            {run.integrate?.testing ? <TestingLine testing={run.integrate.testing} /> : null}
            {i === "failed" && <span className="code-explain-error">{integrationProblem(run.integrate)}</span>}
            {run.integrate?.conflicts && run.integrate.conflicts.length > 0 && (
              <ul className="code-errors" aria-label="Files that clash">
                {run.integrate.conflicts.map((p) => (
                  <li key={p} className="mono">
                    {p}
                  </li>
                ))}
              </ul>
            )}
            {run.integrate?.review && (
              <details className="code-review">
                <summary>What your Claude thought of the change</summary>
                <Markdown text={run.integrate.review} />
              </details>
            )}
          </div>
        )}
      </Step>
      <Step n={3} title="Merged into dev" status={run.state === "merged" ? "done" : "pending"} />
    </ol>
  );
}

export function MergedCard({ edit, onClose }: { edit: ManualEdit; onClose: () => void }): ReactElement {
  return (
    <div className="card code-merged" role="status">
      <div className="card-head">
        <b>✓ {edit.title}</b>
        <button type="button" className="btn small" onClick={onClose}>
          OK
        </button>
      </div>
      <p>Your change is in dev. It will go out with the next release.</p>
    </div>
  );
}

export function StartEditModal({ placeholder, onStart, onClose }: { placeholder: string; onStart: (title: string) => Promise<void>; onClose: () => void }): ReactElement {
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await onStart(title.trim() || placeholder);
    } catch (e) {
      setError(plainError(e));
      setBusy(false);
    }
  };
  return (
    <Modal labelledBy="code-edit-start-title" onClose={() => !busy && onClose()}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="modal-head">
          <h2 id="code-edit-start-title">Edit the code</h2>
        </div>
        <div className="modal-body">
          <label className="code-field">
            <span>What are you changing?</span>
            <input type="text" value={title} placeholder={placeholder} maxLength={80} onChange={(e) => setTitle(e.target.value)} disabled={busy} />
          </label>
          <p className="muted small">{COPY_NOTE}</p>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? "Starting…" : "Start editing"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function ConfirmModal({
  title,
  body,
  confirm,
  onConfirm,
  onClose,
}: {
  title: string;
  body: string;
  confirm: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}): ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useRef(`code-confirm-${Math.random().toString(36).slice(2)}`).current;
  return (
    <Modal labelledBy={id} onClose={() => !busy && onClose()}>
      <div className="modal-head">
        <h2 id={id}>{title}</h2>
      </div>
      <div className="modal-body">
        <p>{body}</p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          className="btn danger"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            onConfirm().then(onClose, (e: unknown) => {
              setError(plainError(e));
              setBusy(false);
            });
          }}
        >
          {confirm}
        </button>
      </div>
    </Modal>
  );
}

export function ResumeOffer({ edits, onResume }: { edits: ManualEdit[]; onResume: (e: ManualEdit) => void }): ReactElement {
  return (
    <div className="code-resume" role="region" aria-label="Open edits">
      {edits.length === 1 ? (
        <>
          <span>You have an edit in progress.</span>
          <button type="button" className="btn small primary" onClick={() => onResume(edits[0]!)}>
            Continue your edit '{edits[0]!.title}'
          </button>
        </>
      ) : (
        <>
          <span>You have {edits.length} edits in progress. Pick one to continue:</span>
          {edits.map((e) => (
            <button key={e.workerId} type="button" className="btn small" onClick={() => onResume(e)}>
              Continue your edit '{e.title}'
            </button>
          ))}
        </>
      )}
      {edits.some((e) => isBusy(e.state)) && <span className="muted small">One is being tested right now.</span>}
    </div>
  );
}
