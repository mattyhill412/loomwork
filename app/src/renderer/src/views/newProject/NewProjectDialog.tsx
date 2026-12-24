// new-project (Wave 12): the "New project" dialog. A short form (name, location, engine, Unity version, template,
// optional design doc), then a step list while main creates the project, with Retry / Delete folder on failure.
import { useEffect, useRef, useState, type ReactElement } from "react";
import "../projectSetup/projectSetup.css";
import "./newProject.css";
import type { Project } from "@shared/ipc";
import {
  validateNewProject,
  type NewProjectOptions,
  type NewProjectPathCheck,
  type NewProjectRun,
  type NewProjectStep,
  type NewProjectTemplate,
} from "@shared/wave12";
import { plainError } from "../../lib/format";
import { useIsMac } from "../../lib/platform";
import { UnityOnMacNote } from "../../shell/UnityOnMacNote";
import { Modal } from "../../shell/Modal";

export interface NewProjectDialogProps {
  onClose(): void;
  /** The project is created and in Greenlight: switch to it (project setup opens for it). */
  onOpenProject(project: Project): void;
}

/** "3 s", "2 min 05 s". */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
}

function StepIcon({ step }: { step: NewProjectStep }): ReactElement {
  if (step.state === "running") return <span className="code-spinner" role="img" aria-label="Working" />;
  if (step.state === "done") return <span className="np-icon ok" role="img" aria-label="Done">✓</span>;
  if (step.state === "failed") return <span className="np-icon bad" role="img" aria-label="Failed">✕</span>;
  return <span className="np-icon idle" role="img" aria-label="Waiting">•</span>;
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

export function StepList({ run }: { run: NewProjectRun }): ReactElement {
  const now = useNow(run.status === "running");
  return (
    <ol className="np-steps" aria-label="Steps">
      {run.steps.map((s) => {
        const start = s.startedAt ? Date.parse(s.startedAt) : NaN;
        const end = s.finishedAt ? Date.parse(s.finishedAt) : now;
        const showTime = s.id === "unity" && Number.isFinite(start) && s.state !== "pending";
        return (
          <li key={s.id} className={`np-step ${s.state}`}>
            <StepIcon step={s} />
            <span className="np-step-label">{s.label}</span>
            {showTime ? <span className="muted np-time">{formatElapsed(end - start)}</span> : <span />}
            {s.state === "running" && s.id === "unity" ? <small className="muted np-note">This takes a few minutes.</small> : null}
            {s.error ? (
              <p className="error np-note" role="alert">
                {s.error}
              </p>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

export function NewProjectDialog({ onClose, onOpenProject }: NewProjectDialogProps): ReactElement {
  const [options, setOptions] = useState<NewProjectOptions | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const [engine, setEngine] = useState("");
  const [editor, setEditor] = useState<string | null>(null);
  const [templates, setTemplates] = useState<NewProjectTemplate[]>([]);
  const [template, setTemplate] = useState<string | null>(null);
  const [withDoc, setWithDoc] = useState(false);
  const [doc, setDoc] = useState("");
  const [check, setCheck] = useState<NewProjectPathCheck | null>(null);
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState<NewProjectRun | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const runId = useRef<string | null>(null);

  useEffect(() => {
    let live = true;
    window.greenlight.newProjectOptions().then(
      (o) => {
        if (!live) return;
        setOptions(o);
        setLocation(o.defaultLocation);
        setEngine(o.engines[0]?.id ?? "");
        setEditor(o.defaultEditor);
      },
      (e) => live && setLoadError(plainError(e)),
    );
    const off = window.greenlight.onNewProjectUpdate((r) => {
      if (r.id === runId.current) setRun(r);
    });
    return () => {
      live = false;
      off();
    };
  }, []);

  useEffect(() => {
    if (!editor) {
      setTemplates([]);
      setTemplate(null);
      return;
    }
    let live = true;
    window.greenlight.newProjectTemplates(editor).then(
      (list) => {
        if (!live) return;
        setTemplates(list);
        setTemplate(list[0]?.id ?? null);
      },
      () => live && setTemplates([]),
    );
    return () => {
      live = false;
    };
  }, [editor]);

  useEffect(() => {
    if (!name.trim() || !location.trim()) {
      setCheck(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      window.greenlight.newProjectCheckPath(location, name).then(
        (c) => live && setCheck(c),
        () => live && setCheck(null),
      );
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [name, location]);

  const problems = validateNewProject({ name, location, editorVersion: editor });
  const unityOnMac = useIsMac() && engine === "unity";
  const noEditors = options !== null && options.editors.length === 0;
  const canSubmit = options !== null && !unityOnMac && !noEditors && !submitting && check?.ok !== false;

  const pick = async (): Promise<void> => {
    try {
      const p = await window.greenlight.newProjectPickLocation();
      if (p) setLocation(p);
    } catch (e) {
      setError(plainError(e));
    }
  };

  const create = async (): Promise<void> => {
    setTouched(true);
    if (!canSubmit || !editor || Object.keys(problems).length > 0) return;
    setSubmitting(true);
    setError(null);
    try {
      const c = await window.greenlight.newProjectCheckPath(location, name);
      setCheck(c);
      if (!c.ok) return;
      const r = await window.greenlight.newProjectCreate({
        name: name.trim(),
        location,
        engine,
        editorVersion: editor,
        template,
        ...(withDoc && doc.trim() ? { designDoc: doc } : {}),
      });
      runId.current = r.id;
      setRun((cur) => (cur && cur.id === r.id ? cur : r));
    } catch (e) {
      setError(plainError(e));
    } finally {
      setSubmitting(false);
    }
  };

  const retry = async (): Promise<void> => {
    if (!run) return;
    setError(null);
    try {
      setRun(await window.greenlight.newProjectRetry(run.id));
    } catch (e) {
      setError(plainError(e));
    }
  };

  const deleteFolder = async (): Promise<void> => {
    if (!run) return;
    setError(null);
    try {
      setRun(await window.greenlight.newProjectDeleteFolder(run.id));
    } catch (e) {
      setError(plainError(e));
    } finally {
      setConfirmDelete(false);
    }
  };

  const running = run?.status === "running";
  const close = (): void => {
    if (!running) onClose();
  };

  return (
    <Modal labelledBy="np-title" onClose={close}>
      <div className="modal-head np-head">
        <span className="eyebrow">Start a game</span>
        <h2 id="np-title">New project</h2>
        <p className="muted">{run ? run.path : "Start a new game from scratch."}</p>
      </div>

      {run ? (
        <>
          <div className="modal-body">
            <StepList run={run} />
            {run.status === "failed" && run.logTail ? (
              <div className="np-log">
                <span className="label">End of Unity's log</span>
                <pre>{run.logTail}</pre>
              </div>
            ) : null}
            {run.status === "done" && run.project ? (
              <p className="setup-allgood">
                <b>{run.project.name}</b> is ready. Next: project setup (you can put it on GitHub there).
              </p>
            ) : null}
            {run.status === "deleted" ? <p className="muted">The folder was deleted.</p> : null}
            {confirmDelete ? (
              <div className="setup-confirm" role="alertdialog" aria-label="Delete folder">
                <p>
                  Delete <b>{run.path}</b> and everything in it? This can't be undone.
                </p>
                <div className="setup-actions">
                  <button type="button" className="btn small danger" onClick={() => void deleteFolder()}>
                    Yes, delete it
                  </button>
                  <button type="button" className="btn small" onClick={() => setConfirmDelete(false)}>
                    Keep it
                  </button>
                </div>
              </div>
            ) : null}
            {error ? (
              <p className="error" role="alert">
                {error}
              </p>
            ) : null}
          </div>
          <div className="modal-foot">
            {run.status === "failed" ? (
              <>
                <button type="button" className="btn danger" disabled={confirmDelete} onClick={() => setConfirmDelete(true)}>
                  Delete folder
                </button>
                <button type="button" className="btn" onClick={close}>
                  Close
                </button>
                <button type="button" className="btn primary" onClick={() => void retry()}>
                  Retry
                </button>
              </>
            ) : run.status === "done" && run.project ? (
              <button type="button" className="btn primary" onClick={() => onOpenProject(run.project!)}>
                Continue to project setup
              </button>
            ) : run.status === "deleted" ? (
              <button type="button" className="btn" onClick={close}>
                Close
              </button>
            ) : (
              <span className="muted">Creating your project…</span>
            )}
          </div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <div className="modal-body np-form">
            {loadError ? (
              <p className="error" role="alert">
                Couldn't load the options. {loadError}
              </p>
            ) : null}
            <label className="np-field">
              <span>Name</span>
              <input
                autoFocus
                aria-label="Name"
                value={name}
                maxLength={80}
                placeholder="My game"
                aria-invalid={touched && !!problems.name}
                onChange={(e) => setName(e.target.value)}
              />
              {touched && problems.name ? <small className="error">{problems.name}</small> : null}
            </label>

            <div className="np-field">
              <span id="np-loc-label">Location</span>
              <div className="np-row">
                <input aria-labelledby="np-loc-label" value={location} onChange={(e) => setLocation(e.target.value)} />
                <button type="button" className="btn" onClick={() => void pick()}>
                  Choose…
                </button>
              </div>
              {touched && problems.location ? <small className="error">{problems.location}</small> : null}
              {check?.path ? (
                <small className="muted np-path">
                  Creates <b>{check.path}</b>
                </small>
              ) : null}
              {check && !check.ok && check.problem ? (
                <small className="error" role="alert">
                  {check.problem}
                </small>
              ) : null}
            </div>

            <label className="np-field">
              <span>Engine</span>
              <select value={engine} onChange={(e) => setEngine(e.target.value)} disabled={!options}>
                {(options?.engines ?? []).map((en) => (
                  <option key={en.id} value={en.id}>
                    {en.label}
                  </option>
                ))}
              </select>
            </label>

            {unityOnMac ? (
              <UnityOnMacNote />
            ) : noEditors ? (
              <div className="np-field">
                <span>Unity version</span>
                <p className="error" role="alert">
                  Install Unity with Unity Hub first.{" "}
                  <a href={options!.hubUrl} target="_blank" rel="noreferrer">
                    Get Unity Hub
                  </a>
                </p>
              </div>
            ) : (
              <label className="np-field">
                <span>Unity version</span>
                <select value={editor ?? ""} onChange={(e) => setEditor(e.target.value || null)} disabled={!options}>
                  {(options?.editors ?? []).map((ed) => (
                    <option key={ed.version} value={ed.version}>
                      {ed.version}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {!noEditors && !unityOnMac ? (
              <label className="np-field">
                <span>Template</span>
                <select value={template ?? ""} onChange={(e) => setTemplate(e.target.value || null)} disabled={!templates.length}>
                  {templates.map((t) => (
                    <option key={t.id ?? ""} value={t.id ?? ""}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <label className="np-check">
              <input type="checkbox" checked={withDoc} onChange={(e) => setWithDoc(e.target.checked)} />
              <span>Start with a design doc</span>
            </label>
            {withDoc ? (
              <textarea
                className="np-doc"
                aria-label="Design doc"
                rows={4}
                placeholder="What's the game? A few lines is plenty; it becomes wave 1's design doc."
                value={doc}
                onChange={(e) => setDoc(e.target.value)}
              />
            ) : null}

            {error ? (
              <p className="error" role="alert">
                {error}
              </p>
            ) : null}
          </div>
          <div className="modal-foot">
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn primary" disabled={!canSubmit}>
              {submitting ? "Creating…" : "Create"}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
