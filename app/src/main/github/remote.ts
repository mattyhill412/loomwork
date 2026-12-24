// GitHub repo slugs from git remote URLs (https and ssh). Shared by releases and the gh helper.

export interface GithubRemote {
  owner: string;
  repo: string;
}

const HTTPS = /^https:\/\/(?:[^@/]+@)?github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i;
const SSH = /^(?:ssh:\/\/)?git@github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i;

/** The owner and repo of a github.com remote URL; undefined for anything else (other hosts, local paths, null). */
export function parseGithubRemote(remoteUrl: string | null | undefined): GithubRemote | undefined {
  if (!remoteUrl) return undefined;
  const url = remoteUrl.trim();
  const m = HTTPS.exec(url) ?? SSH.exec(url);
  return m ? { owner: m[1], repo: m[2] } : undefined;
}

/** "owner/repo" for a github.com remote URL, for `gh -R`; undefined otherwise. */
export function githubSlug(remoteUrl: string | null | undefined): string | undefined {
  const r = parseGithubRemote(remoteUrl);
  return r ? `${r.owner}/${r.repo}` : undefined;
}
