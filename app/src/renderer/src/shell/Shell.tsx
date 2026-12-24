import type { ReactElement } from "react";
import { VIEW_COMPONENTS } from "../views";
import { engineLabel, MERGE_UNDERWAY, type Tone } from "../lib/format";
import { ProjectsProvider, useProjects } from "../state/projects";
import { useWorkers, WorkersProvider } from "../state/workers";
import { PartBoundary, ViewBoundary } from "./ErrorBoundary";
import { Rail } from "./Rail";
import { StatusBar, type StatusBarData } from "./StatusBar";
import { ThemeContext, useThemeState, type ThemeChoice } from "./theme";
import { TitleBar } from "./TitleBar";
import { useViewState, ViewContext } from "./useView";
import { VIEWS, type ViewId } from "./views";
import { Welcome } from "./Welcome";

export interface ShellProps {
  initialView?: ViewId;
  initialTheme?: ThemeChoice;
  /** Overrides the computed rail badges (tests, later waves). */
  badges?: Partial<Record<ViewId, number>>;
}

/** The whole Greenlight window: title bar, view rail, the current view and the status bar. */
export function Shell({ initialView = "doc", initialTheme, badges }: ShellProps): ReactElement {
  const viewState = useViewState(initialView);
  const themeState = useThemeState(initialTheme);
  useOpenChatEvent(viewState.setView); // OPEN_CHAT_EVENT switches to the Chat view (views/chat/openChat.ts)
  const onboarding = useOnboardingGate(); // first-run: the setup screen replaces the app until it's done
  if (onboarding.show) return <ThemeContext.Provider value={themeState}><ViewBoundary name="Setup"><Onboarding onDone={onboarding.finish} /></ViewBoundary></ThemeContext.Provider>;
  return (
    <ThemeContext.Provider value={themeState}>
      <ViewContext.Provider value={viewState}>
        <ProjectsProvider>
          <ProjectWorkers>
            <Frame view={viewState.view} setView={viewState.setView} badges={badges} />
          </ProjectWorkers>
        </ProjectsProvider>
      </ViewContext.Provider>
    </ThemeContext.Provider>
  );
}

function ProjectWorkers({ children }: { children: ReactElement }): ReactElement {
  const { current } = useProjects();
  return <WorkersProvider projectId={current?.id ?? null}>{children}</WorkersProvider>;
}

/**
 * The title-bar pill. A running commander plan or merge shows over the worker counts (but not over "needs you").
 * `merge.waiting`: finished workers waiting for the running merge (not counting the one being merged).
 */
export function projectStatus(
  c: { running: number; blocked: number; done: number },
  busy: CommanderBusy = null,
  merge: { running: boolean; waiting: number } | null = null,
): { text: string; tone: Tone } {
  if (c.blocked) return { text: `${c.blocked} ${c.blocked === 1 ? "needs" : "need"} you`, tone: "warn" };
  if (busy === "planning") return { text: "Planning…", tone: "info" };
  if (merge?.running) return { text: `${MERGE_UNDERWAY}${merge.waiting > 0 ? ` · ${merge.waiting} waiting` : ""}`, tone: "info" };
  if (busy === "reviewing") return { text: "Reviewing a merge…", tone: "info" };
  if (c.done) return { text: `${c.done} ready to merge`, tone: "ok" };
  if (c.running) return { text: `${c.running} working`, tone: "info" };
  return { text: "Idle", tone: "idle" };
}

function Frame({ view, setView, badges }: { view: ViewId; setView: (v: ViewId) => void; badges?: ShellProps["badges"] }): ReactElement {
  const projects = useProjects();
  const { counts, workers, mergeStatus } = useWorkers();
  const mergeWaiting = counts.done - (workers.some((w) => w.id === mergeStatus.workerId && w.state === "done") ? 1 : 0);
  const busy = useCommanderBusy();
  const { current } = projects;
  const View = VIEW_COMPONENTS[view];
  const git = useGitStatus(current?.id ?? null, view);

  const status: StatusBarData = {
    engine: current ? { text: engineLabel(current), tone: current.engine === "unity" ? "ok" : "idle" } : { text: "No project", tone: "idle" },
    workersRunning: counts.running,
    git, // git-view: real branch + clean/dirty dot (polled)
    note: current?.path ?? "",
  };
  const railBadges = { workers: counts.blocked + counts.done, ...badges };

  const projectKey = current?.id ?? "none";
  let body: ReactElement;
  if (projects.status === "loading") {
    body = (
      <section className="view pad">
        <p className="muted">Loading your projects</p>
      </section>
    );
  } else if (projects.status === "error") {
    body = (
      <section className="view pad">
        <p className="error" role="alert">
          Couldn't load your projects. {projects.error}
        </p>
      </section>
    );
  } else if (!current && view !== "settings" && view !== "chat" && view !== "usage") {
    body = <Welcome />;
  } else {
    // Keyed by project so each view reloads from scratch when the project changes.
    body = <View key={projectKey} />;
  }

  return (
    <div className="app">
      <TitleBar
        projects={projects.projects}
        current={current}
        onSwitchProject={(p) => {
          void projects.select(p);
          setView("doc");
        }}
        onOpenFolder={() => void projects.openFolder()}
        opening={projects.opening}
        status={projectStatus(counts, busy, { running: mergeStatus.running, waiting: mergeWaiting })}
      />
      <div className="body">
        <Rail view={view} onSelect={setView} badges={railBadges} />
        <main id="view-panel" role="tabpanel" aria-labelledby={`rail-${view}`} style={{ minHeight: 0 }}>
          <PartBoundary name="The rename note" as="banner">
            <RenamedNote /> {/* rebrand */}
          </PartBoundary>
          <PartBoundary key={`rules-${projectKey}`} name="The CLAUDE.md rules banner" as="banner">
            <ContextBanner />
          </PartBoundary>
          <PartBoundary key={`setup-${projectKey}`} name="Project setup" as="banner">
            <ProjectSetupGate />
          </PartBoundary>
          {/* Keyed, so switching to another view (or project) and back clears an error. */}
          <ViewBoundary key={`${view}-${projectKey}`} name={VIEWS[view].title}>
            {body}
          </ViewBoundary>
        </main>
      </div>
      <StatusBar data={status} onOpenGit={() => setView("git")} />
    </div>
  );
}
import { ContextBanner } from "../views/context/ContextBanner";
import { RenamedNote } from "./RenamedNote"; // rebrand
import Onboarding, { useOnboardingGate } from "../views/onboarding";
import { useOpenChatEvent } from "../views/chat/openChat";
import { ProjectSetupGate } from "../views/projectSetup/SetupGate";
import { useGitStatus } from "../views/git/useGitStatus";
import { useCommanderBusy, type CommanderBusy } from "../state/commanderBusy";
