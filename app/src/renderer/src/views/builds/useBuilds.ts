import { useEffect, useState } from "react";
import type { BuildInfo } from "@shared/release";
import { plainError } from "../../lib/format";

export interface BuildsState {
  /** Newest first. Null while loading. */
  builds: BuildInfo[] | null;
  error: string | null;
}

/** Inserts or replaces `b`, keeping newest (highest id) first. */
export function upsertBuild(list: BuildInfo[], b: BuildInfo): BuildInfo[] {
  const rest = list.filter((x) => x.id !== b.id);
  return [...rest, b].sort((x, y) => y.id - x.id);
}

/** The project's builds, kept live through onBuildUpdate. */
export function useBuilds(projectId: string | null): BuildsState & { upsert(b: BuildInfo): void } {
  const [builds, setBuilds] = useState<BuildInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setBuilds(null);
    setError(null);
    if (!projectId) return;
    let live = true;
    const off = window.greenlight.onBuildUpdate((b) => {
      if (live && b.projectId === projectId) setBuilds((cur) => upsertBuild(cur ?? [], b));
    });
    window.greenlight.buildsList(projectId).then(
      (list) => {
        // Updates that arrived while loading win over the listed rows.
        if (live) setBuilds((cur) => (cur ?? []).reduce(upsertBuild, [...list].sort((x, y) => y.id - x.id)));
      },
      (e) => live && setError(plainError(e)),
    );
    return () => {
      live = false;
      off();
    };
  }, [projectId]);

  return {
    builds,
    error,
    upsert: (b) => {
      if (b.projectId === projectId) setBuilds((cur) => upsertBuild(cur ?? [], b));
    },
  };
}
