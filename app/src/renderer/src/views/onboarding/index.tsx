import { useCallback, useEffect, useState, type ReactElement, type ReactNode } from "react";
import "../projectSetup/projectSetup.css";
import "./onboarding.css";
import type { AgentTestResult, CheckStatus, FixStep, SetupCheck } from "@shared/setup";
import { BrandMark } from "../../shell/icons";
import { plainError } from "../../lib/format";
import { PRODUCT_NAME } from "@shared/wave14";
import { deviceName } from "@shared/wave16";
import { usePlatform } from "../../lib/platform";

/** Settings' "Run setup again" fires this on window; the gate in Shell listens and shows the setup screen. */
export const RUN_SETUP_EVENT = "greenlight:run-setup";
/** The settings key main reads for the first-run flag (false = show setup again). */
export const ONBOARDING_KEY = "onboarding.done";

/**
 * Whether to show the first-run screen. Starts hidden (so an existing install never flashes it) and shows it once
 * main says setup isn't done, or when Settings asks to run it again.
 */
export function useOnboardingGate(): { show: boolean; finish: () => void } {
  const [show, setShow] = useState(false);
  useEffect(() => {
    let live = true;
    window.greenlight.onboardingState().then(
      (s) => live && !s.done && setShow(true),
      () => {}, // If main can't say, don't block the app.
    );
    const again = (): void => setShow(true);
    window.addEventListener(RUN_SETUP_EVENT, again);
    return () => {
      live = false;
      window.removeEventListener(RUN_SETUP_EVENT, again);
    };
  }, []);
  return { show, finish: useCallback(() => setShow(false), []) };
}

/** Clears the first-run flag and shows the setup screen now. */
export async function runSetupAgain(): Promise<void> {
  await window.greenlight.settingsSet(ONBOARDING_KEY, false);
  window.dispatchEvent(new Event(RUN_SETUP_EVENT));
}

const CHIP: Record<CheckStatus, { cls: string; text: string }> = {
  ok: { cls: "ok", text: "Ready" },
  warn: { cls: "warn", text: "Check" },
  fail: { cls: "bad", text: "Needs you" },
  skipped: { cls: "idle", text: "Waiting" },
};

