import type { ReactElement, ReactNode } from "react";
import type { Project } from "@shared/ipc";
import type { Tone } from "../lib/format";
import { BrandMark, THEME_ICONS } from "./icons";
import { PartBoundary } from "./ErrorBoundary";
import { ProjectSwitcher } from "./ProjectSwitcher";
import { nextTheme, themeLabels, useTheme } from "./theme";
import { usePlatform } from "../lib/platform";
import { PlayLatestButton } from "../views/builds/PlayLatestButton";
import { PRODUCT_NAME } from "@shared/wave14";

export interface TitleBarProps {
  projects: Project[];
  current: Project | null;
  onSwitchProject: (project: Project) => void;
  onOpenFolder: () => void;
  opening?: boolean;
  /** The project's state chip (e.g. "2 need you"). */
  status: { text: string; tone: Tone };
  /** Extra controls before the status chip (later waves). */
  actions?: ReactNode;
}

export function TitleBar({ projects, current, onSwitchProject, onOpenFolder, opening, status, actions }: TitleBarProps): ReactElement {
  const { theme, cycleTheme } = useTheme();
  const labels = themeLabels(usePlatform());
  const themeLabel = `Theme: ${labels[theme]}. Switch to ${labels[nextTheme(theme)]}`;
  return (
    <header className="titlebar">
      <div className="brand">
        <BrandMark />
        {PRODUCT_NAME}
      </div>
      <ProjectSwitcher projects={projects} current={current} onSwitch={onSwitchProject} onOpenFolder={onOpenFolder} opening={opening} />
      {current ? (
        <div className="crumb mono crumb-path" title={current.path}>
          <span>{current.path}</span>
        </div>
      ) : null}
      <div className="spacer" />
      {actions}
      {current ? <span className={`chip ${status.tone}`}>{status.text}</span> : null}
      <span className="tb-play">
        <PartBoundary key={current?.id ?? "none"} name="Play latest build" as="chip">
          <PlayLatestButton project={current} />
        </PartBoundary>
      </span>
      <button type="button" className="btn icon" aria-label={themeLabel} title={themeLabel} onClick={cycleTheme}>
        {THEME_ICONS[theme]}
      </button>
    </header>
  );
}
