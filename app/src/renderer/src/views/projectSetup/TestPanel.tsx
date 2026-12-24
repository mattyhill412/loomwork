// "Test everything": live checks, fixes for failures, Try again, Ask Claude for help, and the optional compile check.
import { useCallback, useEffect, useState, type ReactElement } from "react";
import "./projectSetup.css";
import type { Project } from "@shared/ipc";
import { OPEN_CHAT_EVENT } from "@shared/chat";
import { helpContext } from "@shared/projectSetup";
import type { ProjectSetupAnswers, SetupCheck } from "@shared/setup";
import { plainError } from "../../lib/format";
import { useIsMac } from "../../lib/platform";
import { UnityOnMacNote } from "../../shell/UnityOnMacNote";
import { CheckList } from "./CheckList";

export interface TestPanelProps {
  project: Project;
  answers: ProjectSetupAnswers;
  /** Run the tests as soon as the panel mounts. */
  autoRun?: boolean;
  /** Called after "Ask Claude for help" opened a chat (e.g. to close a modal). */
  onAskedForHelp?: () => void;
  onResults?: (checks: SetupCheck[]) => void;
}

/** Opens a help chat with the failed checks as background, then asks the Shell to show it. */
export async function askClaudeForHelp(project: Project, answers: ProjectSetupAnswers, checks: SetupCheck[]): Promise<string> {
  const os = await window.greenlight
    .appInfo()
    .then((i) => i.platform)
    .catch(() => "unknown");
  const chat = await window.greenlight.chatCreate("Some of my project setup checks failed. Can you help me fix them, one step at a time?", {
    title: `Setup help: ${project.name}`,
    context: helpContext({ project: `${project.name} (${project.path})`, os, answers, checks }),
  });
  window.dispatchEvent(new CustomEvent(OPEN_CHAT_EVENT, { detail: { chatId: chat.id } }));
  return chat.id;
}

export function TestPanel({ project, answers, autoRun = true, onAskedForHelp, onResults }: TestPanelProps): ReactElement {
  const [checks, setChecks] = useState<SetupCheck[] | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [compile, setCompile] = useState<SetupCheck | null>(null);
  const [compiling, setCompiling] = useState(false);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);

  const run = useCallback(async () => {
    setRunning(true);
    setError(null);
    try {
      const r = await window.greenlight.projectTestAll(project.id);
      setChecks(r);
      onResults?.(r);
    } catch (e) {
      setError(plainError(e));
    } finally {
      setRunning(false);
    }
  }, [project.id, onResults]);

  useEffect(() => {
    if (autoRun) void run();
  }, []);

  const all = [...(checks ?? []), ...(compile ? [compile] : [])];
  const failed = all.filter((c) => c.status === "fail" || c.status === "warn");
  const mac = useIsMac();
  const canCompile = !mac && answers.engine === "unity" && typeof window.greenlight.projectCompileCheck === "function";

  const ask = async (): Promise<void> => {
    setAsking(true);
    setAskError(null);
    try {
      await askClaudeForHelp(project, answers, all);
      onAskedForHelp?.();
    } catch (e) {
      setAskError(plainError(e));
    } finally {
      setAsking(false);
    }
  };

  return (
    <div className="setup-test" data-testid="setup-test">
      {running && !checks && <p className="muted">Testing your setup. The Claude test takes a few seconds.</p>}
      {error && (
        <p className="error" role="alert">
          Couldn't run the tests. {error}
        </p>
      )}
      {checks && <CheckList checks={all} showFixes label="Test results" />}
      {checks && failed.length === 0 && !running && (
        <p className="setup-allgood" role="status">
          Everything's connected.
        </p>
      )}
      <div className="setup-actions">
        <button type="button" className="btn" onClick={() => void run()} disabled={running}>
          {running ? "Testing" : checks && failed.length ? "Try again" : checks ? "Test again" : "Test connections"}
        </button>
        {canCompile && (
          <button
            type="button"
            className="btn"
            disabled={compiling}
            title="Compiles the project in batch mode. Slow: a minute or more."
            onClick={() => {
              setCompiling(true);
              void window.greenlight.projectCompileCheck!(project.id)
                .then(setCompile, (e) => setCompile({ id: "engine.compile", label: "The project compiles", status: "fail", detail: plainError(e) }))
                .finally(() => setCompiling(false));
            }}
          >
            {compiling ? "Compiling" : "Run a compile check"}
          </button>
        )}
        {failed.length > 0 && (
          <button type="button" className="btn" onClick={() => void ask()} disabled={asking}>
            {asking ? "Opening Research" : "Ask Claude for help"}
          </button>
        )}
      </div>
      {mac && answers.engine === "unity" ? <UnityOnMacNote /> : null}
      {askError && (
        <p className="error" role="alert">
          Couldn't open Research. {askError}
        </p>
      )}
    </div>
  );
}
