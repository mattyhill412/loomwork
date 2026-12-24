// Git view extras (Wave 6, task: git-extras): the files a commit changed, and the paths Release ignores.
import type { GitCommitDetail, GitExtrasApi } from "@shared/wave6";
import { GitExtrasChannels } from "@shared/wave6";
import { git, type GitClient } from "../git";
import { ignoredPathsRepo } from "../release/ignored";
import type { Store } from "../store";
import type { IpcMainLike } from "./ipc";
import { parseNameStatus } from "./parse";
import { PRODUCT_NAME } from "@shared/wave14";

export const SHA = /^[0-9a-f]{4,40}$/i;

export interface GitExtrasDeps {
  getProject(id: string): { path: string } | null | undefined;
  git(path: string): GitClient;
  store: Pick<Store, "settings">;
}

export function createGitExtras(deps: GitExtrasDeps): GitExtrasApi {
  function client(projectId: string): GitClient {
    const p = deps.getProject(projectId);
    if (!p) throw new Error(`That project isn't in ${PRODUCT_NAME} any more`);
    return deps.git(p.path);
  }
  const ignored = ignoredPathsRepo(deps.store);

  return {
    async gitShow(projectId, sha): Promise<GitCommitDetail> {
      if (typeof sha !== "string" || !SHA.test(sha)) throw new Error("That isn't a commit id.");
      const g = client(projectId);
      // `^{commit}` plus the sha check means nothing here can be read as an option or a range.
      const r = await g.exec(["rev-list", "--parents", "-n1", `${sha}^{commit}`, "--"]);
      if (r.code !== 0) throw new Error("Couldn't find that commit.");
      const line = r.stdout.trim();
      const [full, firstParent] = line.split(/\s+/);
      if (!full) throw new Error("Couldn't find that commit.");
      const out = firstParent
        ? await g.run(["diff", "--name-status", "-M", "-z", "--no-color", firstParent, full, "--"])
        : await g.run(["diff-tree", "--root", "-r", "--name-status", "-M", "-z", "--no-commit-id", "--no-color", full, "--"]);
      return { sha: full, files: parseNameStatus(out) };
    },
    async releaseIgnoredPaths(projectId) {
      return ignored.get(projectId);
    },
    async releaseSetIgnoredPaths(projectId, paths) {
      return ignored.set(projectId, paths);
    },
  };
}

function projectId(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) throw new Error("projectId must be a non-empty string");
  return v;
}

/** Registers gitview:show, release:ignoredPaths and release:setIgnoredPaths. */
export function registerGitExtrasIpc(ipc: IpcMainLike, api: GitExtrasApi): void {
  ipc.handle(GitExtrasChannels.show, (_e, id: unknown, sha: unknown) => api.gitShow(projectId(id), sha as string));
  ipc.handle(GitExtrasChannels.ignoredPaths, (_e, id: unknown) => api.releaseIgnoredPaths(projectId(id)));
  ipc.handle(GitExtrasChannels.setIgnoredPaths, (_e, id: unknown, paths: unknown) => api.releaseSetIgnoredPaths(projectId(id), paths as string[]));
}

/** One-liner for main/index.ts. */
export function registerAppGitExtras(ipc: IpcMainLike, store: Store): void {
  registerGitExtrasIpc(ipc, createGitExtras({ getProject: (id) => store.projects.get(id), git: (p) => git(p), store }));
}
