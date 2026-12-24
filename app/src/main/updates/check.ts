// Finds the newest Greenlight release by listing the repo's version tags with git, using the user's own git
// credentials. Greenlight never reads, stores or asks for a token, and the check never prompts for a login.
import { parseVersion, sortVersionsDesc } from "@shared/version";
import { UPDATES_REPO_URL } from "@shared/wave9";
import type { RunResult } from "../git";

/** Keeps git (and Git Credential Manager) from ever showing a prompt or a sign-in window. */
export const NO_PROMPT_ENV: Readonly<Record<string, string>> = {
  GIT_TERMINAL_PROMPT: "0",
  GCM_INTERACTIVE: "never",
  GIT_ASKPASS: "",
  SSH_ASKPASS: "",
};

/** Runs git with these args and extra env vars (merged over process.env). */
export type GitRunner = (args: string[], env: Record<string, string>) => Promise<RunResult>;

/** The ls-remote call, with prompts switched off in config as well as env. */
export function lsRemoteTagArgs(repoUrl: string): string[] {
  if (!repoUrl || repoUrl.startsWith("-")) throw new Error(`Invalid repo URL: ${JSON.stringify(repoUrl)}`);
  return ["-c", "credential.interactive=never", "-c", "core.askPass=", "ls-remote", "--tags", "--refs", repoUrl, "v*"];
}

/** Version tag names from `git ls-remote --tags --refs`, newest first. Anything that isn't vX.Y.Z[a-z] is ignored. */
export function parseLsRemoteTags(out: string): string[] {
  const names = out
    .split(/\r?\n/)
    .map((l) => l.trim().split("\t")[1] ?? "")
    .filter((ref) => ref.startsWith("refs/tags/"))
    .map((ref) => ref.slice("refs/tags/".length).replace(/\^\{\}$/, ""));
  return sortVersionsDesc(new Set(names));
}

/** "0.9.0" or "v0.9.0" as a tag ("v0.9.0"), or null if it isn't a version. */
export function toTag(version: string): string | null {
  const tag = version.startsWith("v") ? version : `v${version}`;
  return parseVersion(tag) ? tag : null;
}

/** True when tag `a` is a newer version than `b`. Non-versions are never newer. */
export function isNewer(a: string, b: string): boolean {
  if (!parseVersion(a) || !parseVersion(b) || a === b) return false;
  return sortVersionsDesc([a, b])[0] === a;
}

/**
 * The repo URL: package.json's `repository` (a string, `{ url }`, or `github:owner/repo` / `owner/repo`
 * shorthand) when present and usable, else UPDATES_REPO_URL.
 */
export function repoUrlFrom(pkg: unknown): string {
  const raw = typeof pkg === "object" && pkg !== null ? (pkg as { repository?: unknown }).repository : undefined;
  const v = typeof raw === "string" ? raw : typeof raw === "object" && raw !== null ? (raw as { url?: unknown }).url : undefined;
  if (typeof v !== "string" || !v.trim()) return UPDATES_REPO_URL;
  const s = v.trim().replace(/^git\+/, "");
  const short = /^(?:github:)?([\w.-]+)\/([\w.-]+)$/.exec(s);
  if (short) return `https://github.com/${short[1]}/${short[2].replace(/\.git$/, "")}.git`;
  return /^https:\/\//.test(s) ? s : UPDATES_REPO_URL;
}

/** The GitHub release page for a tag, e.g. https://github.com/o/r/releases/tag/v0.9.2. */
export function releasePageUrl(repoUrl: string, tag: string): string {
  const base = repoUrl.replace(/\/+$/, "").replace(/\.git$/, "");
  return `${base}/releases/tag/${encodeURIComponent(tag)}`;
}

export type LatestResult = { ok: true; tag: string | null } | { ok: false };

/** Lists the version tags and returns the newest (null when there are none). Any failure is `{ ok: false }`, quietly. */
export async function fetchLatestTag(run: GitRunner, repoUrl: string, timeoutMs = 60_000): Promise<LatestResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((res) => {
      timer = setTimeout(() => res(null), timeoutMs);
    });
    const r = await Promise.race([run(lsRemoteTagArgs(repoUrl), { ...NO_PROMPT_ENV }), timeout]);
    if (!r || r.code !== 0) return { ok: false };
    return { ok: true, tag: parseLsRemoteTags(r.stdout)[0] ?? null };
  } catch {
    return { ok: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
