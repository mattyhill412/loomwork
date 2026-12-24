// Pure parsers for the Git view. No process work here, so they're easy to test.
import type { GitBranchInfo, GitChange, GitCommitInfo } from "@shared/release";
import { parseVersion, sortVersionsDesc } from "@shared/version";

export const REF_FIELDS = "%(refname)%1f%(objectname)%1f%(HEAD)";
export const REF_FIELDS_AB = `${REF_FIELDS}%1f%(ahead-behind:dev)`;
/** sha, parents, author, ISO date, decorations, subject, body. */
export const COMMIT_FORMAT = "%H%x1f%P%x1f%an%x1f%aI%x1f%D%x1f%s%x1f%b%x1e";

export function branchKind(name: string): GitBranchInfo["kind"] {
  if (name === "dev") return "dev";
  if (name === "main" || name === "master") return "main";
  if (name.startsWith("task/")) return "task";
  if (parseVersion(name)) return "version";
  return "other";
}

export interface ParsedRefs {
  branch: string | null;
  branches: GitBranchInfo[];
  versions: { name: string; sha: string }[];
}

/** Parses `git for-each-ref --format=REF_FIELDS[_AB] refs/heads refs/remotes/origin`. */
export function parseRefs(out: string): ParsedRefs {
  const branches: GitBranchInfo[] = [];
  const remote = new Map<string, string>();
  let branch: string | null = null;
  for (const line of out.split("\n")) {
    if (!line.trim()) continue;
    const [ref, sha, head, ab] = line.replace(/\r$/, "").split("\x1f");
    if (ref.startsWith("refs/heads/")) {
      const name = ref.slice("refs/heads/".length);
      const current = head === "*";
      if (current) branch = name;
      const b: GitBranchInfo = { name, current, sha, kind: branchKind(name) };
      const m = ab ? /^(\d+) (\d+)$/.exec(ab.trim()) : null;
      if (m && b.kind === "task") [b.ahead, b.behind] = [+m[1], +m[2]];
      branches.push(b);
    } else if (ref.startsWith("refs/remotes/origin/")) {
      const name = ref.slice("refs/remotes/origin/".length);
      if (parseVersion(name)) remote.set(name, sha);
    }
  }
  const versions = sortVersionsDesc(remote.keys()).map((name) => ({ name, sha: remote.get(name)! }));
  return { branch, branches: sortBranches(branches), versions };
}

const KIND_ORDER: GitBranchInfo["kind"][] = ["dev", "main", "version", "task", "other"];

/** dev and main first, then versions newest first, then task branches, then the rest (each by name). */
export function sortBranches(list: GitBranchInfo[]): GitBranchInfo[] {
  const versionRank = new Map(sortVersionsDesc(list.filter((b) => b.kind === "version").map((b) => b.name)).map((n, i) => [n, i]));
  return [...list].sort((a, b) => {
    const k = KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind);
    if (k) return k;
    if (a.kind === "version") return versionRank.get(a.name)! - versionRank.get(b.name)!;
    return a.name.localeCompare(b.name);
  });
}

/** Turns `%D` ("HEAD -> dev, origin/dev, tag: v1") into ref names, without HEAD itself. */
export function parseDecorations(d: string): string[] {
  return d
    .split(",")
    .map((r) => r.trim().replace(/^HEAD -> /, "").replace(/^tag: /, ""))
    .filter((r) => r && r !== "HEAD" && !r.endsWith("/HEAD"));
}

/** Parses `git log --format=COMMIT_FORMAT`. */
export function parseCommits(out: string): GitCommitInfo[] {
  return out
    .split("\x1e")
    .map((r) => r.replace(/^\r?\n/, ""))
    .filter((r) => r.length > 0)
    .map((r) => {
      const [sha, parents, author, date, refs, subject, body] = r.split("\x1f");
      return {
        sha,
        subject: subject ?? "",
        author: author ?? "",
        date: date ?? "",
        refs: parseDecorations(refs ?? ""),
        isMerge: (parents ?? "").trim().split(/\s+/).filter(Boolean).length > 1,
        body: (body ?? "").trim(),
      };
    });
}

function statusWord(xy: string): string {
  if (xy === "??") return "untracked";
  if (xy.includes("U") || xy === "AA" || xy === "DD") return "conflicted";
  if (xy.includes("R")) return "renamed";
  if (xy.includes("C") || xy.includes("A")) return "added";
  if (xy.includes("D")) return "deleted";
  return "modified";
}

/** Parses `git status --porcelain=v1 -z` into plain words. Renames carry their old path. */
export function parsePorcelainV1(out: string): GitChange[] {
  const fields = out.split("\0");
  const changes: GitChange[] = [];
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (f.length < 4) continue;
    const xy = f.slice(0, 2);
    const path = f.slice(3);
    if (xy === "!!") continue;
    const c: GitChange = { path, status: statusWord(xy) };
    if (xy[0] === "R" || xy[0] === "C") c.from = fields[++i];
    changes.push(c);
  }
  return changes;
}

/** A GitHub web URL for a remote URL (https, ssh or scp-style), or null for anything else. */
export function githubWebUrl(remote: string | null): string | null {
  if (!remote) return null;
  const m = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(remote.trim());
  return m ? `https://github.com/${m[1]}/${m[2]}` : null;
}

/** Parses `git diff --name-status -z` (and diff-tree's): "M\0path\0", "R100\0old\0new\0". Renames carry their old path. */
export function parseNameStatus(out: string): GitChange[] {
  const f = out.split("\0");
  const changes: GitChange[] = [];
  for (let i = 0; i < f.length; i++) {
    const code = f[i].trim();
    if (!/^[A-Z]\d*$/.test(code)) continue;
    const letter = code[0];
    if (letter === "R" || letter === "C") {
      const from = f[++i];
      const path = f[++i];
      if (path === undefined) break;
      changes.push({ path, status: letter === "R" ? "renamed" : "added", from });
      continue;
    }
    const path = f[++i];
    if (path === undefined) break;
    const status = letter === "A" ? "added" : letter === "D" ? "deleted" : letter === "U" ? "conflicted" : "modified";
    changes.push({ path, status });
  }
  return changes;
}
