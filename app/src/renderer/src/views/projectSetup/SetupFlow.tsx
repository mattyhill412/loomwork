// The project setup flow: detect → a few questions (pre-filled) → steps for what's missing → test everything → finish.
// Every step has "Skip, I'm already set up".
import { useCallback, useEffect, useState, type ReactElement } from "react";
import "./projectSetup.css";
import type { Project } from "@shared/ipc";
import { buildInstructions, CHECK, ENGINE_LABEL, missingChecks, prefillAnswers, SUPPORTED_ENGINES, versionControlOf } from "@shared/projectSetup";
import type { AgentChoice, EngineChoice, ProjectSetupAnswers, ProjectSetupState, SetupCheck } from "@shared/setup";
import { plainError } from "../../lib/format";
import { useContextStatus } from "../context/ContextBanner";
import { CheckList, FixSteps } from "./CheckList";
import { TestPanel } from "./TestPanel";
import { GithubRepoCard } from "./GithubRepo"; // github-repo-share
import { PRODUCT_NAME } from "@shared/wave14";
import { desktopOs, terminalName } from "@shared/wave16";
import { usePlatform } from "../../lib/platform";
import { UnityOnMacNote } from "../../shell/UnityOnMacNote";

type Step = "detect" | "engine" | "agent" | "bridge" | "vc" | "instructions" | "test";

export interface SetupFlowProps {
  project: Project;
  /** Pre-fill from earlier answers (Run setup again). */
  initialAnswers?: ProjectSetupAnswers;
  /** Called with the saved state after Finish or Skip. */
  onDone(state: ProjectSetupState): void;
  /** Called when "Ask Claude for help" opened a chat (the modal closes so the chat shows). */
  onAskedForHelp?(): void;
  /** id for the flow's heading (Modal labelledBy). */
  titleId?: string;
}

interface Option<T extends string> {
  value: T;
  label: string;
  note?: string;
}

const ENGINE_OPTIONS: Option<EngineChoice>[] = [
  { value: "unity", label: "Unity" },
  { value: "godot", label: "Godot", note: "Not supported yet" },
  { value: "unreal", label: "Unreal", note: "Not supported yet" },
  { value: "other", label: "Something else", note: "Not supported yet" },
];
const AGENT_OPTIONS: Option<AgentChoice>[] = [
  { value: "claude-code", label: "Claude Code" },
  { value: "other", label: "Something else", note: "Not supported yet" },
];

function Choice<T extends string>({ name, legend, options, value, onChange }: { name: string; legend: string; options: Option<T>[]; value: T; onChange(v: T): void }): ReactElement {
  return (
    <fieldset className="setup-choice">
      <legend>{legend}</legend>
      {options.map((o) => (
        <label key={o.value} className={value === o.value ? "on" : ""}>
          <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} />
          <span>{o.label}</span>
          {o.note && <span className="chip idle plain">{o.note}</span>}
        </label>
      ))}
    </fieldset>
  );
}

