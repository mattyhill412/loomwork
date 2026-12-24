import { homedir } from "node:os";
import { Channels, PolishChannels, type Project, type WorktreeRootInfo } from "@shared/ipc";
import { isDir, resolveWorktreeRoot } from "../paths/worktreeRoot";
import { detectProject } from "./detect";
import type { Store } from "./index";

/** The slice of `ipcMain` we use, so tests can pass a fake. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

function requireString(value: unknown, what: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${what} must be a non-empty string`);
  return value;
}

/** What the worker-folder info needs from the machine; tests pass fakes. */
export interface StoreIpcDeps {
  homedir(): string;
  isDir(path: string): boolean;
}

const defaultDeps: StoreIpcDeps = { homedir, isDir };

/** Registers the projects:* and settings:* handlers. */
export function registerStoreIpc(store: Store, ipc: IpcMainLike, deps: StoreIpcDeps = defaultDeps): void {
  ipc.handle(Channels.projectsList, (): Project[] => store.projects.list());

  ipc.handle(Channels.projectsAdd, async (_e, path: unknown): Promise<Project> => {
    const detected = await detectProject(requireString(path, "path"));
    return store.projects.create(detected); // throws DuplicateProjectError for a folder already added
  });

  ipc.handle(Channels.projectsRemove, (_e, id: unknown): boolean => store.projects.remove(requireString(id, "id")));

  ipc.handle(Channels.projectsTouch, (_e, id: unknown): Project => store.projects.touch(requireString(id, "id")));

  ipc.handle(Channels.settingsGet, (_e, key: unknown): unknown => store.settings.get(requireString(key, "key")));

  ipc.handle(Channels.settingsSet, (_e, key: unknown, value: unknown): void =>
    store.settings.set(requireString(key, "key"), value),
  );

  ipc.handle(PolishChannels.projectsRename, (_e, id: unknown, name: unknown): Project =>
    store.projects.update(requireString(id, "id"), { name: requireString(name, "name").trim() }),
  );

  ipc.handle(PolishChannels.worktreeRootInfo, (): WorktreeRootInfo => {
    const setting = store.settings.get("worktreeRoot");
    const base = { homedir: deps.homedir(), isDir: (p: string) => deps.isDir(p) };
    const defaultPath = resolveWorktreeRoot({ ...base, setting: null });
    const isDefault = !(typeof setting === "string" && setting.trim());
    return { current: isDefault ? defaultPath : resolveWorktreeRoot({ ...base, setting }), isDefault, defaultPath };
  });
}
