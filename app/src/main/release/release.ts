// Releases: push dev to origin as a new version branch (never dev itself), with a suggested version and draft notes.
// Everything is injected (store, git factory, clock) so tests run against temp repos and a bare temp origin.
import type { ReleaseApi, ReleaseCommit, ReleasePreview, ReleasePushResult, ReleaseRecord } from "@shared/release";
import { BUMP_ORDER, bumpVersion, highestBump, isNewerVersion, parseVersion, pendingVersion, sortVersionsDesc, type Bump } from "@shared/version";
import { git as realGit, GitError, GitRefusedError, type GitClient } from "../git";
import type { Project, Store } from "../store";
import { ignoredPathsRepo, isIgnoredPath } from "./ignored";
import { unpushedShippedWaves, type ShippedWave } from "./pending";
import { parseQuickMerge, type QuickKind } from "../quick/labels";
import { quickBumpsKey } from "@shared/wave9";
import { parseGithubRemote } from "../github/remote"; // github-connect: shared slug parsing
import { PRODUCT_NAME } from "@shared/wave14";

export const DEV = "dev";
export const REMOTE = "origin";
export const releasesKey = (projectId: string): string => `releases.${projectId}`;

export interface ReleaseDeps {
  store: Store;
  git?: (repoPath: string) => GitClient;
  now?: () => Date;
}

export class ReleaseError extends Error {
  readonly name = "ReleaseError";
}

/** The GitHub web URL of a branch, for https and ssh remotes; undefined for anything else. */
export function githubBranchUrl(remoteUrl: string | null, branch: string): string | undefined {
  const r = parseGithubRemote(remoteUrl);
  return r ? `https://github.com/${r.owner}/${r.repo}/tree/${branch}` : undefined;
}

/** Turns a failed push into one plain-English sentence. */
export function plainPushError(err: unknown, version: string): string {
  if (err instanceof GitRefusedError) return /already exists/.test(err.message) ? `${version} is already on GitHub. Pick a newer version.` : err.message;
  const text = err instanceof GitError ? `${err.stderr}\n${err.stdout}` : err instanceof Error ? err.message : String(err);
  if (/could not read Username|Authentication failed|Permission denied|403|access denied|terminal prompts disabled|invalid credentials/i.test(text)) {
    return "GitHub didn't accept your sign-in. Check that git can push to this repo (for example, push once from a terminal), then try again.";
  }
  if (/Could not resolve host|unable to access|Connection (timed out|refused|reset)|network is unreachable|Failed to connect/i.test(text)) {
    return "Couldn't reach GitHub. Check your internet connection and try again.";
  }
  if (/rejected|stale info|non-fast-forward|hook declined|protected branch/i.test(text)) {
    return `GitHub rejected the push of ${version}. Someone may have pushed it meanwhile, or the repo has rules that block new branches.`;
  }
  return `The push failed: ${(text.trim().split("\n").find(Boolean) ?? "unknown error").replace(/^(error|fatal):\s*/i, "")}`;
}

interface LogEntry {
  sha: string;
  parents: string[];
  subject: string;
}

async function logRange(g: GitClient, range: string): Promise<LogEntry[]> {
  const out = await g.run(["log", "--format=%H%x1f%P%x1f%s%x1e", range, "--"]);
  return out
    .split("\x1e")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((rec) => {
      const [sha, parents, subject] = rec.split("\x1f");
      return { sha, parents: parents ? parents.split(" ").filter(Boolean) : [], subject: subject ?? "" };
    });
}

const sentence = (s: string): string => {
  const t = s.trim();
  return !t ? t : /[.!?]$/.test(t) ? t : `${t}.`;
};

/** worker-lifecycle: a quick change or manual edit merged since the last version, with the bump it asked for. */
export interface QuickMerge {
  sha: string;
  kind: QuickKind;
  title: string;
  bump: Bump;
}

/** The notes line for a quick merge, e.g. "Make the frog boss greener (quick change, minor)". */
export const quickLine = (q: Pick<QuickMerge, "kind" | "title" | "bump">): string => `${sentence(q.title).replace(/\.$/, "")} (${q.kind}, ${q.bump})`;

