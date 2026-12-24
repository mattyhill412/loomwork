// merge-status: whether a merge holds the project's one-merge-at-a-time lock, from the main process.
// Reads `mergeStatus` once, then follows `onMergeStatus` pushes, so every view agrees and updates without a reload.
import { useEffect, useState } from "react";
import { mergeRunningMessage } from "@shared/wave";
import type { MergeStatus } from "@shared/wave8";

export const NOT_MERGING: MergeStatus = { running: false };

/** The project's merge status (not running while unknown, or with no project). */
export function useMergeStatus(projectId: string | null): MergeStatus {
  const [status, setStatus] = useState<MergeStatus>(NOT_MERGING);
  useEffect(() => {
    setStatus(NOT_MERGING);
    if (!projectId) return;
    let live = true;
    let pushed = false;
    const unsubscribe = window.greenlight.onMergeStatus((u) => {
      if (!live || u.projectId !== projectId) return;
      pushed = true;
      setStatus(u.status);
    });
    window.greenlight.mergeStatus(projectId).then(
      (s) => {
        // A push that arrived first is newer than this snapshot.
        if (live && !pushed) setStatus(s);
      },
      () => {
        // unknown: leave it as not running; the main process still refuses a second merge
      },
    );
    return () => {
      live = false;
      unsubscribe();
    };
  }, [projectId]);
  return status;
}

/**
 * Why merge buttons are disabled: set while any merge runs in this project (including one started in another view or
 * before a reload, so the merging worker's own button can't start a second one). Undefined = they can be used.
 */
export function mergeBlockedBy(status: MergeStatus): string | undefined {
  return status.running ? mergeRunningMessage(status.startedAt ?? new Date()) : undefined;
}
