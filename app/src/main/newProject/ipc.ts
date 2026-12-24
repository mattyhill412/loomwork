// newProject:* handlers and the newProject:update push. No electron import, so tests pass fakes.
import { NewProjectChannels, type NewProjectRequest, type NewProjectRun } from "@shared/wave12";
import type { NewProjectService } from "./service";

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}
interface WindowLike {
  isDestroyed(): boolean;
  webContents: { send(channel: string, payload: unknown): void };
}

const str = (v: unknown, what: string): string => {
  if (typeof v !== "string") throw new Error(`${what} must be a string`);
  return v;
};
const nonEmpty = (v: unknown, what: string): string => {
  const s = str(v, what);
  if (!s.trim()) throw new Error(`${what} must be a non-empty string`);
  return s;
};

function request(v: unknown): NewProjectRequest {
  if (!v || typeof v !== "object") throw new Error("The new project request is missing.");
  const r = v as Record<string, unknown>;
  const template = r["template"];
  if (template !== null && typeof template !== "string") throw new Error("template must be a string or null");
  const designDoc = r["designDoc"];
  if (designDoc !== undefined && typeof designDoc !== "string") throw new Error("designDoc must be a string");
  return {
    name: str(r["name"], "name"),
    location: str(r["location"], "location"),
    engine: nonEmpty(r["engine"], "engine"),
    editorVersion: str(r["editorVersion"], "editorVersion"),
    template: template as string | null,
    ...(designDoc !== undefined ? { designDoc } : {}),
  };
}

/** Registers the handlers and forwards every run change to every window. Returns an unsubscribe. */
export function registerNewProjectIpc(
  ipc: IpcMainLike,
  service: NewProjectService,
  windows: { getAllWindows(): WindowLike[] },
  pickFolder: (event: unknown, defaultPath: string) => Promise<string | null>,
): () => void {
  ipc.handle(NewProjectChannels.options, () => service.options());
  ipc.handle(NewProjectChannels.templates, (_e, version: unknown) => service.templates(nonEmpty(version, "editorVersion")));
  ipc.handle(NewProjectChannels.checkPath, (_e, location: unknown, name: unknown) => service.checkPath(str(location, "location"), str(name, "name")));
  ipc.handle(NewProjectChannels.pickLocation, async (e) => pickFolder(e, (await service.options()).defaultLocation));
  ipc.handle(NewProjectChannels.create, (_e, req: unknown) => service.create(request(req)));
  ipc.handle(NewProjectChannels.retry, (_e, id: unknown) => service.retry(nonEmpty(id, "runId")));
  ipc.handle(NewProjectChannels.deleteFolder, (_e, id: unknown) => service.deleteFolder(nonEmpty(id, "runId")));
  return service.onUpdate((run: NewProjectRun) => {
    for (const w of windows.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(NewProjectChannels.update, run);
  });
}
