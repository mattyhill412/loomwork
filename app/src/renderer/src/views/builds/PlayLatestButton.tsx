import { useState, type ReactElement } from "react";
import type { Project } from "@shared/ipc";
import { plainError } from "../../lib/format";
import { UNITY_ON_MAC_NOTE } from "@shared/wave16";
import { useIsMac } from "../../lib/platform";
import { useBuilds } from "./useBuilds";

/** Title bar: Play latest build (a play icon, then the words). Enabled once the project has a successful build. */
export function PlayLatestButton({ project }: { project: Project | null }): ReactElement {
  const { builds } = useBuilds(project?.id ?? null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const unityOnMac = useIsMac() && project?.engine === "unity";
  const latest = builds?.find((b) => b.status === "ok") ?? null;
  const title = error
    ? error
    : !project
      ? "Open a project first"
      : unityOnMac
        ? UNITY_ON_MAC_NOTE
        : latest
        ? "Play the newest working build of your game"
        : "No build yet. Build the game from the Builds view first.";
  return (
    <button
      type="button"
      className="btn"
      disabled={!latest || starting || unityOnMac}
      title={title}
      onClick={async () => {
        if (!project) return;
        setError(null);
        setStarting(true);
        try {
          await window.greenlight.buildsPlayLatest(project.id);
        } catch (e) {
          setError(plainError(e));
        } finally {
          setStarting(false);
        }
      }}
    >
      <PlayIcon />
      Play latest build
    </button>
  );
}

/** A small filled play triangle for Play buttons (decorative: the button's words name it). */
export function PlayIcon(): ReactElement {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M8 5.5v13l10.5-6.5z" />
    </svg>
  );
}
