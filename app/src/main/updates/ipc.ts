// updates:* IPC. No electron import, so it can be tested with fakes; main/index.ts passes the real pieces.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { UpdatesChannels, type UpdateState } from "@shared/wave9";
import { GitClient } from "../git";
import type { Store } from "../store";
import { repoUrlFrom, type GitRunner } from "./check";
import { createUpdateService, type UpdateService } from "./service";
import { UpdateDownloadChannels } from "@shared/wave12";
import { createUpdateDownloader, type UpdateDownloader } from "./download";
import { locateGh } from "../github/gh";

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

interface WindowLike {
  isDestroyed(): boolean;
  webContents: { send(channel: string, ...args: unknown[]): void };
}

export function registerUpdatesIpc(ipc: IpcMainLike, api: UpdateService): void {
  ipc.handle(UpdatesChannels.state, () => api.state());
  ipc.handle(UpdatesChannels.check, () => api.check());
  ipc.handle(UpdatesChannels.dismiss, (_e, tag: unknown) => api.dismiss(String(tag)));
  ipc.handle(UpdatesChannels.openRelease, () => api.openRelease());
}

/** Runs git through the shared git client in `cwd` (any existing folder; ls-remote with a URL needs no repo). */
export function gitRunner(cwd: string): GitRunner {
  return (args, env) => new GitClient(cwd, { env }).exec(args);
}

function readPackageJson(appPath: string): unknown {
  try {
    return JSON.parse(readFileSync(join(appPath, "package.json"), "utf8"));
  } catch {
    return null;
  }
}

/** One-liner for main/index.ts. Off under the smoke profile (GREENLIGHT_SMOKE=1): no check ever runs. */
export function registerAppUpdates(
  ipc: IpcMainLike,
  store: Pick<Store, "settings">,
  opts: {
    version: string;
    appPath: string;
    cwd: string;
    windows: { getAllWindows(): WindowLike[] };
    openExternal: (url: string) => Promise<void>;
    env?: NodeJS.ProcessEnv;
    run?: GitRunner;
  },
): UpdateService {
  const env = opts.env ?? process.env;
  const api = createUpdateService({
    currentVersion: opts.version,
    repoUrl: repoUrlFrom(readPackageJson(opts.appPath)),
    run: opts.run ?? gitRunner(opts.cwd),
    settings: store.settings,
    enabled: env["GREENLIGHT_SMOKE"] !== "1",
    openExternal: opts.openExternal,
    emit: (s: UpdateState) => {
      for (const w of opts.windows.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(UpdatesChannels.stateUpdate, s);
    },
  });
  registerUpdatesIpc(ipc, api);
  api.start();
  return api;
}

// ---------- update-download ----------

export function registerUpdateDownloadIpc(ipc: IpcMainLike, api: UpdateDownloader): void {
  ipc.handle(UpdateDownloadChannels.state, () => api.state());
  ipc.handle(UpdateDownloadChannels.download, () => api.download());
  ipc.handle(UpdateDownloadChannels.installCheck, () => api.installCheck());
  ipc.handle(UpdateDownloadChannels.install, () => api.install());
  ipc.handle(UpdateDownloadChannels.showDownloaded, () => api.showDownloaded());
}

/** Workers whose agent is queued or running (agent ids are `worker-<id>`). */
export function countRunningWorkers(registry: { list(): Array<{ id: string; status: string }> }): number {
  return registry.list().filter((a) => a.id.startsWith("worker-") && (a.status === "running" || a.status === "queued")).length;
}

/** One-liner for main/index.ts. Off under the smoke profile (GREENLIGHT_SMOKE=1): nothing is ever downloaded. */
export function registerAppUpdateDownload(
  ipc: IpcMainLike,
  updates: Pick<UpdateService, "state">,
  opts: {
    appPath: string;
    tempDir: string;
    windows: { getAllWindows(): WindowLike[] };
    openExternal: (url: string) => Promise<void>;
    showItem: (path: string) => void;
    quit: () => void;
    platform?: string;
    /** Opens the downloaded .dmg on a Mac. Default: Electron's shell.openPath. */
    openPath?: (path: string) => Promise<string>;
    registry: { list(): Array<{ id: string; status: string }> };
    env?: NodeJS.ProcessEnv;
  },
): UpdateDownloader {
  const env = opts.env ?? process.env;
  const api = createUpdateDownloader({
    latest: () => updates.state(),
    repoUrl: repoUrlFrom(readPackageJson(opts.appPath)),
    dir: join(opts.tempDir, "greenlight-updates"),
    findGh: () => locateGh(),
    openExternal: opts.openExternal,
    showItem: opts.showItem,
    quit: opts.quit,
    platform: opts.platform ?? process.platform,
    openPath: opts.openPath ?? (async (p) => (await import("electron")).shell.openPath(p)),
    runningWorkers: () => countRunningWorkers(opts.registry),
    enabled: env["GREENLIGHT_SMOKE"] !== "1",
    emit: (s) => {
      for (const w of opts.windows.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(UpdateDownloadChannels.update, s);
    },
  });
  registerUpdateDownloadIpc(ipc, api);
  return api;
}
