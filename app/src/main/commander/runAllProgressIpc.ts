// run-all-progress: testing:runAllProgressGet (current state on mount) and the testing:runAllProgress push.
// No electron import, so it can be tested with fakes; main/index.ts passes the real ipcMain and BrowserWindow.
import { RunAllProgressChannels, type RunAllProgress } from "@shared/wave10";
import type { Commander } from "./commander";

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}
interface WindowLike {
  isDestroyed(): boolean;
  webContents: { send(channel: string, payload: unknown): void };
}

/** Registers the get handler and forwards every progress change to every window. Returns an unsubscribe. */
export function registerRunAllProgressIpc(
  ipc: IpcMainLike,
  commander: Pick<Commander, "runAllProgress" | "onRunAllProgress">,
  windows: { getAllWindows(): WindowLike[] },
): () => void {
  ipc.handle(RunAllProgressChannels.get, (_e, projectId: unknown) => {
    if (typeof projectId !== "string" || !projectId.trim()) throw new Error("projectId must be a non-empty string");
    return commander.runAllProgress(projectId);
  });
  return commander.onRunAllProgress((p: RunAllProgress) => {
    for (const w of windows.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(RunAllProgressChannels.update, p);
  });
}
