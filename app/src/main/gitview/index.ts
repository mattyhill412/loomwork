// Git view (Wave 5, task: git-view): a read-only overview of a project's repo.
import { git } from "../git";
import type { Store } from "../store";
import { createGitView } from "./service";
import { registerGitViewIpc, type IpcMainLike } from "./ipc";

export { createGitView, classifyFetchError, GitFetchError } from "./service";
export type { GitViewDeps } from "./service";
export { registerGitViewIpc } from "./ipc";
export * from "./parse";

/** One-liner for main/index.ts. */
export function registerAppGitView(ipc: IpcMainLike, store: Store): void {
  registerGitViewIpc(ipc, createGitView({ getProject: (id) => store.projects.get(id), git: (p) => git(p) }));
}
export { createGitExtras, registerAppGitExtras, registerGitExtrasIpc, type GitExtrasDeps } from "./extras";