export function SetupFlow({ project, initialAnswers, onDone, onAskedForHelp, titleId = "setup-title" }: SetupFlowProps): ReactElement {
  const [step, setStep] = useState<Step>("detect");
  const [checks, setChecks] = useState<SetupCheck[] | null>(null);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [answers, setAnswers] = useState<ProjectSetupAnswers | null>(initialAnswers ?? null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDev, setConfirmDev] = useState(false);
  const [devError, setDevError] = useState<string | null>(null);
  const rules = useContextStatus(project.id);

  const detect = useCallback(async () => {
    setDetectError(null);
    try {
      const r = await window.greenlight.projectDetect(project.id);
      setChecks(r);
      setAnswers((a) => a ?? prefillAnswers(r));
    } catch (e) {
      setDetectError(plainError(e));
      setAnswers((a) => a ?? prefillAnswers([]));
    }
  }, [project.id]);

  useEffect(() => {
    void detect();
  }, [detect]);

  const save = async (status: "done" | "skipped"): Promise<void> => {
    setSaving(true);
    setSaveError(null);
    try {
      const state = await window.greenlight.projectSetupSave({
        projectId: project.id,
        status,
        // The editor bridge only exists for Unity.
        ...(answers ? { answers: { ...answers, editorBridge: answers.engine === "unity" && answers.editorBridge } } : {}),
        finishedAt: new Date().toISOString(),
      });
      onDone(state);
    } catch (e) {
      setSaveError(plainError(e));
      setSaving(false);
    }
  };

  const platform = usePlatform();
  const a = answers;
  const set = (patch: Partial<ProjectSetupAnswers>): void => setAnswers((x) => ({ ...(x ?? prefillAnswers(checks ?? [])), ...patch }));
  const unity = a?.engine === "unity";
  const order: Step[] = ["detect", "engine", "agent", ...(unity ? (["bridge"] as Step[]) : []), "vc", "instructions", "test"];
  const idx = order.indexOf(step);
  const next = (): void => setStep(order[Math.min(idx + 1, order.length - 1)]!);
  const back = (): void => setStep(order[Math.max(idx - 1, 0)]!);

  const steps = a && checks ? buildInstructions(a, checks) : [];
  const missing = a && checks ? missingChecks(a, checks) : [];
  const devMissing = missing.some((c) => c.id === CHECK.gitDev) && typeof window.greenlight.projectCreateDevBranch === "function";
  const rulesMissing = missing.some((c) => c.id === CHECK.rules);

  const createDev = async (): Promise<void> => {
    setDevError(null);
    try {
      setChecks(await window.greenlight.projectCreateDevBranch!(project.id));
      setConfirmDev(false);
    } catch (e) {
      setDevError(plainError(e));
    }
  };

  let body: ReactElement;
  if (step === "detect") {
    body = (
      <>
        <p>{PRODUCT_NAME} looked at your project and this computer. Nothing was changed.</p>
        {detectError && (
          <p className="error" role="alert">
            Couldn't check your project. {detectError}
          </p>
        )}
        {!checks && !detectError && <p className="muted">Checking your project</p>}
        {checks && <CheckList checks={checks} label={`What ${PRODUCT_NAME} found`} />}
      </>
    );
  } else if (step === "engine" && a) {
    body = (
      <>
        <Choice name="engine" legend="Which engine is this game made with?" options={ENGINE_OPTIONS} value={a.engine} onChange={(engine) => set({ engine })} />
        {!SUPPORTED_ENGINES.includes(a.engine) && (
          <p className="hint">{PRODUCT_NAME} doesn't support {a.engine === "other" ? "this engine" : ENGINE_LABEL[a.engine]} yet, sorry. You can still carry on: your Claude works on the code and {PRODUCT_NAME} takes care of branches and merges with git.</p>
        )}
        {unity && desktopOs(platform) === "mac" ? <UnityOnMacNote /> : null}
      </>
    );
  } else if (step === "agent" && a) {
    body = (
      <>
        <Choice name="agent" legend="Which coding agent will do the work?" options={AGENT_OPTIONS} value={a.agent} onChange={(agent) => set({ agent })} />
        {a.agent !== "claude-code" && <p className="hint">{PRODUCT_NAME} only works with Claude Code for now. The next steps show how to install it.</p>}
      </>
    );
  } else if (step === "bridge" && a) {
    body = (
      <>
        <Choice
          name="bridge"
          legend="Let the commander use the open Unity Editor?"
          options={[
            { value: "yes", label: "Yes, set up the editor bridge" },
            { value: "no", label: "No, not now" },
          ]}
          value={a.editorBridge ? "yes" : "no"}
          onChange={(v) => set({ editorBridge: v === "yes" })}
        />
        <p className="muted small">
          The editor bridge (Unity MCP) lets your Claude drive the Unity Editor you have open: wire up scenes, read the console, check compiles after a merge. It's optional. Workers never use it; they work code-first.
        </p>
      </>
    );
  } else if (step === "vc" && a) {
    body = (
      <>
        <Choice
          name="vc"
          legend="Where do you keep your code?"
          options={[
            { value: "github", label: "GitHub" },
            { value: "none", label: "Just on this computer" },
          ]}
          value={versionControlOf(a)}
          onChange={(v) => set({ extra: { ...(a.extra ?? {}), versionControl: v } })}
        />
        {versionControlOf(a) === "github" && <GithubRepoCard project={project} />} {/* github-repo-share */}
      </>
    );
  } else if (step === "instructions" && a) {
    body = (
      <>
        {steps.length === 0 ? (
          <p className="setup-allgood" role="status">
            You have everything you need. Next, test the connections.
          </p>
        ) : (
          <>
            <p>Here's what's still missing. Copy each command into {terminalName(platform)}, then click Check again.</p>
            <FixSteps steps={steps} />
          </>
        )}
        <div className="setup-actions">
          <button type="button" className="btn small" onClick={() => void detect()}>
            Check again
          </button>
          {rulesMissing && (
            <button type="button" className="btn small" disabled={rules.installing} onClick={() => void rules.install().then(detect)}>
              {rules.installing ? "Adding" : `Add ${PRODUCT_NAME}'s rules to CLAUDE.md`}
            </button>
          )}
          {devMissing && !confirmDev && (
            <button type="button" className="btn small" onClick={() => setConfirmDev(true)}>
              Create dev branch for me
            </button>
          )}
        </div>
        {confirmDev && (
          <div className="hint setup-confirm" role="group" aria-label="Create dev branch">
            <span>{PRODUCT_NAME} will run <code>git switch -c dev</code> in {project.path}. Your files don't change. Only works if you have no uncommitted changes.</span>
            <div className="setup-actions">
              <button type="button" className="btn small primary" onClick={() => void createDev()}>
                Yes, create dev
              </button>
              <button type="button" className="btn small" onClick={() => setConfirmDev(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {devError && (
          <p className="error" role="alert">
            Couldn't create dev. {devError}
          </p>
        )}
      </>
    );
  } else if (step === "test" && a) {
    body = <TestPanel project={project} answers={a} onAskedForHelp={onAskedForHelp} />;
  } else {
    body = <p className="muted">Checking your project</p>;
  }

  const TITLES: Record<Step, string> = {
    detect: "What you already have",
    engine: "Your engine",
    agent: "Your coding agent",
    bridge: "The editor bridge",
    vc: "Version control",
    instructions: "What's left to do",
    test: "Test everything",
  };

  return (
    <div className="setup-flow" data-step={step}>
      <div className="modal-head">
        <span className="eyebrow">
          Set up {project.name} · step {idx + 1} of {order.length}
        </span>
        <h2 id={titleId}>{TITLES[step]}</h2>
      </div>
      <div className="modal-body">{body}</div>
      <div className="modal-foot">
        {saveError && (
          <span className="error" role="alert">
            Couldn't save. {saveError}
          </span>
        )}
        <button type="button" className="btn" onClick={() => void save("skipped")} disabled={saving} style={{ marginRight: "auto" }}>
          Skip, I'm already set up
        </button>
        {idx > 0 && (
          <button type="button" className="btn" onClick={back}>
            Back
          </button>
        )}
        {step === "test" ? (
          <button type="button" className="btn primary" onClick={() => void save("done")} disabled={saving}>
            Finish
          </button>
        ) : (
          <button type="button" className="btn primary" onClick={next} disabled={!a}>
            Next
          </button>
        )}
      </div>
    </div>
  );
}
