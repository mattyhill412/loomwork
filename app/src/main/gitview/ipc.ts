import { GitViewChannels, type GitViewApi } from "@shared/release";
import { GitStatusChannels, type GitStatusApi } from "@shared/wave17";

/** The slice of `ipcMain` we use, so tests can pass a fake. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

function projectId(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) throw new Error("projectId must be a non-empty string");
  return v;
}

/** Registers gitview:overview, gitview:fetch and gitview:status. */
export function registerGitViewIpc(ipc: IpcMainLike, api: GitViewApi & GitStatusApi): void {
  ipc.handle(GitStatusChannels.status, (_e, id: unknown) => api.gitStatus(projectId(id)));
  ipc.handle(GitViewChannels.overview, (_e, id: unknown) => api.gitOverview(projectId(id)));
  ipc.handle(GitViewChannels.fetch, (_e, id: unknown) => api.gitFetch(projectId(id)));
}
