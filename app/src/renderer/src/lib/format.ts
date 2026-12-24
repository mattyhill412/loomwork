import type { Project } from "@shared/ipc";
import type { Bump, WorkerState } from "@shared/wave";
import { PRODUCT_NAME } from "@shared/wave14";

export type Tone = "ok" | "warn" | "bad" | "info" | "idle";

/** Turns an IPC rejection into one plain-English sentence for the UI. */
export function plainError(err: unknown): string {
  let msg = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  // Electron wraps main-process errors: "Error invoking remote method 'x:y': Error: real message".
  msg = msg.replace(/^Error invoking remote method '[^']*':\s*/, "").replace(/^\w*Error:\s*/, "");
  if (/No handler registered for/i.test(msg)) return `This part of ${PRODUCT_NAME} isn't available in this build yet.`;
  msg = msg.trim();
  if (!msg) return "Something went wrong. Please try again.";
  return /[.!?]$/.test(msg) ? msg : `${msg}.`;
}

export function engineLabel(p: Pick<Project, "engine" | "engineVersion">): string {
  if (p.engine === "unity") return p.engineVersion ? `Unity ${p.engineVersion}` : "Unity";
  return "Unknown engine";
}

/** "Nov 20, 2026", or "Never" for null. */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function formatCost(usd: number | undefined): string | null {
  if (usd === undefined || !Number.isFinite(usd)) return null;
  return `$${usd.toFixed(2)}`;
}

export const WORKER_STATE: Record<WorkerState, { text: string; tone: Tone }> = {
  queued: { text: "Queued", tone: "idle" },
  starting: { text: "Starting", tone: "info" },
  running: { text: "Working", tone: "info" },
  blocked: { text: "Needs you", tone: "warn" },
  done: { text: "Ready to merge", tone: "ok" },
  failed: { text: "Failed", tone: "bad" },
  merged: { text: "Merged", tone: "ok" },
  removed: { text: "Removed", tone: "idle" },
  editing: { text: "Editing", tone: "info" },
  compiling: { text: "Compiling", tone: "info" },
  "compile-failed": { text: "Doesn't compile", tone: "bad" },
  testing: { text: "Testing", tone: "info" },
  "test-failed": { text: "Not merged", tone: "warn" },
  discarded: { text: "Discarded", tone: "idle" },
  unfinished: { text: "Not committed", tone: "warn" },
};

export const BUMP_LABEL: Record<Bump, string> = { major: "Major", minor: "Minor", patch: "Patch", letter: "Letter" };

// merge-status: a finished worker can't merge while another merge holds the project's lock.
/** The short label shown instead of "Ready to merge" while a merge runs in the project. */
export const MERGE_UNDERWAY = "Merge underway";

/**
 * A worker's state chip, aware of the project's merge: the worker being merged reads "Merging", other finished
 * workers read "Merge underway" until it ends, then "Ready to merge" again.
 */
export function workerStateChip(
  w: { id: number; state: WorkerState },
  merge: { running: boolean; workerId?: number } | null | undefined,
): { text: string; tone: Tone } {
  if (w.state === "done" && merge?.running) {
    return merge.workerId === w.id ? { text: "Merging", tone: "info" } : { text: MERGE_UNDERWAY, tone: "warn" };
  }
  return WORKER_STATE[w.state];
}