function CopyButton({ text }: { text: string }): ReactElement {
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    const done = (): void => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    };
    try {
      void navigator.clipboard?.writeText(text).then(done, () => {});
    } catch {
      // No clipboard: the command is still on screen to select by hand.
    }
  };
  return (
    <button type="button" className="btn small" onClick={copy} aria-label={`Copy ${text}`}>
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

export function FixSteps({ steps }: { steps: FixStep[] }): ReactElement {
  return (
    <ol className="fix-steps">
      {steps.map((s, i) => (
        <li key={i}>
          <span>{s.text}</span>
          {s.command !== undefined ? (
            <span className="fix-cmd">
              <code className="mono">{s.command}</code>
              <CopyButton text={s.command} />
            </span>
          ) : null}
          {s.url ? (
            <a href={s.url} target="_blank" rel="noreferrer" className="fix-link">
              {s.url.replace(/^https:\/\//, "")}
            </a>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

export function CheckRow({ check }: { check: SetupCheck }): ReactElement {
  const chip = CHIP[check.status];
  const open = check.status !== "ok" && check.fix && check.fix.length > 0;
  return (
    <li className={`check-row ${check.status}`} data-testid={`check-${check.id}`}>
      <div className="check-top">
        <b>{check.label}</b>
        <span className={`chip ${chip.cls}`}>{chip.text}</span>
      </div>
      {check.detail ? <p className="muted small check-detail">{check.detail}</p> : null}
      {open ? <FixSteps steps={check.fix!} /> : null}
    </li>
  );
}

type Step = "welcome" | "checks" | "test";
type Loaded<T> = { state: "idle" } | { state: "loading" } | { state: "ok"; value: T } | { state: "error"; error: string };

/** The full-window first-run screen: welcome, what's installed, test the connection, done. */
export default function Onboarding({ onDone }: { onDone: () => void }): ReactElement {
  const device = deviceName(usePlatform());
  const [step, setStep] = useState<Step>("welcome");
  const [checks, setChecks] = useState<Loaded<SetupCheck[]>>({ state: "idle" });
  const [test, setTest] = useState<Loaded<AgentTestResult>>({ state: "idle" });
  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);

  const runChecks = useCallback(() => {
    setChecks({ state: "loading" });
    window.greenlight.agentChecks().then(
      (value) => setChecks({ state: "ok", value }),
      (e: unknown) => setChecks({ state: "error", error: plainError(e) }),
    );
  }, []);

  useEffect(() => {
    if (step === "checks" && checks.state === "idle") runChecks();
  }, [step, checks.state, runChecks]);

  const runTest = (): void => {
    setTest({ state: "loading" });
    window.greenlight.agentTest().then(
      (value) => {
        setTest({ state: "ok", value });
        setChecks({ state: "ok", value: value.checks.filter((c) => c.id !== "agent.reply") });
      },
      (e: unknown) => setTest({ state: "error", error: plainError(e) }),
    );
  };

  const finish = (): void => {
    setFinishing(true);
    setFinishError(null);
    window.greenlight.onboardingComplete().then(onDone, (e: unknown) => {
      setFinishing(false);
      setFinishError(plainError(e));
    });
  };

  const list = checks.state === "ok" ? checks.value : [];
  const claudeReady = list.some((c) => c.id === "claude.installed" && c.status === "ok") && !list.some((c) => c.id === "claude.signedIn" && c.status === "fail");
  const allOk = list.length > 0 && list.every((c) => c.status === "ok");
  const result = test.state === "ok" ? test.value : null;
  const reply = result?.checks.find((c) => c.id === "agent.reply");

  let body: ReactNode;
  if (step === "welcome") {
    body = (
      <>
        <p>
          {PRODUCT_NAME} turns your design doc into a plan, runs Claude workers on the pieces in parallel, merges their work and builds your
          game.
        </p>
        <p className="muted">
          It uses your own Claude, with your own subscription or API key. You sign in to it yourself, and {PRODUCT_NAME} never sees your password
          or keys. Let's check it's ready.
        </p>
        <div className="onb-actions">
          <button type="button" className="btn primary" onClick={() => setStep("checks")}>
            Get started
          </button>
        </div>
      </>
    );
  } else if (step === "checks") {
    body = (
      <>
        <div className="card-head">
          <h3>What's on this {device}</h3>
          <button type="button" className="btn small" onClick={runChecks} disabled={checks.state === "loading"}>
            Check again
          </button>
        </div>
        {checks.state === "loading" || checks.state === "idle" ? (
          <p className="muted" role="status">
            Checking this {device}
          </p>
        ) : checks.state === "error" ? (
          <p className="error" role="alert">
            Couldn't check this {device}. {checks.error}
          </p>
        ) : (
          <ul className="check-list">
            {list.map((c) => (
              <CheckRow key={c.id} check={c} />
            ))}
          </ul>
        )}
        {checks.state === "ok" && !allOk ? <p className="muted small">Follow the steps above, then click Check again.</p> : null}
        <div className="onb-actions">
          <button type="button" className="btn primary" onClick={() => setStep("test")} disabled={!claudeReady}>
            Next: test the connection
          </button>
        </div>
      </>
    );
  } else {
    body = (
      <>
        <h3>Test the connection</h3>
        <p className="muted">{PRODUCT_NAME} sends your Claude one tiny message and checks the reply. It uses a fraction of a cent of your usage.</p>
        {test.state === "loading" ? (
          <p className="muted" role="status">
            Waiting for your Claude to reply. This can take up to a minute.
          </p>
        ) : test.state === "error" ? (
          <p className="error" role="alert">
            The test couldn't run. {test.error}
          </p>
        ) : result?.ok ? (
          <p className="onb-ok" role="status" data-testid="test-ok">
            Connected. Your Claude replied: {result.reply ?? ""}
          </p>
        ) : result ? (
          <div className="onb-fail" role="alert" data-testid="test-fail">
            <p className="error">{reply?.detail ?? "The test didn't work."}</p>
            {reply?.fix ? <FixSteps steps={reply.fix} /> : null}
          </div>
        ) : null}
        {result && !result.ok ? (
          <ul className="check-list">
            {result.checks
              .filter((c) => c.id !== "agent.reply" && c.status !== "ok")
              .map((c) => (
                <CheckRow key={c.id} check={c} />
              ))}
          </ul>
        ) : null}
        <div className="onb-actions">
          <button type="button" className="btn" onClick={() => setStep("checks")}>
            Back
          </button>
          {result?.ok ? (
            <button type="button" className="btn primary" onClick={finish} disabled={finishing}>
              You're set up
            </button>
          ) : (
            <button type="button" className="btn primary" onClick={runTest} disabled={test.state === "loading"}>
              {result || test.state === "error" ? "Test again" : "Test the connection"}
            </button>
          )}
        </div>
        {finishError ? (
          <p className="error" role="alert">
            {finishError}
          </p>
        ) : null}
      </>
    );
  }

  const stepNo = step === "welcome" ? 1 : step === "checks" ? 2 : 3;
  return (
    <div className="onboarding" role="main" aria-labelledby="onb-title">
      <div className="onb-card">
        <div className="onb-brand">
          <BrandMark />
          <span className="onb-name">{PRODUCT_NAME}</span>
        </div>
        <div className="onb-step">
          <span className="eyebrow">Setup · step {stepNo} of 3</span>
          <span className="onb-progress" aria-hidden="true">
            {[1, 2, 3].map((n) => (
              <i key={n} className={n <= stepNo ? "on" : undefined} />
            ))}
          </span>
        </div>
        <h2 id="onb-title">{step === "welcome" ? `Welcome to ${PRODUCT_NAME}` : "Connect your Claude"}</h2>
        {body}
        {!result?.ok ? (
          <p className="onb-skip">
            <button type="button" className="linklike" onClick={finish} disabled={finishing}>
              Skip for now
            </button>
            <span className="muted small"> Planning and workers won't work until your Claude is connected.</span>
          </p>
        ) : null}
        <p className="muted small">Powered by Claude.</p>
      </div>
    </div>
  );
}