/** Draft notes: plain-English Markdown grouped New / Fixes / Other. Deterministic. Quick merges go by their bump. */
export function draftNotes(waves: ShippedWave[], handCommits: string[], quick: Pick<QuickMerge, "kind" | "title" | "bump">[] = []): string {
  const groups: Record<"New" | "Fixes" | "Other", string[]> = { New: [], Fixes: [], Other: [] };
  const groupFor = (b: Bump): keyof typeof groups => (b === "major" || b === "minor" ? "New" : b === "patch" ? "Fixes" : "Other");
  for (const w of waves) {
    if (!w.plan || w.plan.tasks.length === 0) {
      groups.Fixes.push(`- Wave ${w.wave.n}.`);
      continue;
    }
    for (const t of w.plan.tasks) {
      const why = sentence(t.why);
      groups[groupFor(t.bump)].push(`- ${sentence(t.goal)}${why ? ` ${why[0].toUpperCase()}${why.slice(1)}` : ""}`);
    }
  }
  for (const q of quick) groups[groupFor(q.bump)].push(`- ${sentence(quickLine(q))}`);
  for (const s of handCommits) groups.Other.push(`- ${sentence(s)}`);
  const parts = (Object.keys(groups) as (keyof typeof groups)[])
    .filter((k) => groups[k].length > 0)
    .map((k) => `## ${k}\n\n${groups[k].join("\n")}`);
  return parts.length ? `${parts.join("\n\n")}\n` : "Nothing new since the last version.\n";
}

/** The builds row status of the newest build of `commit`, read defensively (the `commit` column arrives in migration v5). */
function newestBuildStatus(store: Store, projectId: string, commit: string): { known: boolean; status: string | null } {
  try {
    const cols = (store.db.prepare("PRAGMA table_info(builds)").all() as { name: string }[]).map((c) => c.name);
    const col = cols.includes("commit") ? "commit" : cols.includes("commit_sha") ? "commit_sha" : null;
    if (!col) return { known: false, status: null };
    const row = store.db
      .prepare(`SELECT status FROM builds WHERE project = ? AND "${col}" = ? ORDER BY id DESC LIMIT 1`)
      .get(projectId, commit) as { status: string } | undefined;
    return { known: true, status: row?.status ?? null };
  } catch {
    return { known: false, status: null };
  }
}

export interface Release extends ReleaseApi {
  history(projectId: string): ReleaseRecord[];
}

