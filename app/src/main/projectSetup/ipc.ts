import { ProjectSetupExtraChannels, SetupChannels, type ProjectSetupState } from "@shared/setup";
import type { ProjectSetupApi } from "./service";

/** The slice of `ipcMain` we use, so tests can pass a fake. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

function projectId(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) throw new Error("projectId must be a non-empty string");
  return v;
}

const STATUSES = new Set(["not-started", "skipped", "done"]);

function setupState(v: unknown): ProjectSetupState {
  const s = v as Partial<ProjectSetupState> | null;
  if (!s || typeof s !== "object") throw new Error("setup state must be an object");
  projectId(s.projectId);
  if (typeof s.status !== "string" || !STATUSES.has(s.status)) throw new Error("setup state has an unknown status");
  return s as ProjectSetupState;
}

/** Registers the per-project setup:* handlers (detect, get, save, test all) and the appended extras. */
export function registerProjectSetupIpc(ipc: IpcMainLike, api: ProjectSetupApi): void {
  ipc.handle(SetupChannels.projectDetect, (_e, id: unknown) => api.projectDetect(projectId(id)));
  ipc.handle(SetupChannels.projectSetupGet, (_e, id: unknown) => api.projectSetupGet(projectId(id)));
  ipc.handle(SetupChannels.projectSetupSave, (_e, s: unknown) => api.projectSetupSave(setupState(s)));
  ipc.handle(SetupChannels.projectTestAll, (_e, id: unknown) => api.projectTestAll(projectId(id)));
  ipc.handle(ProjectSetupExtraChannels.compileCheck, (_e, id: unknown) => api.projectCompileCheck(projectId(id)));
  ipc.handle(ProjectSetupExtraChannels.createDevBranch, (_e, id: unknown) => api.projectCreateDevBranch(projectId(id)));
}
