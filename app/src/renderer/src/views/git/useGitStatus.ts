// The status bar's git item: the current branch and a dot (green when clean, amber with changes).
import { useEffect, useState } from "react";
import type { Tone } from "../../lib/format";

export interface GitStatusItem {
  text: string;
  tone: Tone;
}

export const GIT_POLL_MS = 15_000;
const UNKNOWN: GitStatusItem = { text: "—", tone: "idle" };

/** Polls `gitOverview` every ~15 s while the window has focus, on focus, and whenever `refreshKey` changes (the view). */
export function useGitStatus(projectId: string | null, refreshKey?: unknown): GitStatusItem {
  const [item, setItem] = useState<GitStatusItem>(UNKNOWN);

  useEffect(() => {
    if (!projectId) {
      setItem(UNKNOWN);
      return;
    }
    let live = true;
    const load = (): void => {
      window.greenlight.gitOverview(projectId).then(
        (o) => {
          if (!live) return;
          if (o.isRepo === false) setItem({ text: "not set up", tone: "idle" });
          else setItem({ text: o.branch ?? "detached", tone: o.changes.length ? "warn" : "ok" });
        },
        () => live && setItem(UNKNOWN),
      );
    };
    load();
    const timer = setInterval(() => {
      if (document.hasFocus()) load();
    }, GIT_POLL_MS);
    window.addEventListener("focus", load);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, [projectId, refreshKey]);

  return item;
}
