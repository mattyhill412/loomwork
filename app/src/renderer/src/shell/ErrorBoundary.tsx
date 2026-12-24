// Keeps an error while drawing one part of the window inside that part. React removes everything up to the nearest
// boundary when a component throws, so without these any error blanks the whole window.
import { Component, useEffect, useId, useRef, useState, type ErrorInfo, type ReactElement, type ReactNode } from "react";
import { PRODUCT_NAME } from "@shared/wave14";
import { errorDetails, type Problem } from "./errorDetails";
import { Modal } from "./Modal";

interface BoundaryProps {
  children: ReactNode;
  /** Drawn instead of the children after an error. `retry` mounts them again from scratch. */
  fallback: (failed: Failed) => ReactNode;
}

interface Failed {
  /** What to copy. A function, because React reports the component stack just after the fallback is drawn. */
  problem: () => Problem;
  retry: () => void;
  /** Goes up with every retry. Used as a key, so a second failure is announced and focused like the first. */
  attempt: number;
}

interface BoundaryState {
  failed: boolean;
  error: unknown;
  attempt: number;
}

/** Give it a `key` that changes when its contents do (view, project), so an old error never outlives them. */
export class ErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { failed: false, error: null, attempt: 0 };
  private componentStack = "";

  static getDerivedStateFromError(error: unknown): Partial<BoundaryState> {
    return { failed: true, error };
  }

  override componentDidCatch(_error: unknown, info: ErrorInfo): void {
    this.componentStack = info.componentStack ?? "";
  }

  private problem = (): Problem => ({ error: this.state.error, componentStack: this.componentStack });
  private retry = (): void => this.setState((s) => ({ failed: false, error: null, attempt: s.attempt + 1 }));

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return this.props.fallback({ problem: this.problem, retry: this.retry, attempt: this.state.attempt });
  }
}

/** "Copy details". If the clipboard refuses, the text is shown so it can be copied by hand. */
function CopyDetails({ where, problem, small }: { where: string; problem: () => Problem; small?: boolean }): ReactElement {
  const [copied, setCopied] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const copy = async (): Promise<void> => {
    const details = await errorDetails(where, problem());
    try {
      await navigator.clipboard.writeText(details);
      setText(null);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setText(details);
    }
  };
  return (
    <>
      <button type="button" className={small ? "btn small" : "btn"} onClick={() => void copy()}>
        {copied ? "Copied" : "Copy details"}
      </button>
      {text !== null ? (
        <pre className="error-details" tabIndex={0} aria-label="Error details">
          {text}
        </pre>
      ) : null}
    </>
  );
}

/** The current view. The message takes the view's place, and focus moves to it. */
export function ViewBoundary({ name, children }: { name: string; children: ReactNode }): ReactElement {
  return <ErrorBoundary fallback={(f) => <ViewProblem key={f.attempt} name={name} {...f} />}>{children}</ErrorBoundary>;
}

function ViewProblem({ name, problem, retry }: Failed & { name: string }): ReactElement {
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    // Never out of an open dialog: that's where the user is, and it keeps Tab inside itself.
    if (!document.activeElement?.closest('[aria-modal="true"]')) box.current?.focus();
  }, []);
  return (
    <section className="view pad">
      <div className="card view-problem" role="alert" aria-labelledby={titleId} tabIndex={-1} ref={box}>
        <h2 id={titleId}>This view hit a problem</h2>
        <p>
          {name} couldn't be shown. Nothing that was running has been stopped, and the rest of {PRODUCT_NAME} still works.
        </p>
        <div className="view-problem-actions">
          <button type="button" className="btn primary" onClick={retry}>
            Try again
          </button>
          <CopyDetails where={name} problem={problem} />
        </div>
      </div>
    </section>
  );
}

export interface PartBoundaryProps {
  /** Names the part in the message, e.g. "Project setup". */
  name: string;
  /** "banner": a strip above the view. "chip": a few words in the title or status bar. */
  as: "banner" | "chip";
  children: ReactNode;
}

/** The small parts around the view. A short line takes the part's place; focus stays where it is. */
export function PartBoundary({ name, as, children }: PartBoundaryProps): ReactElement {
  return (
    <ErrorBoundary
      fallback={({ problem, retry, attempt }) =>
        as === "banner" ? (
          <div key={attempt} className="ctx-banner warn" role="alert">
            <div className="ctx-text">
              <b>{name} hit a problem.</b>
              <span className="muted">Nothing that was running has been stopped.</span>
            </div>
            <button type="button" className="btn small" onClick={retry}>
              Try again
            </button>
            <CopyDetails where={name} problem={problem} small />
          </div>
        ) : (
          <span key={attempt} className="part-problem" role="alert">
            {name} hit a problem.
            <button type="button" onClick={retry}>
              Try again
            </button>
          </span>
        )
      }
    >
      {children}
    </ErrorBoundary>
  );
}

/** A dialog opened from the frame. The message is a dialog too, so it can be closed like the one that failed. */
export function DialogBoundary({ name, onClose, children }: { name: string; onClose: () => void; children: ReactNode }): ReactElement {
  const titleId = useId();
  return (
    <ErrorBoundary
      fallback={({ problem, retry, attempt }) => (
        <Modal key={attempt} labelledBy={titleId} onClose={onClose}>
          <div className="modal-head" role="alert">
            <h2 id={titleId}>{name} hit a problem</h2>
            <p className="muted">Nothing that was running has been stopped.</p>
          </div>
          <div className="modal-foot">
            <CopyDetails where={name} problem={problem} />
            <button type="button" className="btn" onClick={onClose}>
              Close
            </button>
            <button type="button" className="btn primary" onClick={retry}>
              Try again
            </button>
          </div>
        </Modal>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}

/** The last resort, around everything. It uses no app state, context or bridge: any of those may be what failed. */
export function WindowBoundary({ children, reload = () => window.location.reload() }: { children: ReactNode; reload?: () => void }): ReactElement {
  return <ErrorBoundary fallback={() => <WindowProblem reload={reload} />}>{children}</ErrorBoundary>;
}

function WindowProblem({ reload }: { reload: () => void }): ReactElement {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  return (
    <main className="window-problem">
      <div className="view-problem" role="alert" tabIndex={-1} ref={box}>
        <h1>{PRODUCT_NAME} hit a problem</h1>
        <p>The window couldn't be shown. Nothing that was running has been stopped. Reload the window to carry on.</p>
        <div className="view-problem-actions">
          <button type="button" className="btn primary large" onClick={reload}>
            Reload window
          </button>
        </div>
      </div>
    </main>
  );
}
