import { useCallback, useEffect, useState, type ReactElement } from "react";
import "./settings.css";
import type { ClaudeInfo, SignInStatus } from "@shared/ipc";
import { PRODUCT_NAME } from "@shared/wave14";

type Loaded<T> = { state: "loading" } | { state: "ok"; value: T } | { state: "error" };

const AUTH_LABEL: Record<string, string> = { "claude.ai": "Claude subscription", api_key: "API key" };

/**
 * Whether the user's own Claude Code is installed and signed in. Both come from running `claude`
 * in the main process; Greenlight never asks for or reads Claude credentials.
 */
export function ClaudeCard(): ReactElement {
  const [found, setFound] = useState<Loaded<ClaudeInfo>>({ state: "loading" });
  const [auth, setAuth] = useState<Loaded<SignInStatus>>({ state: "loading" });
  const [round, setRound] = useState(0);

  const refresh = useCallback(() => setRound((r) => r + 1), []);

  useEffect(() => {
    let live = true;
    setFound({ state: "loading" });
    setAuth({ state: "loading" });
    window.greenlight.findClaude().then(
      (value) => live && setFound({ state: "ok", value }),
      () => live && setFound({ state: "error" }),
    );
    window.greenlight.checkSignedIn().then(
      (value) => live && setAuth({ state: "ok", value }),
      () => live && setAuth({ state: "error" }),
    );
    return () => {
      live = false;
    };
  }, [round]);

  const info = found.state === "ok" ? found.value : null;
  const sign = auth.state === "ok" ? auth.value : null;
  const missing = info !== null && !info.found;
  const signedOut = !missing && sign !== null && sign.status !== "signed-in";
  const method = sign?.authMethod ? (AUTH_LABEL[sign.authMethod] ?? sign.authMethod) : null;

  return (
    <div className="card" aria-labelledby="claude-card-title" data-testid="claude-card">
      <div className="card-head">
        <h3 id="claude-card-title">Claude Code</h3>
        <button type="button" className="btn small" onClick={refresh} disabled={found.state === "loading" || auth.state === "loading"}>
          Check again
        </button>
      </div>
      <dl>
        <dt>Installed</dt>
        <dd>
          {found.state === "loading" ? (
            <span className="chip idle">Checking</span>
          ) : found.state === "error" ? (
            <span className="chip idle">Unknown</span>
          ) : info!.found ? (
            <span className="chip ok">Found</span>
          ) : (
            <span className="chip bad">Not found</span>
          )}
        </dd>
        {info?.found ? (
          <>
            <dt>Path</dt>
            <dd className="mono">{info.path}</dd>
            <dt>Version</dt>
            <dd className="mono">{info.version ?? "Unknown"}</dd>
          </>
        ) : null}
        <dt>Signed in</dt>
        <dd>
          {auth.state === "loading" ? (
            <span className="chip idle">Checking</span>
          ) : auth.state === "error" || sign!.status === "unknown" ? (
            <span className="chip idle">Unknown</span>
          ) : sign!.status === "signed-in" ? (
            <span className="chip ok">Signed in{method ? ` with ${method}` : ""}</span>
          ) : (
            <span className="chip warn">Signed out</span>
          )}
          {sign?.detail && sign.status !== "signed-in" ? <span className="muted small"> {sign.detail}</span> : null}
        </dd>
      </dl>
      {missing ? (
        <p className="hint" data-testid="claude-hint">
          Install Claude Code from claude.com/claude-code, then click Check again.
        </p>
      ) : signedOut || (auth.state === "error" && !missing) ? (
        <p className="hint" data-testid="claude-hint">
          Open a terminal, run <span className="mono">claude</span> and sign in, then click Check again.
        </p>
      ) : null}
      <p className="muted small">{PRODUCT_NAME} runs your own Claude Code and never asks for your Claude password, keys or tokens.</p>
    </div>
  );
}
