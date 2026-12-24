// The engine's agent rules in the game project's CLAUDE.md: report whether they're there (contextStatus) and
// write them (contextInstall). Never commits: the game repo is the user's.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ContextChannels, type ContextApi, type ContextStatus } from "@shared/wave";
import type { EnginePack } from "../contracts";
import { contextStatusOf } from "../engines/unity/context";
import { PRODUCT_NAME } from "@shared/wave14";

export interface ContextProject {
  path: string;
  engine: string;
}

export interface ContextDeps {
  /** The project with this id, or undefined. */
  getProject(id: string): ContextProject | null | undefined;
  enginePackFor(p: ContextProject): EnginePack | null;
}

export function createContext(deps: ContextDeps): ContextApi {
  const project = (id: string): ContextProject => {
    const p = deps.getProject(id);
    if (!p) throw new Error(`There's no project with id ${id}.`);
    return p;
  };
  return {
    async contextStatus(projectId) {
      const p = project(projectId);
      const file = join(p.path, "CLAUDE.md");
      const pack = deps.enginePackFor(p);
      if (!pack) return { supported: false, installed: false, upToDate: false, file } satisfies ContextStatus;
      const text = existsSync(file) ? await readFile(file, "utf8") : null;
      return { supported: true, ...contextStatusOf(text, pack.contextMarkdown()), file };
    },
    async contextInstall(projectId) {
      const p = project(projectId);
      const pack = deps.enginePackFor(p);
      if (!pack) throw new Error(`${PRODUCT_NAME} has no agent rules for this project's engine yet.`);
      return pack.installContext(p.path);
    },
  };
}

/** The slice of `ipcMain` we use, so tests can pass a fake. */
export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

function projectId(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) throw new Error("projectId must be a non-empty string");
  return v;
}

/** Registers context:status and context:install. */
export function registerContextIpc(ipc: IpcMainLike, api: ContextApi): void {
  ipc.handle(ContextChannels.status, (_e, id: unknown) => api.contextStatus(projectId(id)));
  ipc.handle(ContextChannels.install, (_e, id: unknown) => api.contextInstall(projectId(id)));
}
