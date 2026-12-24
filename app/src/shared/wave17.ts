// Wave 17 contract (cleanup and the asset viewer overhaul). Append-only. One section per task: add your types ONLY inside your own section.

// ---------- cleanup-perf ----------
/** What the status bar shows about a project's repo. One `git status`, unlike the Git view's full overview. */
export interface GitQuickStatus {
  isRepo: boolean;
  /** The checked-out branch, or null when detached (or not a repo). */
  branch: string | null;
  /** Anything uncommitted, new files included. */
  changed: boolean;
}

export interface GitStatusApi {
  gitStatus(projectId: string): Promise<GitQuickStatus>;
}

export const GitStatusChannels = {
  status: "gitview:status",
} as const;

// ---------- asset-coverage ----------
