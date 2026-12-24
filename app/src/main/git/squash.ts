// wip-commits: before a task branch is merged, its "wip:" checkpoint commits are folded into one clean commit.
// The task branch itself is never touched: the squashed commit lives on a temporary branch that is merged instead.
import { SQUASH_TRAILER, WIP_PREFIX, type WipSquash } from "@shared/wave11";
import type { GitClient } from "./client";

/** True for a checkpoint commit subject ("wip: …", any case). */
export function isWipSubject(subject: string): boolean {
  return subject.trimStart().toLowerCase().startsWith(WIP_PREFIX);
}

/** The first non-empty line of a report's **Summary** section (a "## Summary" heading or a "**Summary**" line), or null. */
export function reportSummaryLine(report: string | null | undefined): string | null {
  if (!report) return null;
  const lines = report.replace(/\r\n?/g, "\n").split("\n");
  const start = lines.findIndex((l) => /^\s*(#{1,6}\s*)?(\*\*)?summary(\*\*)?\s*:?\s*$/i.test(l));
  if (start === -1) return null;
  for (const raw of lines.slice(start + 1)) {
    const l = raw.trim();
    if (!l) continue;
    if (/^#{1,6}\s/.test(l) || /^\*\*[^*]+\*\*\s*:?$/.test(l)) return null; // the next section: the summary was empty
    const text = l.replace(/^[-*]\s+/, "").trim();
    return text || null;
  }
  return null;
}

/** The temporary branch a task's squashed commit lives on while it merges. */
export function squashBranchName(slug: string): string {
  return `greenlight/squash/${slug}`;
}

export interface SquashOptions {
  /** The task branch, e.g. `task/frog`. */
  branch: string;
  /** The task's slug, used for the temp branch name and an all-wip message. */
  slug: string;
  /** The worker's report, for an all-wip branch's message. */
  report?: string | null;
  /** The branch it merges into. Default `dev`. */
  base?: string;
}

/**
 * Run in the integration copy. If `branch` has any wip commits since its merge base with `base`, makes one commit
 * with the branch tip's exact tree on top of the merge base (what `git merge --squash` onto the merge base gives,
 * without checking files out or running the project's hooks) on a temporary branch, and returns that branch to merge.
 * Otherwise returns the branch itself, so it merges exactly as before.
 */
export async function squashWipCommits(g: GitClient, opts: SquashOptions): Promise<WipSquash> {
  const into = opts.base ?? "dev";
  const mergeBase = (await g.run(["merge-base", into, opts.branch])).trim();
  const log = await g.run(["log", "--format=%H%x09%s", `${mergeBase}..${opts.branch}`, "--"]);
  const commits = log
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => {
      const tab = l.indexOf("\t");
      return { sha: l.slice(0, tab), subject: l.slice(tab + 1) };
    });
  const wipCount = commits.filter((c) => isWipSubject(c.subject)).length;
  if (wipCount === 0) return { ref: opts.branch, squashed: false, wipCount: 0 };

  const lastClean = commits.find((c) => !isWipSubject(c.subject)); // log is newest first
  const message = lastClean
    ? (await g.run(["log", "-1", "--format=%B", lastClean.sha])).trim()
    : `${opts.slug}: ${reportSummaryLine(opts.report) ?? "work in progress"}`;
  const tip = await g.revParse(opts.branch);
  const tree = (await g.run(["rev-parse", "--verify", `${tip}^{tree}`])).trim();
  const commit = (await g.run(["commit-tree", tree, "-p", mergeBase, "-m", `${message}\n\n${SQUASH_TRAILER}: ${tip}`])).trim();
  const ref = squashBranchName(opts.slug);
  await g.run(["branch", "-f", ref, commit]);
  return { ref, squashed: true, wipCount, message };
}

/** Deletes the temporary squashed branch, if one was made. Best effort. */
export async function dropSquashBranch(g: GitClient, s: WipSquash | null): Promise<void> {
  if (!s?.squashed) return;
  try {
    await g.run(["branch", "-D", s.ref]);
  } catch {
    // already gone
  }
}

/** True when a squashed commit made from `branch`'s current tip is in `into` (so removal can count it as merged). */
export async function isSquashMerged(g: GitClient, branch: string, into: string): Promise<boolean> {
  const tip = await g.revParse(branch);
  const out = await g.run(["log", "--format=%H", "--fixed-strings", `--grep=${SQUASH_TRAILER}: ${tip}`, into, "--"]);
  return out.trim().length > 0;
}
