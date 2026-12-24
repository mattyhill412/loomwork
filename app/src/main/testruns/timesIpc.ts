// test-timings: the tests:times IPC (the Test times section). No electron import; main/index.ts passes the real ipcMain.
import { TestTimesChannels, type TestTimesApi } from "@shared/wave11";
import type { Store } from "../store";
import type { IpcMainLike } from "./ipc";
import { testTimes } from "./times";

export function createTestTimes(store: Store): TestTimesApi {
  return {
    async testTimes(projectId) {
      if (!store.projects.get(projectId)) throw new Error(`Project ${projectId} not found.`);
      return testTimes(store.db, projectId);
    },
  };
}

export function registerTestTimesIpc(ipc: IpcMainLike, api: TestTimesApi): void {
  ipc.handle(TestTimesChannels.get, (_e, p: unknown) => {
    if (typeof p !== "string" || !p.trim()) throw new Error("projectId must be a non-empty string");
    return api.testTimes(p);
  });
}

/** main/index.ts: one line. */
export function registerAppTestTimes(ipc: IpcMainLike, store: Store): void {
  registerTestTimesIpc(ipc, createTestTimes(store));
}
