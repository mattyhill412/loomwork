// workers:check, workers:stopStuck and workers:checkOpen. No electron import here, so it can be tested with fakes.
import { join } from "node:path";
import { WorkerCheckChannels, WorkerCheckOpenChannels } from "@shared/wave6";
import type { WorkerManager } from "../contracts";
import type { Store } from "../store";
import { killTree } from "../agents/exec";
import { git } from "../git";
import { processTrees } from "../agents/processTree";
import { processListerFor } from "./processes";
import { createWorkerCheck, type WorkerCheckService } from "./service";
import { scanWorktree } from "../workers/integrity"; // crash-scan

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

const workerIdOf = (v: unknown, channel: string): number => {
  if (typeof v !== "number" || !Number.isInteger(v)) throw new Error(`${channel} needs a worker id`);
  return v;
};

export function registerWorkerCheckIpc(ipc: IpcMainLike, service: WorkerCheckService): void {
  ipc.handle(WorkerCheckChannels.check, (_e, workerId) => service.check(workerIdOf(workerId, WorkerCheckChannels.check)));
  ipc.handle(WorkerCheckChannels.stopStuck, (_e, workerId, pid) => {
    if (typeof pid !== "number" || !Number.isInteger(pid)) throw new Error(`${WorkerCheckChannels.stopStuck} needs a process id`);
    return service.stopStuck(workerIdOf(workerId, WorkerCheckChannels.stopStuck), pid);
  });
  ipc.handle(WorkerCheckOpenChannels.open, (_e, workerId, target) => {
    if (target !== "log" && target !== "worktree") throw new Error(`${WorkerCheckOpenChannels.open} opens "log" or "worktree"`);
    return service.open(workerIdOf(workerId, WorkerCheckOpenChannels.open), target);
  });
}

/** The app's wiring: real git, the process list (PowerShell, or ps on a Mac), killTree and shell.openPath. */
export function registerAppWorkerCheck(
  ipc: IpcMainLike,
  store: Store,
  opts: { workers: Pick<WorkerManager, "get">; worktreeRoot: string; userData: string; openPath: (path: string) => Promise<string>; mergeStatus?: (projectId: string) => { running: boolean; workerId?: number; label?: string } },
): WorkerCheckService {
  const service = createWorkerCheck({
    getWorker: (id) => opts.workers.get(id),
    projectPath: (id) => store.projects.get(id)?.path,
    waveStatus: (projectId, n) => store.waves.get(projectId, n)?.status,
    worktreeRoot: opts.worktreeRoot,
    logsDir: join(opts.userData, "agent-logs"),
    git: (p) => git(p),
    listProcesses: processListerFor(process.platform),
    startedHere: (pid) => processTrees.owns(pid),
    killTree: (pid) => killTree(pid, () => process.kill(pid)),
    openPath: opts.openPath,
    ...(opts.mergeStatus ? { mergeStatus: opts.mergeStatus } : {}),
    scanDamage: (p) => scanWorktree(git(p)), // crash-scan
  });
  registerWorkerCheckIpc(ipc, service);
  return service;
}
