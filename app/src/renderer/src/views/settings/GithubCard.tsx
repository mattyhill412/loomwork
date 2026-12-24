// github-connect: Settings > GitHub. Whether the user's own GitHub CLI is installed and signed in, from `gh auth status`
// in the main process. Greenlight never asks for, reads or shows a GitHub password or token.
import { useCallback, useEffect, useState, type ReactElement } from "react";
import type { GithubStatus } from "@shared/wave12";
import { PRODUCT_NAME } from "@shared/wave14";
import { useIsMac } from "../../lib/platform";

type Loaded = { state: "loading" } | { state: "ok"; value: GithubStatus } | { state: "error" };

export const GH_LOGIN_COMMAND = "gh auth login";
export const GH_INSTALL_COMMAND = "winget install --id GitHub.cli";
export const GH_INSTALL_COMMAND_MAC = "brew install gh";

export function CopyCommand({ text }: { text: string }): ReactElement {
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    try {
      void navigator.clipboard?.writeText(text).then(
        () => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        },
        () => {},
      );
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

export function GithubCard(): ReactElement {
  const mac = useIsMac();
  const installCommand = mac ? GH_INSTALL_COMMAND_MAC : GH_INSTALL_COMMAND;
  const [st, setSt] = useState<Loaded>({ state: "loading" });
  const [round, setRound] = useState(0);
  const refresh = useCallback(() => setRound((r) => r + 1), []);

  useEffect(() => {
    let live = true;
    setSt({ state: "loading" });
    window.greenlight.githubStatus().then(
      (value) => live && setSt({ state: "ok", value }),
      () => live && setSt({ state: "error" }),
    );
    return () => {
      live = false;
    };
  }, [round]);

  const v = st.state === "ok" ? st.value : null;

  return (
    <div className="card" aria-labelledby="github-card-title" data-testid="github-card">
      <div className="card-head">
        <h3 id="github-card-title">GitHub</h3>
        <button type="button" className="btn small" onClick={refresh} disabled={st.state === "loading"}>
          Check again
        </button>
      </div>
      <dl>
        <dt>GitHub CLI</dt>
        <dd>
          {st.state === "loading" ? (
            <span className="chip idle">Checking</span>
          ) : st.state === "error" ? (
            <span className="chip idle">Unknown</span>
          ) : !v!.installed ? (
            <span className="chip bad">Not installed</span>
          ) : v!.signedIn ? (
            <span className="chip ok" data-testid="github-connected">
              Connected{v!.login ? ` as @${v!.login}` : ""}
            </span>
          ) : (
            <span className="chip warn">Signed out</span>
          )}
        </dd>
      </dl>
      {v && !v.installed ? (
        <div className="hint" data-testid="github-hint">
          <p>Install the GitHub CLI, then press Check again. {mac ? "If you use Homebrew, run this in Terminal:" : "In a terminal, run:"}</p>
          <p>
            <span className="mono">{installCommand}</span> <CopyCommand text={installCommand} />
          </p>
          <p>
            Or download it from{" "}
            <a href="https://cli.github.com" target="_blank" rel="noreferrer">
              cli.github.com
            </a>
            .
          </p>
        </div>
      ) : v && !v.signedIn ? (
        <p className="hint" data-testid="github-hint">
          Open a terminal and run <span className="mono">{GH_LOGIN_COMMAND}</span>, then press Check again. <CopyCommand text={GH_LOGIN_COMMAND} />
        </p>
      ) : null}
      {v?.signedIn ? <p className="muted small">{PRODUCT_NAME} can now show GitHub building each version you release.</p> : null}
      <p className="muted small">{PRODUCT_NAME} uses the GitHub CLI's own sign-in. It never sees your password or token.</p>
    </div>
  );
}
