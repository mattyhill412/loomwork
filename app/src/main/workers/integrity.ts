// crash-scan: finds files a PC crash damaged. NTFS can lose the data of recently written files, leaving them empty
// or the right size but full of null bytes. Run before a resume (the worker is told to rewrite them) and before a
// merge (the branch is refused). Each file is read at most once, and only its first 64 KB unless a full check is needed.
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import type { DamagedFile } from "@shared/wave11";
import type { GitClient } from "../git";
import { BASE_BRANCH, isTaskPath } from "./manager";

/** How much of a text file is looked at. */
export const HEAD_BYTES = 64 * 1024;
/** A text file whose first 64 KB is more than this share of `\0` is null-filled. */
export const NULL_SHARE = 0.9;
/** Paths per `git ls-tree` call, to keep the command line short on Windows. */
const PATH_BATCH = 100;

/** Extensions that are text, so any run of nulls means damage. Other files are flagged only when fully null. */
export const TEXT_EXTENSIONS: ReadonlySet<string> = new Set(
  [
    ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".jsonc", ".cs", ".md", ".css", ".scss", ".html", ".htm",
    ".yml", ".yaml", ".txt", ".xml", ".csv", ".toml", ".ini", ".cfg", ".ps1", ".psm1", ".sh", ".bat", ".cmd", ".py",
    ".shader", ".hlsl", ".cginc", ".compute", ".glsl", ".uss", ".uxml", ".asmdef", ".asmref", ".meta", ".unity",
    ".prefab", ".asset", ".mat", ".anim", ".controller", ".overrideController", ".mask", ".physicMaterial",
    ".inputactions", ".shadergraph", ".shadersubgraph", ".vfx", ".lighting", ".playable", ".signal", ".spriteatlas",
    ".gitignore", ".gitattributes", ".editorconfig", ".sln", ".csproj", ".props", ".targets", ".svg",
  ].map((e) => e.toLowerCase()),
);

export const isTextPath = (path: string): boolean => {
  const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  // Dotfiles like ".gitignore" have no extension to node, but are text.
  return TEXT_EXTENSIONS.has(extname(base) || base);
};

/** Is this chunk damaged? Text: more than 90% nulls. Anything else: every byte is null. */
export function nullShare(buf: Uint8Array | string): number {
  if (!buf.length) return 0;
  let n = 0;
  if (typeof buf === "string") {
    for (let i = 0; i < buf.length; i++) if (buf.charCodeAt(i) === 0) n++;
  } else for (let i = 0; i < buf.length; i++) if (buf[i] === 0) n++;
  return n / buf.length;
}

const ZERO_CHUNK = Buffer.alloc(1024 * 1024);

/** The oid git gives a blob of `size` null bytes (sha1, or sha256 when the repo uses 64-char oids). */
export function nullBlobOid(size: number, algo: "sha1" | "sha256" = "sha1"): string {
  const h = createHash(algo).update(`blob ${size}\0`);
  for (let left = size; left > 0; left -= ZERO_CHUNK.length) h.update(left >= ZERO_CHUNK.length ? ZERO_CHUNK : ZERO_CHUNK.subarray(0, left));
  return h.digest("hex");
}

const algoOf = (oid: string): "sha1" | "sha256" => (oid.length === 64 ? "sha256" : "sha1");
const isZeroOid = (oid: string): boolean => /^0+$/.test(oid);

/** Reads a working-tree file: null-filled, or fine. Text reads the first 64 KB; others read until a non-null byte. */
function fileNullFilled(abs: string, size: number, text: boolean): boolean {
  const fd = openSync(abs, "r");
  try {
    const buf = Buffer.alloc(Math.min(HEAD_BYTES, size));
    let pos = 0;
    for (;;) {
      const got = readSync(fd, buf, 0, buf.length, pos);
      if (got <= 0) return pos > 0; // ran out: everything read so far was null
      const chunk = buf.subarray(0, got);
      if (text && pos === 0) return nullShare(chunk) > NULL_SHARE;
      if (chunk.some((b) => b !== 0)) return false;
      pos += got;
      if (pos >= size) return true;
    }
  } finally {
    closeSync(fd);
  }
}

/** `git ls-tree -l` sizes for some paths at a commit (missing paths are left out). */
async function treeSizes(g: GitClient, ref: string, paths: string[]): Promise<Map<string, { oid: string; size: number }>> {
  const out = new Map<string, { oid: string; size: number }>();
  for (let i = 0; i < paths.length; i += PATH_BATCH) {
    const r = await g.exec(["ls-tree", "-l", "-z", ref, "--", ...paths.slice(i, i + PATH_BATCH)]);
    if (r.code !== 0) continue;
    for (const entry of r.stdout.split("\0")) {
      // <mode> SP <type> SP <oid> SP+ <size> TAB <path>
      const m = /^\d+ blob ([0-9a-f]+) +(\d+)\t(.*)$/s.exec(entry);
      if (m) out.set(m[3]!, { oid: m[1]!, size: Number(m[2]) });
    }
  }
  return out;
}

