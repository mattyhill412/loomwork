// Code view (Wave 6, task: code-view): read-only file tree, file contents, and plain-English explanations.
import { join } from "node:path";
import { CodeChannels, type CodeApi } from "@shared/wave6";
import type { AgentRegistry } from "../agents/registry";
import type { Store } from "../store";
import { locateClaude } from "../workers";
import { createCodeService } from "./service";

export { createCodeService, explainErrorMessage, type CodeService, type CodeServiceDeps } from "./service";
export * from "./explain";
export * from "./file";
export * from "./tree";

export interface IpcMainLike {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
}

function projectId(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) throw new Error("projectId must be a non-empty string");
  return v;
}

/** Registers code:tree, code:file and code:explain. */
export function registerCodeIpc(ipc: IpcMainLike, api: CodeApi): void {
  ipc.handle(CodeChannels.tree, (_e, id: unknown) => api.codeTree(projectId(id)));
  ipc.handle(CodeChannels.file, (_e, id: unknown, rel: unknown) => api.codeFile(projectId(id), rel as string));
  ipc.handle(CodeChannels.explain, (_e, id: unknown, rel: unknown) => api.codeExplain(projectId(id), rel as string));
}

/** One-liner for main/index.ts. */
export function registerAppCode(ipc: IpcMainLike, store: Store, opts: { userData: string; registry: AgentRegistry }): void {
  registerCodeIpc(
    ipc,
    createCodeService({
      getProject: (id) => store.projects.get(id),
      registry: opts.registry,
      claude: locateClaude,
      cacheDir: join(opts.userData, "code-explain"),
      logsDir: join(opts.userData, "agent-logs"),
    }),
  );
}
