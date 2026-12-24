// github-repo-share: githubRepo:* IPC (put a project on GitHub, invite friends). No electron import, so it's testable
// with fakes; main/index.ts passes the real pieces. Off under the smoke profile: gh is never run.
import { GithubRepoChannels, type GithubRepoCreateRequest, type GithubRepoVisibility } from "@shared/wave12";
import { git as realGit } from "../git";
import { locateGh, type GhCommand } from "../github/gh";
import { createGithubRepo, type GithubRepoService, type RepoGit, type RepoProject } from "../github/repo";
import { createGithubShare, type GithubShareService } from "../github/share";
import type { IpcMainLike } from "./ipc";

function str(v: unknown, what: string): string {
  if (typeof v !== "string" || !v.trim()) throw new Error(`${what} must be a non-empty string`);
  return v;
}

function createRequest(v: unknown): GithubRepoCreateRequest {
  const r = v as Partial<GithubRepoCreateRequest> | null;
  if (!r || typeof r !== "object") throw new Error("create request must be an object");
  const visibility: GithubRepoVisibility = r.visibility === "public" ? "public" : "private";
  return {
    projectId: str(r.projectId, "projectId"),
    name: str(r.name, "name").trim(),
    visibility,
    ...(typeof r.description === "string" ? { description: r.description } : {}),
    push: r.push === true,
  };
}

export function registerGithubRepoIpc(ipc: IpcMainLike, repo: GithubRepoService, share: GithubShareService): void {
  ipc.handle(GithubRepoChannels.info, (_e, id: unknown) => repo.info(str(id, "projectId")));
  ipc.handle(GithubRepoChannels.addIgnores, (_e, id: unknown) => repo.addIgnores(str(id, "projectId")));
  ipc.handle(GithubRepoChannels.create, (_e, req: unknown) => repo.create(createRequest(req)));
  ipc.handle(GithubRepoChannels.sharing, (_e, id: unknown) => share.list(str(id, "projectId")));
  ipc.handle(GithubRepoChannels.invite, (_e, id: unknown, login: unknown) => share.invite(str(id, "projectId"), str(login, "login")));
  ipc.handle(GithubRepoChannels.removeCollaborator, (_e, id: unknown, login: unknown) => share.removeCollaborator(str(id, "projectId"), str(login, "login")));
  ipc.handle(GithubRepoChannels.cancelInvite, (_e, id: unknown, inviteId: unknown) => {
    if (typeof inviteId !== "number") throw new Error("inviteId must be a number");
    return share.cancelInvite(str(id, "projectId"), inviteId);
  });
}

/** One-liner for main/index.ts. */
export function registerAppGithubRepo(
  ipc: IpcMainLike,
  store: { projects: { get(id: string): RepoProject | null | undefined } },
  opts: { env?: NodeJS.ProcessEnv; locate?: () => Promise<GhCommand | null>; git?: (path: string) => RepoGit } = {},
): { repo: GithubRepoService; share: GithubShareService } {
  const env = opts.env ?? process.env;
  const deps = {
    getProject: (id: string) => store.projects.get(id),
    git: opts.git ?? ((p: string) => realGit(p)),
    locate: opts.locate ?? (() => locateGh()),
    enabled: env["GREENLIGHT_SMOKE"] !== "1",
  };
  const repo = createGithubRepo(deps);
  const share = createGithubShare(deps);
  registerGithubRepoIpc(ipc, repo, share);
  return { repo, share };
}
