// Engine → Project setup: the saved answers, the last test results, Run setup again and Test connections.
import { useEffect, useState, type ReactElement } from "react";
import { ENGINE_LABEL, prefillAnswers, versionControlOf } from "@shared/projectSetup";
import type { ProjectSetupState } from "@shared/setup";
import { formatDate, plainError } from "../../lib/format";
import { useProjects } from "../../state/projects";
import { SetupFlow } from "../projectSetup/SetupFlow";
import { TestPanel } from "../projectSetup/TestPanel";
import { PageHeader } from "../../shell/PageHeader";
import "./engine.css";

const STATUS_TEXT: Record<ProjectSetupState["status"], { text: string; tone: string }> = {
  done: { text: "Set up", tone: "ok" },
  skipped: { text: "Skipped", tone: "idle" },
  "not-started": { text: "Not set up yet", tone: "warn" },
};

export default function EngineView(): ReactElement {
  const { current } = useProjects();
  const [state, setState] = useState<ProjectSetupState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rerun, setRerun] = useState(false);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    if (!current) return;
    let live = true;
    window.greenlight.projectSetupGet(current.id).then(
      (s) => live && setState(s),
      (e) => live && setError(plainError(e)),
    );
    return () => {
      live = false;
    };
  }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!current) return <section className="view pad" />;
  const answers = state?.answers ?? prefillAnswers([]);
  const status = state ? STATUS_TEXT[state.status] : null;

  return (
    <section className="view pad engine-view" aria-labelledby="view-title-engine">
      <PageHeader
        eyebrow={current.engine === "unity" ? "Engine · Unity" : "Engine"}
        title="Project setup"
        titleId="view-title-engine"
        actions={
          !rerun && (
            <>
              <button type="button" className="btn" onClick={() => setTesting(true)} disabled={testing}>
                Test connections
              </button>
              <button type="button" className="btn primary" onClick={() => setRerun(true)}>
                Run setup again
              </button>
            </>
          )
        }
      />
      {error && (
        <p className="error" role="alert">
          Couldn't load the setup. {error}
        </p>
      )}
      {rerun ? (
        <div className="card setup-inline">
          <SetupFlow
            project={current}
            initialAnswers={state?.answers}
            titleId="setup-title-engine"
            onDone={(s) => {
              setState(s);
              setRerun(false);
            }}
          />
        </div>
      ) : (
        <>
          <div className="card engine-summary" data-testid="setup-summary">
            <div className="card-head">
              <h3>{current.name}</h3>
              {status && <span className={`chip ${status.tone}`}>{status.text}</span>}
            </div>
            {state?.answers ? (
              <dl>
                <dt>Engine</dt>
                <dd>{ENGINE_LABEL[state.answers.engine]}</dd>
                <dt>Coding agent</dt>
                <dd>{state.answers.agent === "claude-code" ? "Claude Code" : "Something else"}</dd>
                <dt>Editor bridge</dt>
                <dd>{state.answers.editorBridge ? "On (Unity MCP)" : "Off"}</dd>
                <dt>Version control</dt>
                <dd>{versionControlOf(state.answers) === "github" ? "GitHub" : "Just this computer"}</dd>
                {state.finishedAt && (
                  <>
                    <dt>Last setup</dt>
                    <dd>{formatDate(state.finishedAt)}</dd>
                  </>
                )}
              </dl>
            ) : (
              <p className="muted">{state ? "No setup answers saved yet. Run setup to check what this project needs." : "Loading"}</p>
            )}
          </div>
          {testing && (
            <div className="card">
              <h3>Connections</h3>
              <TestPanel project={current} answers={answers} />
            </div>
          )}
        </>
      )}
    </section>
  );
}
