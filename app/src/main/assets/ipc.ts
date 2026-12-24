import { join } from "node:path";
import { AssetsChannels, AssetsExportChannels, type AssetExportUpdate } from "@shared/wave6";
import { AssetChangeChannels } from "@shared/wave7";
import { AssetCoverageChannels } from "@shared/wave17";
import type { EnginePack } from "../contracts";
import type { Project, Store } from "../store";
import { createAssetsService, type AssetsService } from "./service";

/** The slice of `ipcMain` we use, so tests can pass a fake. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

function str(v: unknown, what: string): string {
  if (typeof v !== "string" || !v.trim()) throw new Error(`${what} must be a non-empty string`);
  return v;
}

/** Registers assets:* handlers. */
export function registerAssetsIpc(ipc: IpcMainLike, assets: AssetsService): void {
  ipc.handle(AssetsChannels.index, (_e, projectId: unknown) => assets.index(str(projectId, "projectId")));
  ipc.handle(AssetsChannels.file, (_e, projectId: unknown, relPath: unknown) => assets.file(str(projectId, "projectId"), str(relPath, "relPath")));
  ipc.handle(AssetsExportChannels.export, (_e, projectId: unknown) => assets.export(str(projectId, "projectId")));
  ipc.handle(AssetChangeChannels.preview, (_e, projectId: unknown, workerId: unknown, assetPath: unknown) => {
    if (typeof workerId !== "number" || !Number.isInteger(workerId)) throw new Error("workerId must be an integer");
    return assets.previewChange(str(projectId, "projectId"), workerId, str(assetPath, "assetPath"));
  });
  ipc.handle(AssetCoverageChannels.coverage, (_e, projectId: unknown) => assets.coverage(str(projectId, "projectId")));
}

interface WindowLike {
  isDestroyed(): boolean;
  webContents: { send(channel: string, ...args: unknown[]): void };
}

/** Pushes export updates to every open window. Pass electron's BrowserWindow. */
export function windowsAssetsSender(windows: { getAllWindows(): WindowLike[] }): (u: AssetExportUpdate) => void {
  return (u) => {
    for (const w of windows.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(AssetsExportChannels.update, u);
  };
}

/** App wiring, so main/index.ts needs one line. */
export function registerAppAssets(
  ipc: IpcMainLike,
  store: Store,
  opts: { userData: string; worktreeRoot: string; enginePackFor: (p: Project) => EnginePack | null; windows: { getAllWindows(): WindowLike[] } },
): AssetsService {
  const service = createAssetsService({
    store,
    enginePackFor: opts.enginePackFor,
    worktreeRoot: opts.worktreeRoot,
    assetsDir: join(opts.userData, "assets"),
    emit: windowsAssetsSender(opts.windows),
  });
  registerAssetsIpc(ipc, service);
  return service;
}
