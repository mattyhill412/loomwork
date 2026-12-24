// test-speed: tests:* IPC (default level, level choice, recorded runs, safety net, "Run all tests on dev", Tests card).
// No electron import here, so it can be tested with fakes; main/index.ts passes the real ipcMain.
import { defaultTestLevelKey, isTestLevel, TestSpeedChannels as C, type TestSpeedApi } from "@shared/wave9";
import type { Commander } from "../commander";
import type { Store } from "../store";
import { testRunsRepo } from "./repo";

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

/** The main-process side of TestSpeedApi. */
export function createTestSpeed(store: Store, commander: Pick<Commander, "testLevelChoice" | "runAllTestsOnDev">): TestSpeedApi {
  const repo = testRunsRepo(store.db);
  const project = (id: string): string => {
    if (!store.projects.get(id)) throw new Error(`Project ${id} not found.`);
    return id;
  };
  return {
    async testDefaultLevel(projectId) {
      const v = store.settings.get<string>(defaultTestLevelKey(project(projectId)));
      return isTestLevel(v) ? v : "full";
    },
    async testSetDefaultLevel(projectId, level) {
      if (!isTestLevel(level)) throw new Error("level must be full, quick or minimal");
      store.settings.set(defaultTestLevelKey(project(projectId)), level);
      return level;
    },
    async testLevelChoice(projectId, workerId) {
      return commander.testLevelChoice(project(projectId), workerId);
    },
    async testRuns(projectId, limit) {
      return repo.list(project(projectId), limit ?? 100);
    },
    async testSafetyNet(projectId) {
      return repo.safetyNet(project(projectId));
    },
    testRunAllOnDev(projectId) {
      return commander.runAllTestsOnDev(project(projectId));
    },
    async testCreep(projectId) {
      const id = project(projectId);
      const runs = repo.fullRuns(id).map((r) => ({ finishedAt: r.finishedAt, durationMs: r.durationMs, editMs: r.editMs, playMs: r.playMs }));
      return { runs, slowest: repo.lastFullSlowest(id) };
    },
  };
}

const str = (v: unknown, what: string): string => {
  if (typeof v !== "string" || !v.trim()) throw new Error(`${what} must be a non-empty string`);
  return v;
};
const optInt = (v: unknown, what: string): number | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new Error(`${what} must be a non-negative integer`);
  return v;
};

export function registerTestSpeedIpc(ipc: IpcMainLike, api: TestSpeedApi): void {
  ipc.handle(C.defaultGet, (_e, p: unknown) => api.testDefaultLevel(str(p, "projectId")));
  ipc.handle(C.defaultSet, (_e, p: unknown, level: unknown) => {
    if (!isTestLevel(level)) throw new Error("level must be full, quick or minimal");
    return api.testSetDefaultLevel(str(p, "projectId"), level);
  });
  ipc.handle(C.choice, (_e, p: unknown, w: unknown) => api.testLevelChoice(str(p, "projectId"), optInt(w, "workerId")));
  ipc.handle(C.runs, (_e, p: unknown, limit: unknown) => api.testRuns(str(p, "projectId"), optInt(limit, "limit")));
  ipc.handle(C.safetyNet, (_e, p: unknown) => api.testSafetyNet(str(p, "projectId")));
  ipc.handle(C.runAllOnDev, (_e, p: unknown) => api.testRunAllOnDev(str(p, "projectId")));
  ipc.handle(C.creep, (_e, p: unknown) => api.testCreep(str(p, "projectId")));
}

/** main/index.ts: one line. */
export function registerAppTestSpeed(ipc: IpcMainLike, store: Store, commander: Pick<Commander, "testLevelChoice" | "runAllTestsOnDev">): void {
  registerTestSpeedIpc(ipc, createTestSpeed(store, commander));
}
