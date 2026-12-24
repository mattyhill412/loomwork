// Checklist rows and fix steps for project setup. Used by the setup flow and the Engine view.
import { useState, type ReactElement } from "react";
import "./projectSetup.css";
import type { CheckStatus, FixStep, SetupCheck } from "@shared/setup";
import { isOpenableUrl } from "@shared/ipc";

export const STATUS_CHIP: Record<CheckStatus, { text: string; tone: string }> = {
  ok: { text: "OK", tone: "ok" },
  warn: { text: "Check", tone: "warn" },
  fail: { text: "Missing", tone: "bad" },
  skipped: { text: "Skipped", tone: "idle" },
};

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }): ReactElement {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn small"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          },
          () => {},
        );
      }}
    >
      {copied ? "Copied" : label}
    </button>
  );
}

/** Ordered fix steps. Commands get a Copy button; https pages open in the browser; unityhub:// links open Unity Hub (and can be copied); other links are copied. */
export function FixSteps({ steps }: { steps: FixStep[] }): ReactElement | null {
  if (!steps.length) return null;
  return (
    <ol className="fix-steps">
      {steps.map((s, i) => (
        <li key={i}>
          <span>{s.text}</span>
          {s.command !== undefined && (
            <div className="fix-cmd">
              <pre>{s.command}</pre>
              <CopyButton text={s.command} />
            </div>
          )}
          {s.url !== undefined &&
            (s.url.startsWith("https://") ? (
              <a href={s.url} target="_blank" rel="noreferrer">
                {s.url}
              </a>
            ) : isOpenableUrl(s.url) ? (
              <div className="fix-cmd">
                <a href={s.url} target="_blank" rel="noreferrer">
                  Open in Unity Hub
                </a>
                <CopyButton text={s.url} label="Copy link" />
              </div>
            ) : (
              <div className="fix-cmd">
                <pre>{s.url}</pre>
                <CopyButton text={s.url} label="Copy link" />
              </div>
            ))}
        </li>
      ))}
    </ol>
  );
}

export interface CheckListProps {
  checks: SetupCheck[];
  /** Show fix steps under checks that aren't ok. */
  showFixes?: boolean;
  label?: string;
}

export function CheckList({ checks, showFixes = false, label = "Checks" }: CheckListProps): ReactElement {
  return (
    <ul className="setup-checks" aria-label={label}>
      {checks.map((c) => {
        const chip = STATUS_CHIP[c.status];
        return (
          <li key={c.id} data-check={c.id} className={`setup-check ${c.status}`}>
            <div className="setup-check-row">
              <span className={`chip ${chip.tone}`}>{chip.text}</span>
              <b>{c.label}</b>
            </div>
            {c.detail && <span className="muted small setup-detail">{c.detail}</span>}
            {showFixes && c.status !== "ok" && c.status !== "skipped" && c.fix && <FixSteps steps={c.fix} />}
          </li>
        );
      })}
    </ul>
  );
}
