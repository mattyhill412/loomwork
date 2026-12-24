// Pure parsers for git's machine-readable output. No process work here, so they're easy to test.

export type ChangeKind = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted";

export interface FileChange {
  path: string;
  /** The previous path, for renames and copies. */
  origPath?: string;
  kind: ChangeKind;
  /** Index (staged) status letter from porcelain v2, "." for none, "?" for untracked. */
  index: string;
  /** Working tree status letter from porcelain v2, "." for none, "?" for untracked. */
  worktree: string;
}

export interface Status {
  /** The branch name, or null when HEAD is detached. */
  branch: string | null;
  /** HEAD's commit, or null in a repo with no commits yet. */
  head: string | null;
  upstream: string | null;
  /** Commits ahead of / behind the upstream; 0 without one. */
  ahead: number;
  behind: number;
  changes: FileChange[];
}

function kindOf(xy: string): ChangeKind {
  if (xy.includes("D")) return "deleted";
  if (xy.includes("A")) return "added";
  return "modified";
}

/** Parses `git status --porcelain=v2 --branch -z`. */
export function parseStatusV2(out: string): Status {
  const status: Status = { branch: null, head: null, upstream: null, ahead: 0, behind: 0, changes: [] };
  const fields = out.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (!f) continue;
    if (f.startsWith("# ")) {
      const [key, ...rest] = f.slice(2).split(" ");
      const value = rest.join(" ");
      if (key === "branch.oid") status.head = value === "(initial)" ? null : value;
      else if (key === "branch.head") status.branch = value === "(detached)" ? null : value;
      else if (key === "branch.upstream") status.upstream = value;
      else if (key === "branch.ab") {
        const m = /^\+(\d+) -(\d+)$/.exec(value);
        if (m) [status.ahead, status.behind] = [+m[1], +m[2]];
      }
      continue;
    }
    const type = f[0];
    if (type === "?") {
      status.changes.push({ path: f.slice(2), kind: "untracked", index: "?", worktree: "?" });
    } else if (type === "1") {
      // 1 XY sub mH mI mW hH hI path
      const parts = f.split(" ");
      const xy = parts[1];
      status.changes.push({ path: parts.slice(8).join(" "), kind: kindOf(xy), index: xy[0], worktree: xy[1] });
    } else if (type === "2") {
      // 2 XY sub mH mI mW hH hI Xscore path, then the original path as the next NUL field.
      const parts = f.split(" ");
      const xy = parts[1];
      const origPath = fields[++i];
      const copied = parts[8].startsWith("C");
      status.changes.push({
        path: parts.slice(9).join(" "),
        origPath,
        kind: copied ? "added" : "renamed",
        index: xy[0],
        worktree: xy[1],
      });
    } else if (type === "u") {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      const parts = f.split(" ");
      const xy = parts[1];
      status.changes.push({ path: parts.slice(10).join(" "), kind: "conflicted", index: xy[0], worktree: xy[1] });
    }
    // "!" (ignored) entries only appear with --ignored, which we don't pass.
  }
  return status;
}

export interface Commit {
  hash: string;
  shortHash: string;
  /** Author time, Unix seconds. */
  authorTime: number;
  subject: string;
}

export const LOG_FORMAT = "%H%x1f%h%x1f%at%x1f%s%x1e";

/** Parses `git log --format=LOG_FORMAT`. */
export function parseLog(out: string): Commit[] {
  return out
    .split("\x1e")
    .map((r) => r.replace(/^\n/, ""))
    .filter((r) => r.length > 0)
    .map((r) => {
      const [hash, shortHash, at, subject] = r.split("\x1f");
      return { hash, shortHash, authorTime: Number(at), subject: subject ?? "" };
    });
}

export interface Worktree {
  path: string;
  /** HEAD commit, or null for a bare entry or an unborn branch. */
  head: string | null;
  /** Short branch name, or null when detached or bare. */
  branch: string | null;
  bare: boolean;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
}

/** Parses `git worktree list --porcelain -z`. */
export function parseWorktreeList(out: string): Worktree[] {
  const list: Worktree[] = [];
  let cur: Worktree | null = null;
  for (const f of out.split("\0")) {
    if (!f) {
      if (cur) list.push(cur);
      cur = null;
      continue;
    }
    const sp = f.indexOf(" ");
    const key = sp < 0 ? f : f.slice(0, sp);
    const value = sp < 0 ? "" : f.slice(sp + 1);
    if (key === "worktree") {
      if (cur) list.push(cur);
      cur = { path: value, head: null, branch: null, bare: false, detached: false, locked: false, prunable: false };
    } else if (!cur) {
      continue;
    } else if (key === "HEAD") cur.head = /^0+$/.test(value) ? null : value;
    else if (key === "branch") cur.branch = value.replace(/^refs\/heads\//, "");
    else if (key === "bare") cur.bare = true;
    else if (key === "detached") cur.detached = true;
    else if (key === "locked") cur.locked = true;
    else if (key === "prunable") cur.prunable = true;
  }
  if (cur) list.push(cur);
  return list;
}

export interface RemoteHead {
  name: string;
  hash: string;
}

/** Parses `git ls-remote --heads`. */
export function parseLsRemoteHeads(out: string): RemoteHead[] {
  return out
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [hash, ref] = l.split("\t");
      return { hash, name: ref.replace(/^refs\/heads\//, "") };
    });
}

export interface DiffStatFile {
  path: string;
  /** Lines added / deleted; null for binary files. */
  added: number | null;
  deleted: number | null;
  origPath?: string;
}

export interface DiffStat {
  files: DiffStatFile[];
  insertions: number;
  deletions: number;
}

/** Parses `git diff --numstat -z`. */
export function parseNumstat(out: string): DiffStat {
  const fields = out.split("\0");
  const files: DiffStatFile[] = [];
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i].replace(/^\n/, "");
    if (!f) continue;
    const [a, d, path] = f.split("\t");
    const added = a === "-" ? null : Number(a);
    const deleted = d === "-" ? null : Number(d);
    if (path === "" || path === undefined) {
      // A rename: the old and new paths follow as their own fields.
      const origPath = fields[++i];
      const newPath = fields[++i];
      files.push({ path: newPath, origPath, added, deleted });
    } else files.push({ path, added, deleted });
  }
  return {
    files,
    insertions: files.reduce((s, f) => s + (f.added ?? 0), 0),
    deletions: files.reduce((s, f) => s + (f.deleted ?? 0), 0),
  };
}
