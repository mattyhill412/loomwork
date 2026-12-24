import type { ReactElement, ReactNode } from "react";
import type { Tone } from "../lib/format";
import { PartBoundary } from "./ErrorBoundary";

/** What the status bar shows. */
export interface StatusBarData {
  engine: { text: string; tone: Tone };
  workersRunning: number;
  /** The branch and a clean/dirty dot. */
  git: { text: string; tone: Tone };
  /** Right-hand note, e.g. the project folder. */
  note: string;
}

export interface StatusBarProps {
  data: StatusBarData;
  /** Clicking the git summary opens the Git view. */
  onOpenGit?: () => void;
  /** Extra items, shown after the built-in ones (later waves). */
  children?: ReactNode;
}

export function StatusBar({ data, onOpenGit, children }: StatusBarProps): ReactElement {
  const workers = `${data.workersRunning} ${data.workersRunning === 1 ? "worker" : "workers"} running`;
  return (
    <footer className="statusbar" aria-label="Status">
      <span>
        <i className="dot" style={{ background: `var(--${data.engine.tone})` }} />
        {data.engine.text}
      </span>
      <span>{workers}</span>
      <button type="button" className="sb-link" title="Open Git" aria-label={`Git: ${data.git.text}`} onClick={onOpenGit}>
        <i className="dot" style={{ background: `var(--${data.git.tone})` }} />
        Git {data.git.text}
      </button>
      {children}
      <PartBoundary name="The Unity notice" as="chip">
        <UnityWaitChip />
      </PartBoundary>
      <PartBoundary name="The usage notice" as="chip">
        <UsageStatusChip />
      </PartBoundary>
      <PartBoundary name="The update notice" as="chip">
        <UpdateStatusChip />
      </PartBoundary>
      <span className="spacer" />
      <span className="sb-proj" title={data.note}>
        {data.note}
      </span>
    </footer>
  );
}
import { UsageStatusChip } from "../views/usage/StatusChip"; // usage-view: near/over warning chip
import { UnityWaitChip } from "./UnityWaitChip";
import { UpdateStatusChip } from "../views/settings/UpdateChip"; // update-notice: "Update: 0.9.2" chip
