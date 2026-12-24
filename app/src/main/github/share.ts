// github-repo-share: invite friends to a project's GitHub repo with read access, list collaborators and pending
// invites, and remove them. Every call goes through the user's own GitHub CLI (`gh api`), only on the user's click.
import { GITHUB_INVITE_PERMISSION, type GithubCollaborator, type GithubInvite, type GithubSharing } from "@shared/wave12";
import { ghStatus, runGh, runGhJson, ghErrorLine, type GhCommand } from "./gh";
import { githubSlug } from "./remote";
import { REPO_ERRORS, type RepoGit, type RepoProject } from "./repo";

export interface GithubShareDeps {
  getProject(id: string): RepoProject | null | undefined;
  git(path: string): RepoGit;
  locate(): Promise<GhCommand | null>;
  enabled?: boolean;
}

export const SHARE_ERRORS = {
  notGithub: "This project isn't on GitHub yet. Put it on GitHub first.",
  badLogin: "That doesn't look like a GitHub username.",
  self: "That's you: you already have access.",
} as const;

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const SLUG = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

export function validLogin(login: string): boolean {
  return LOGIN.test(login);
}

/** `gh api` args. Exported for tests. */
export const shareArgs = {
  collaborators: (slug: string) => ["api", `repos/${slug}/collaborators?per_page=100`],
  invites: (slug: string) => ["api", `repos/${slug}/invitations?per_page=100`],
  invite: (slug: string, login: string) => ["api", "-X", "PUT", `repos/${slug}/collaborators/${login}`, "-f", `permission=${GITHUB_INVITE_PERMISSION}`],
  removeCollaborator: (slug: string, login: string) => ["api", "-X", "DELETE", `repos/${slug}/collaborators/${login}`],
  cancelInvite: (slug: string, id: number) => ["api", "-X", "DELETE", `repos/${slug}/invitations/${id}`],
};

interface RawCollaborator {
  login?: unknown;
  role_name?: unknown;
}
interface RawInvite {
  id?: unknown;
  invitee?: { login?: unknown } | null;
  permissions?: unknown;
  created_at?: unknown;
}

export function parseCollaborators(raw: unknown, owner: string): GithubCollaborator[] {
  if (!Array.isArray(raw)) return [];
  return (raw as RawCollaborator[])
    .filter((c) => typeof c?.login === "string" && validLogin(c.login))
    .map((c) => ({
      login: c.login as string,
      ...(typeof c.role_name === "string" ? { role: c.role_name } : {}),
      ...((c.login as string).toLowerCase() === owner.toLowerCase() ? { owner: true } : {}),
    }));
}

export function parseInvites(raw: unknown): GithubInvite[] {
  if (!Array.isArray(raw)) return [];
  const out: GithubInvite[] = [];
  for (const i of raw as RawInvite[]) {
    const login = i?.invitee?.login;
    if (typeof i?.id !== "number" || typeof login !== "string" || !validLogin(login)) continue;
    out.push({
      id: i.id,
      login,
      ...(typeof i.permissions === "string" ? { permission: i.permissions } : {}),
      ...(typeof i.created_at === "string" ? { createdAt: i.created_at } : {}),
    });
  }
  return out;
}

export interface GithubShareService {
  list(projectId: string): Promise<GithubSharing>;
  invite(projectId: string, login: string): Promise<GithubSharing>;
  removeCollaborator(projectId: string, login: string): Promise<GithubSharing>;
  cancelInvite(projectId: string, inviteId: number): Promise<GithubSharing>;
}

export function createGithubShare(deps: GithubShareDeps): GithubShareService {
  const enabled = deps.enabled ?? true;

  /** The repo slug and a signed-in gh, or a plain-English error. */
  const ready = async (projectId: string): Promise<{ slug: string; cmd: GhCommand; login?: string }> => {
    const p = deps.getProject(projectId);
    if (!p) throw new Error(REPO_ERRORS.noProject);
    const r = await deps.git(p.path).exec(["config", "--get", "remote.origin.url"]);
    const slug = githubSlug(r.code === 0 ? r.stdout.trim() : null);
    if (!slug || !SLUG.test(slug)) throw new Error(SHARE_ERRORS.notGithub);
    const cmd = enabled ? await deps.locate().catch(() => null) : null;
    if (!cmd) throw new Error(REPO_ERRORS.noGh);
    const st = await ghStatus(async () => cmd);
    if (!st.installed) throw new Error(REPO_ERRORS.noGh);
    if (!st.signedIn) throw new Error(REPO_ERRORS.signedOut);
    return { slug, cmd, ...(st.login ? { login: st.login } : {}) };
  };

  const fetchList = async (slug: string, cmd: GhCommand): Promise<GithubSharing> => {
    const [c, i] = await Promise.all([runGhJson<unknown>(cmd, shareArgs.collaborators(slug)), runGhJson<unknown>(cmd, shareArgs.invites(slug))]);
    if (!c.ok) throw new Error(`Couldn't list who has access: ${c.message}`);
    if (!i.ok) throw new Error(`Couldn't list pending invites: ${i.message}`);
    return { slug, collaborators: parseCollaborators(c.data, slug.split("/")[0]!), invites: parseInvites(i.data) };
  };

  const act = async (cmd: GhCommand, args: string[], what: string): Promise<void> => {
    const r = await runGh(cmd, args);
    if (r.code !== 0) throw new Error(`${what}: ${ghErrorLine(r)}`);
  };

  return {
    async list(projectId) {
      const { slug, cmd } = await ready(projectId);
      return fetchList(slug, cmd);
    },
    async invite(projectId, login) {
      const who = String(login ?? "").trim().replace(/^@/, "");
      if (!validLogin(who)) throw new Error(SHARE_ERRORS.badLogin);
      const { slug, cmd, login: me } = await ready(projectId);
      if (me && me.toLowerCase() === who.toLowerCase()) throw new Error(SHARE_ERRORS.self);
      await act(cmd, shareArgs.invite(slug, who), `Couldn't invite @${who}`);
      return fetchList(slug, cmd);
    },
    async removeCollaborator(projectId, login) {
      if (!validLogin(String(login ?? ""))) throw new Error(SHARE_ERRORS.badLogin);
      const { slug, cmd } = await ready(projectId);
      await act(cmd, shareArgs.removeCollaborator(slug, login), `Couldn't remove @${login}`);
      return fetchList(slug, cmd);
    },
    async cancelInvite(projectId, inviteId) {
      if (!Number.isSafeInteger(inviteId) || inviteId <= 0) throw new Error("That invite id isn't valid.");
      const { slug, cmd } = await ready(projectId);
      await act(cmd, shareArgs.cancelInvite(slug, inviteId), "Couldn't cancel the invite");
      return fetchList(slug, cmd);
    },
  };
}
