// quick:* and manualEdit:* IPC. No electron import here, so it can be tested with fakes; main/index.ts passes the real ipcMain.
import type { Project } from "@shared/ipc";
import { QuickChangeChannels, type ManualEdit, type QuickChangeRequest } from "@shared/wave7";
import { isTestLevel } from "@shared/wave9"; // test-speed
import { AssetCoverageChannels, type ShowModelsRequest } from "@shared/wave17"; // asset-coverage
import { AssetEditorChannels, type ModelEditRequest } from "@shared/wave17"; // asset-editor
import type { Commander } from "../commander";
import type { EnginePack } from "../contracts";
import { git } from "../git";
import type { Store } from "../store";
import type { WorkerManagerExt } from "../workers/manager";
import { createQuickChanges, type QuickChangeService } from "./service";

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

const id = (v: unknown): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new Error("workerId must be a non-negative integer");
  return v;
};
const str = (v: unknown, what: string): string => {
  if (typeof v !== "string" || !v.trim()) throw new Error(`${what} must be a non-empty string`);
  return v;
};

/** Registers the quick-change and manual-edit handlers. */
export function registerQuickIpc(ipc: IpcMainLike, api: QuickChangeService): void {
  const C = QuickChangeChannels;
  ipc.handle(C.launch, (_e, req: unknown) => {
    if (typeof req !== "object" || req === null) throw new Error("req must be an object");
    return api.quickChangeLaunch(req as QuickChangeRequest);
  });
  ipc.handle(AssetCoverageChannels.showModels, (_e, req: unknown) => {
    if (typeof req !== "object" || req === null) throw new Error("req must be an object");
    return api.assetsShowModels(req as ShowModelsRequest);
  });
  ipc.handle(AssetEditorChannels.edit, (_e, req: unknown) => {
    if (typeof req !== "object" || req === null) throw new Error("req must be an object");
    return api.assetsEditModel(req as ModelEditRequest);
  });
  ipc.handle(C.editStart, (_e, projectId: unknown, title: unknown) => api.manualEditStart(str(projectId, "projectId"), str(title, "title")));
  ipc.handle(C.editGet, (_e, w: unknown) => api.manualEditGet(id(w)));
  ipc.handle(C.editList, (_e, projectId: unknown) => api.manualEditList(str(projectId, "projectId")));
  ipc.handle(C.editRead, (_e, w: unknown, rel: unknown) => api.manualEditRead(id(w), rel as string));
  ipc.handle(C.editWrite, (_e, w: unknown, rel: unknown, text: unknown) => {
    if (typeof text !== "string") throw new Error("text must be a string");
    return api.manualEditWrite(id(w), rel as string, text);
  });
  ipc.handle(C.editRevert, (_e, w: unknown, rel: unknown) => api.manualEditRevert(id(w), rel as string));
  ipc.handle(C.editFinish, (_e, w: unknown, opts: unknown) => {
    const message = typeof opts === "object" && opts !== null ? (opts as { message?: unknown }).message : undefined;
    if (message !== undefined && typeof message !== "string") throw new Error("opts.message must be a string");
    // test-speed: an optional testing level for the integration test-merge.
    const testLevel = typeof opts === "object" && opts !== null ? (opts as { testLevel?: unknown }).testLevel : undefined;
    if (testLevel !== undefined && !isTestLevel(testLevel)) throw new Error("opts.testLevel must be full, quick or minimal");
    return api.manualEditFinish(id(w), { ...(message === undefined ? {} : { message }), ...(testLevel === undefined ? {} : { testLevel }) });
  });
  ipc.handle(C.editDiscard, (_e, w: unknown) => api.manualEditDiscard(id(w)));
}

interface WindowLike {
  isDestroyed(): boolean;
  webContents: { send(channel: string, ...args: unknown[]): void };
}

/** Pushes manual edit updates to every open window. Pass electron's BrowserWindow. */
export function windowsEditSender(windows: { getAllWindows(): WindowLike[] }): (e: ManualEdit) => void {
  return (e) => {
    for (const w of windows.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(QuickChangeChannels.editUpdate, e);
  };
}

/** One-liner for main/index.ts. */
export function registerAppQuick(
  ipc: IpcMainLike,
  store: Store,
  opts: {
    workers: WorkerManagerExt;
    commander: Pick<Commander, "commanderIntegrate">;
    enginePackFor: (p: Project) => EnginePack | null;
    windows: { getAllWindows(): WindowLike[] };
  },
): QuickChangeService {
  const api = createQuickChanges({
    store,
    workers: opts.workers,
    integrate: (workerId, o, hooks) => opts.commander.commanderIntegrate(workerId, o, hooks),
    enginePackFor: opts.enginePackFor,
    git: (p) => git(p),
    emit: windowsEditSender(opts.windows),
  });
  registerQuickIpc(ipc, api);
  return api;
}