export function createRelease(deps: ReleaseDeps): Release {
  const { store } = deps;
  const gitFor = deps.git ?? ((p: string) => realGit(p));
  const now = deps.now ?? (() => new Date());

  const project = (id: string): Project => {
    const p = store.projects.get(id);
    if (!p) throw new ReleaseError(`Project ${id} not found.`);
    return p;
  };

  const history = (projectId: string): ReleaseRecord[] => store.settings.get<ReleaseRecord[]>(releasesKey(projectId)) ?? [];

  /** worker-lifecycle: the bump a quick change asked for: stored by branch at launch, else its workers row, else patch. */
  const quickBump = (projectId: string, branch: string): Bump => {
    const stored = store.settings.get<Record<string, Bump>>(quickBumpsKey(projectId))?.[branch];
    if (stored && BUMP_ORDER.includes(stored)) return stored;
    const row = branch.startsWith("task/") ? store.workers.getBySlug(projectId, branch.slice("task/".length)) : undefined;
    return row?.bump && BUMP_ORDER.includes(row.bump) ? row.bump : "patch";
  };

  async function remoteUrl(g: GitClient): Promise<string | null> {
    // The configured URL as written (get-url would apply insteadOf rewrites).
    const r = await g.exec(["config", "--get", `remote.${REMOTE}.url`]);
    return r.code === 0 ? r.stdout.trim() || null : null;
  }

  async function preview(projectId: string): Promise<ReleasePreview & { head: string | null; remote: string | null }> {
    const p = project(projectId);
    const g = gitFor(p.path);
    const blockers: string[] = [];
    const warnings: string[] = [];

    const remote = await remoteUrl(g);
    if (!remote) blockers.push("This project has no GitHub remote (origin) to push to.");

    // Latest version: fetch first; offline falls back to the origin/* refs we already have.
    if (remote) {
      try {
        await g.fetch(REMOTE);
      } catch {
        warnings.push(`Couldn't reach GitHub, so the versions shown are from the last time ${PRODUCT_NAME} could. Check your connection before pushing.`);
      }
    }
    const refs = remote
      ? (await g.run(["for-each-ref", "--format=%(refname:strip=3) %(objectname)", `refs/remotes/${REMOTE}/`]))
          .split("\n")
          .map((l) => l.trim().split(" "))
          .filter((x) => x.length === 2)
      : [];
    const shaOf = new Map(refs.map(([n, s]) => [n, s]));
    const latest = sortVersionsDesc(shaOf.keys())[0] ?? null;
    const latestSha = latest ? shaOf.get(latest)! : null;

    const branch = await g.currentBranch().catch(() => null);
    if (branch !== DEV) blockers.push(`The project folder is on ${branch ? `"${branch}"` : "a detached commit"}, not dev. Switch it back to dev first.`);

    const devExists = await g.branchExists(DEV);
    if (!devExists) blockers.push("This project has no dev branch.");
    const head = devExists ? await g.revParse(DEV) : null;

    // Uncommitted changes (only meaningful in the dev checkout).
    let uncommitted: ReleasePreview["uncommitted"];
    try {
      const status = await g.status();
      const ignoredPaths = ignoredPathsRepo(store).get(projectId);
      const isIgnored = (c: { path: string }): boolean => isIgnoredPath(c.path, ignoredPaths);
      const ignored = status.changes.filter((c) => c.kind !== "untracked" && isIgnored(c));
      const tracked = status.changes.filter((c) => c.kind !== "untracked" && !isIgnored(c));
      const untracked = status.changes.filter((c) => c.kind === "untracked" && !isIgnored(c));
      if (tracked.length > 0) uncommitted = tracked.map((c) => ({ path: c.path, status: c.kind }));
      if (ignored.length > 0) warnings.push(`Ignored for releases: ${ignored.map((c) => `${c.path} (${c.kind})`).join(", ")}`);
      if (tracked.length > 0) {
        const shown = tracked.slice(0, 8).map((c) => `${c.path} (${c.kind})`);
        const more = tracked.length > shown.length ? ` and ${tracked.length - shown.length} more` : "";
        blockers.push(`dev has uncommitted changes: ${shown.join(", ")}${more}. Commit or undo them first.`);
      }
      if (untracked.length > 0) {
        warnings.push(`${untracked.length} untracked ${untracked.length === 1 ? "file isn't" : "files aren't"} part of the release (for example ${untracked[0].path}).`);
      }
    } catch {
      warnings.push("Couldn't read the project's git status.");
    }

    // Builds of this commit.
    if (head) {
      const b = newestBuildStatus(store, projectId, head);
      if (!b.known) warnings.push("Couldn't check builds for this commit yet.");
      else if (b.status === null) warnings.push("There's no build of this commit yet.");
      else if (b.status === "failed") blockers.push("The latest build of this commit failed. Fix it and build again first.");
    }

    // Commits since latest, mapped to waves.
    const entries = head ? await logRange(g, latestSha ? `${latestSha}..${head}` : head) : [];
    const shipped = head ? await unpushedShippedWaves(store, g, projectId, latestSha) : [];
    const waveOf = new Map<string, number>();
    for (const w of shipped) {
      const slugs = new Set((w.plan?.tasks ?? []).map((t) => `Merge task/${t.slug}`));
      for (const e of entries) {
        if (e.parents.length < 2 || (e.sha !== w.wave.commit && !slugs.has(e.subject))) continue;
        waveOf.set(e.sha, w.wave.n);
        for (const side of await logRange(g, `${e.parents[0]}..${e.sha}`)) if (!waveOf.has(side.sha)) waveOf.set(side.sha, w.wave.n);
      }
    }
    const commits: ReleaseCommit[] = entries.map((e) => ({ sha: e.sha, subject: e.subject, ...(waveOf.has(e.sha) ? { waveN: waveOf.get(e.sha)! } : {}) }));
    // Quick changes and manual edits (no wave) count as hand-made commits: one line per merge, not one per commit in it.
    // worker-lifecycle: each counts with the bump its request asked for (stored when it launched; patch if unknown).
    const quickSide = new Set<string>();
    const quick: QuickMerge[] = [];
    for (const e of entries) {
      const q = e.parents.length >= 2 && !waveOf.has(e.sha) ? parseQuickMerge(e.subject) : null;
      if (!q) continue;
      quick.push({ sha: e.sha, kind: q.kind, title: q.title, bump: quickBump(projectId, q.branch) });
      for (const side of await logRange(g, `${e.parents[0]}..${e.sha}`)) if (side.sha !== e.sha) quickSide.add(side.sha);
    }
    const quickShas = new Set(quick.map((q) => q.sha));
    const hand = entries
      .filter((e) => !quickShas.has(e.sha) && e.parents.length < 2 && !waveOf.has(e.sha) && !quickSide.has(e.sha))
      .map((e) => e.subject);
    const handCount = hand.length + quick.length;

    let suggested: ReleasePreview["suggested"];
    const quickBumps = quick.map((q) => q.bump);
    const quickList = quick.map((q) => `${q.kind} "${q.title}" (${q.bump})`).join(", ");
    if (shipped.length > 0) {
      const bump = highestBump([...shipped.map((w) => w.bump), ...quickBumps]);
      const top = [...shipped.filter((w) => w.bump === bump).map((w) => `wave ${w.wave.n}`), ...quick.filter((q) => q.bump === bump).map((q) => `${q.kind} "${q.title}"`)];
      const list = [...shipped.map((w) => `wave ${w.wave.n} (${w.bump})`), ...(quickList ? [quickList] : [])].join(", ");
      suggested = {
        bump,
        next: pendingVersion(latest, [...shipped.map((w) => w.bump), ...quickBumps])!,
        why: `Shipped since ${latest ?? "the start"}: ${list}. The biggest is a ${bump} (${top.join(", ")}).${hand.length ? ` Plus ${hand.length} hand-made commit${hand.length === 1 ? "" : "s"}.` : ""}`,
      };
    } else if (quick.length > 0) {
      // Plain hand commits count as a patch; quick changes as the bump they asked for.
      const bump = highestBump([...quickBumps, ...(hand.length ? (["patch"] as Bump[]) : [])]);
      suggested = {
        bump,
        next: bumpVersion(latest, bump),
        why: `No waves shipped since ${latest ?? "the start"}. Changes outside a wave: ${quickList}${hand.length ? `, plus ${hand.length} hand-made commit${hand.length === 1 ? "" : "s"} (patch)` : ""}. The biggest is a ${bump}.`,
      };
    } else if (entries.length > 0) {
      suggested = { bump: "patch", next: bumpVersion(latest, "patch"), why: `No waves shipped since ${latest ?? "the start"}, only hand-made commits, so a patch.` };
    } else {
      suggested = { bump: "letter", next: bumpVersion(latest, "letter"), why: `Nothing new on dev since ${latest ?? "the start"}.` };
      if (head) blockers.push(`Nothing new on dev since ${latest ?? "the start"}.`);
    }

    return {
      projectId,
      latest,
      commits,
      suggested,
      notes: draftNotes(shipped, hand, quick),
      blockers,
      warnings,
      history: history(projectId),
      ...(uncommitted ? { uncommitted } : {}),
      head,
      remote,
    };
  }

  return {
    history,

    async releasePreview(projectId) {
      const { head: _h, remote: _r, ...pub } = await preview(projectId);
      return pub;
    },

    async releasePush(projectId, version, notes): Promise<ReleasePushResult> {
      if (typeof version !== "string" || !parseVersion(version)) {
        throw new ReleaseError(`"${version}" isn't a version name. Use vX.Y.Z, optionally followed by one letter a–z (like v0.27.0 or v0.27.0a).`);
      }
      const pv = await preview(projectId);
      if (pv.blockers.length > 0) throw new ReleaseError(`Can't push yet: ${pv.blockers.join(" ")}`);
      if (!isNewerVersion(version, pv.latest)) throw new ReleaseError(`${version} isn't newer than ${pv.latest}. Pick a newer version.`);
      const g = gitFor(project(projectId).path);
      try {
        await g.pushVersion(REMOTE, DEV, version);
      } catch (err) {
        throw new ReleaseError(plainPushError(err, version));
      }
      const commit = pv.head!;
      const url = githubBranchUrl(pv.remote, version);
      const record: ReleaseRecord = { version, commit, notes: typeof notes === "string" ? notes : "", pushedAt: now().toISOString(), ...(url ? { url } : {}) };
      store.settings.set(releasesKey(projectId), [record, ...history(projectId)]);
      // Shipped waves have no "pushed" field: pushed-ness is derived from ancestry of the version branch (see pending.ts).
      return { version, commit, ...(url ? { url } : {}) };
    },
  };
}
