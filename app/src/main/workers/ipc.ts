// workers:* IPC. No electron import here, so it can be tested with fakes; main/index.ts passes the real ipcMain.
import { WaveChannels, type WorkerView } from "@shared/wave";
import type { WorkerManager } from "../contracts";

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

/** Sends a push message to the renderer(s). */
export type WebContentsSender = (channel: string, payload: WorkerView) => void;

interface WindowLike {
  isDestroyed(): boolean;
  webContents: { send(channel: string, ...args: unknown[]): void };
}

/** A sender that pushes to every open window. Pass electron's BrowserWindow. */
export function windowsSender(windows: { getAllWindows(): WindowLike[] }): WebContentsSender {
  return (channel, payload) => {
    for (const w of windows.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, payload);
  };
}

/** Registers workers:list and workers:answer, and pushes every worker change on workers:update. Returns the unsubscribe. */
export function registerWorkerIpc(manager: WorkerManager, ipc: IpcMainLike, send: WebContentsSender): () => void {
  ipc.handle(WaveChannels.workersList, (_e, projectId) => {
    if (typeof projectId !== "string" || !projectId) throw new Error("workers:list needs a project id");
    return manager.list(projectId);
  });
  ipc.handle(WaveChannels.workersAnswer, (_e, workerId, answer) => {
    if (typeof workerId !== "number" || !Number.isInteger(workerId)) throw new Error("workers:answer needs a worker id");
    if (typeof answer !== "string") throw new Error("workers:answer needs an answer");
    return manager.answer(workerId, answer);
  });
  return manager.onUpdate((w) => send(WaveChannels.workerUpdate, w));
}

// worker-lifecycle: workers:discard (throw a worker's work away for good).
import { WorkerLifecycleChannels } from "@shared/wave9";

export function registerWorkerDiscardIpc(ipc: IpcMainLike, discard: (workerId: number) => Promise<WorkerView>): void {
  ipc.handle(WorkerLifecycleChannels.discard, (_e, workerId) => {
    if (typeof workerId !== "number" || !Number.isInteger(workerId)) throw new Error("workers:discard needs a worker id");
    return discard(workerId);
  });
}

// resume-workers: workers:resume / resumable / interrupted / resumeAll / dismissInterrupted / resumes, and the
// Workers limits in Settings (workers:limits / setLimits / use).
import { ResumeWorkersChannels, type WorkerLimits } from "@shared/wave9";
import type { WorkerManagerExt } from "./manager";
import type { WorkerLimitsService } from "./limits";

type ResumeManager = Pick<WorkerManagerExt, "resume" | "resumable" | "interrupted" | "resumeAll" | "dismissInterrupted" | "resumes">;

export function registerResumeWorkersIpc(ipc: IpcMainLike, manager: ResumeManager, limits: WorkerLimitsService): void {
  const workerId = (v: unknown, ch: string): number => {
    if (typeof v !== "number" || !Number.isInteger(v)) throw new Error(`${ch} needs a worker id`);
    return v;
  };
  const projectId = (v: unknown, ch: string): string => {
    if (typeof v !== "string" || !v) throw new Error(`${ch} needs a project id`);
    return v;
  };
  const C = ResumeWorkersChannels;
  ipc.handle(C.resume, (_e, id, note) => manager.resume(workerId(id, C.resume), typeof note === "string" ? note : undefined));
  ipc.handle(C.resumable, (_e, p) => manager.resumable(projectId(p, C.resumable)));
  ipc.handle(C.interrupted, (_e, p) => manager.interrupted(projectId(p, C.interrupted)));
  ipc.handle(C.resumeAll, (_e, p) => manager.resumeAll(projectId(p, C.resumeAll)));
  ipc.handle(C.dismissInterrupted, (_e, p) => manager.dismissInterrupted(projectId(p, C.dismissInterrupted)));
  ipc.handle(C.resumes, (_e, id) => manager.resumes(workerId(id, C.resumes)));
  ipc.handle(C.limitsGet, () => limits.get());
  ipc.handle(C.limitsSet, (_e, p) => {
    if (typeof p !== "object" || p === null) throw new Error(`${C.limitsSet} needs the limits`);
    return limits.set(p as Partial<WorkerLimits>);
  });
  ipc.handle(C.use, () => limits.use());
}

// history-resumes: workers:resumesFor, one batched read of many workers' resumes for the History view.
import { HistoryResumesChannels, RESUMES_FOR_MAX, type WorkerResumesMap } from "@shared/wave10";
import type { WorkerResumeRecord } from "@shared/wave9";

/** Each listed worker's resumes, keeping only the ids that have records (duplicates and bad ids are skipped). */
export function resumesFor(workerIds: readonly number[], resumes: (workerId: number) => WorkerResumeRecord[]): WorkerResumesMap {
  const out: WorkerResumesMap = {};
  for (const id of new Set(workerIds)) {
    if (!Number.isInteger(id)) continue;
    const r = resumes(id);
    if (r.length) out[id] = r;
  }
  return out;
}

export function registerHistoryResumesIpc(ipc: IpcMainLike, manager: Pick<WorkerManagerExt, "resumes">): void {
  const ch = HistoryResumesChannels.resumesFor;
  ipc.handle(ch, (_e, ids) => {
    if (!Array.isArray(ids) || ids.some((v) => typeof v !== "number" || !Number.isInteger(v))) throw new Error(`${ch} needs a list of worker ids`);
    if (ids.length > RESUMES_FOR_MAX) throw new Error(`${ch} takes at most ${RESUMES_FOR_MAX} worker ids`);
    return resumesFor(ids as number[], (id) => manager.resumes(id));
  });
}

// crash-scan: workers:integrity, the files a crash damaged in a worker's folder or on its branch.
import { CrashScanChannels } from "@shared/wave11";

export function registerCrashScanIpc(ipc: IpcMainLike, manager: Pick<WorkerManagerExt, "integrity">): void {
  const ch = CrashScanChannels.integrity;
  ipc.handle(ch, (_e, id) => {
    if (typeof id !== "number" || !Number.isInteger(id)) throw new Error(`${ch} needs a worker id`);
    return manager.integrity(id);
  });
}

// mem-gate: workers:memory / setMemory, the "Free memory needed to start a worker" setting and free memory now.
import { MemGateChannels } from "@shared/wave13";
import type { WorkerMemoryService } from "./limits";

export function registerMemGateIpc(ipc: IpcMainLike, memory: WorkerMemoryService): void {
  ipc.handle(MemGateChannels.get, () => memory.get());
  ipc.handle(MemGateChannels.set, (_e, gb) => {
    if (typeof gb !== "number" || !Number.isFinite(gb)) throw new Error(`${MemGateChannels.set} needs a number of GB`);
    return memory.set(gb);
  });
}