interface RawEntry {
  oldOid: string;
  newOid: string;
  status: string;
  path: string;
}

/** `git diff --raw --no-renames -z from to`: added and modified files. */
async function rawDiff(g: GitClient, from: string, to: string): Promise<RawEntry[]> {
  const out = await g.run(["diff", "--raw", "--no-renames", "--no-abbrev", "-z", "--diff-filter=AM", from, to, "--"]);
  const fields = out.split("\0");
  const entries: RawEntry[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    // :<old mode> <new mode> <old oid> <new oid> <status>
    const head = fields[i]!.replace(/^:/, "").split(" ");
    const path = fields[i + 1]!;
    if (head.length < 5 || !path) continue;
    entries.push({ oldOid: head[2]!, newOid: head[3]!, status: head[4]!, path });
  }
  return entries;
}

/** Paths git treats as binary between two commits (a NUL in the first 8000 bytes is enough). */
async function binaryPaths(g: GitClient, from: string, to: string): Promise<Set<string>> {
  const out = await g.run(["diff", "--numstat", "--no-renames", "-z", "--diff-filter=AM", from, to, "--"]);
  const set = new Set<string>();
  for (const f of out.split("\0")) {
    const m = /^-\t-\t(.*)$/s.exec(f);
    if (m) set.add(m[1]!);
  }
  return set;
}

/**
 * Damaged files committed between `from`'s merge base with `to` and `to` (e.g. `dev` and a task branch).
 * Only files git calls binary are read at all, so ordinary text never costs more than the diff.
 */
export async function scanCommitted(g: GitClient, to: string, base = BASE_BRANCH): Promise<DamagedFile[]> {
  const from = (await g.run(["merge-base", base, to])).trim();
  const entries = (await rawDiff(g, from, to)).filter((e) => !isTaskPath(e.path));
  if (!entries.length) return [];
  const algo = algoOf(entries[0]!.newOid);
  const emptyOid = nullBlobOid(0, algo);
  const binary = await binaryPaths(g, from, to);
  const found: DamagedFile[] = [];

  const opaque: RawEntry[] = [];
  for (const e of entries) {
    if (e.newOid === emptyOid) {
      // Emptied: it had content at the base, and has none now.
      if (!isZeroOid(e.oldOid) && e.oldOid !== emptyOid) found.push({ path: e.path, problem: "emptied", committed: true });
      continue;
    }
    if (!binary.has(e.path)) continue; // no nulls near the start: not damaged
    if (isTextPath(e.path)) {
      const r = await g.exec(["cat-file", "blob", e.newOid]);
      if (r.code === 0 && nullShare(r.stdout.slice(0, HEAD_BYTES)) > NULL_SHARE) found.push({ path: e.path, problem: "null-filled", committed: true });
    } else opaque.push(e);
  }
  // A real binary is fine unless it's entirely null: compare its oid with the all-null blob of the same size.
  if (opaque.length) {
    const sizes = await treeSizes(g, to, opaque.map((e) => e.path));
    for (const e of opaque) {
      const s = sizes.get(e.path);
      if (s && s.size > 0 && s.oid === nullBlobOid(s.size, algo)) found.push({ path: e.path, problem: "null-filled", committed: true });
    }
  }
  return found;
}

/** Damaged files in the working tree: changed or untracked, not gitignored, outside `.task/`. */
export async function scanWorkingTree(g: GitClient, base = BASE_BRANCH): Promise<DamagedFile[]> {
  const changes = (await g.status()).changes.filter((c) => !isTaskPath(c.path) && c.kind !== "deleted");
  const found: DamagedFile[] = [];
  const empty: string[] = [];
  for (const c of changes) {
    const abs = join(g.repoPath, c.path);
    if (!existsSync(abs)) continue;
    const st = statSync(abs);
    if (!st.isFile()) continue;
    if (st.size === 0) empty.push(c.path);
    else if (fileNullFilled(abs, st.size, isTextPath(c.path))) found.push({ path: c.path, problem: "null-filled" });
  }
  if (empty.length) {
    // Emptied: git's version at HEAD (or, for a file HEAD doesn't have, at the base) wasn't empty.
    const head = await treeSizes(g, "HEAD", empty);
    const missing = empty.filter((p) => !head.has(p));
    const atBase = missing.length ? await treeSizes(g, base, missing) : new Map<string, { oid: string; size: number }>();
    for (const p of empty) {
      const before = head.get(p) ?? atBase.get(p);
      if (before && before.size > 0) found.push({ path: p, problem: "emptied" });
    }
  }
  return found;
}

/** Everything a resume should know about: damaged committed files on the branch and damaged files in the folder. */
export async function scanWorktree(g: GitClient, base = BASE_BRANCH): Promise<DamagedFile[]> {
  const [inTree, committed] = await Promise.all([scanWorkingTree(g, base), scanCommitted(g, "HEAD", base)]);
  const seen = new Set(inTree.map((f) => f.path));
  return [...inTree, ...committed.filter((f) => !seen.has(f.path))].sort((a, b) => a.path.localeCompare(b.path));
}
