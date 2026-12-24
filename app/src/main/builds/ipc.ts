import { join } from "node:path";
import { BuildChannels, type BuildInfo, type BuildStartOptions } from "@shared/release";
import { BuildExtraChannels } from "@shared/builds";
import type { EnginePack } from "../contracts";
import type { Project, Store } from "../store";
import { createBuildService, type BuildService } from "./service";
import { createRealCapturer } from "./screenshots";

/** The slice of `ipcMain` we use, so tests can pass a fake. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

function str(v: unknown, what: string): string {
  if (typeof v !== "string" || !v.trim()) throw new Error(`${what} must be a non-empty string`);
  return v;
}
function int(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new Error(`${what} must be a non-negative integer`);
  return v;
}

/** Only `runTests` (boolean) and `version` (string) are accepted. */
export function startOptions(v: unknown): BuildStartOptions {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw new Error("opts must be an object");
  const { runTests, version, ...rest } = v as Record<string, unknown>;
  if (Object.keys(rest).length) throw new Error(`Unknown build option: ${Object.keys(rest)[0]}`);
  if (runTests !== undefined && typeof runTests !== "boolean") throw new Error("opts.runTests must be a boolean");
  if (version !== undefined && typeof version !== "string") throw new Error("opts.version must be a string");
  return { ...(runTests !== undefined ? { runTests } : {}), ...(version !== undefined ? { version } : {}) };
}

/** Registers builds:* handlers. */
export function registerBuildsIpc(ipc: IpcMainLike, builds: BuildService): void {
  ipc.handle(BuildChannels.list, (_e, projectId: unknown) => builds.list(str(projectId, "projectId")));
  ipc.handle(BuildChannels.start, (_e, projectId: unknown, opts: unknown) => builds.start(str(projectId, "projectId"), startOptions(opts)));
  ipc.handle(BuildChannels.cancel, (_e, buildId: unknown) => builds.cancel(int(buildId, "buildId")));
  ipc.handle(BuildChannels.playLatest, (_e, projectId: unknown) => builds.playLatest(str(projectId, "projectId")));
  ipc.handle(BuildExtraChannels.screenshot, (_e, buildId: unknown, index: unknown) => builds.screenshot(int(buildId, "buildId"), int(index, "index")));
  ipc.handle(BuildExtraChannels.showInFolder, (_e, buildId: unknown) => builds.showInFolder(int(buildId, "buildId")));
  ipc.handle(BuildExtraChannels.play, (_e, buildId: unknown) => builds.play(int(buildId, "buildId")));
}

interface WindowLike {
  isDestroyed(): boolean;
  webContents: { send(channel: string, ...args: unknown[]): void };
}

/** Pushes build updates to every open window. Pass electron's BrowserWindow. */
export function windowsBuildSender(windows: { getAllWindows(): WindowLike[] }): (b: BuildInfo) => void {
  return (b) => {
    for (const w of windows.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(BuildChannels.update, b);
  };
}

/** App wiring, so main/index.ts needs one line. */
export function registerAppBuilds(
  ipc: IpcMainLike,
  store: Store,
  opts: {
    userData: string;
    integrationRoot: string;
    enginePackFor: (p: Project) => EnginePack | null;
    windows: { getAllWindows(): WindowLike[] };
    showItem: (path: string) => void;
  },
): BuildService {
  const service = createBuildService({
    store,
    enginePackFor: opts.enginePackFor,
    integrationRoot: opts.integrationRoot,
    buildsDir: join(opts.userData, "builds"),
    capturer: createRealCapturer(),
    emit: windowsBuildSender(opts.windows),
    showItem: opts.showItem,
  });
  registerBuildsIpc(ipc, service);
  return service;
}
