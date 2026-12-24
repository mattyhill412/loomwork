import type { ClaudeCommand } from "../agents/exec";
import { findClaude } from "../agents/findClaude";

export { createWorkerManager, WorkerRefusedError, SLUG_RE, workerPrompt, answerPrompt, briefMarkdown, APP_CLOSED } from "./manager";
export type { WorkerManagerDeps, WorkerManagerExt } from "./manager";
export { registerWorkerIpc, windowsSender, type IpcMainLike, type WebContentsSender } from "./ipc";
export { blockedSection, permissionDenials, denialQuestion, type PermissionDenial } from "./report";

/** Finds the user's installed `claude` when a worker starts. Throws if it isn't installed. */
export async function locateClaude(): Promise<ClaudeCommand> {
  const info = await findClaude();
  if (!info.found) throw new Error("Claude Code (claude) was not found. Install it and sign in, then try again.");
  return { path: info.path };
}
export { createWorkerDiscard, type WorkerDiscardDeps } from "./discard";
export { registerWorkerDiscardIpc } from "./ipc";
// resume-workers
export { createWorkerLimits, type WorkerLimitsService, type WorkerLimitsDeps } from "./limits";
export { registerResumeWorkersIpc } from "./ipc";
// history-resumes
export { registerHistoryResumesIpc, resumesFor } from "./ipc";
// crash-scan
export { registerCrashScanIpc } from "./ipc";
export { scanWorktree, scanCommitted, scanWorkingTree } from "./integrity";
// mem-gate
export { createWorkerMemory, type WorkerMemoryService, type WorkerMemoryDeps } from "./limits";
export { registerMemGateIpc } from "./ipc";
export { MemoryGate, type MemoryGateOptions } from "./memoryGate";
