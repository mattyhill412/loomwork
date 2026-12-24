// Files in a manual edit's own copy: which paths may be written, writing with the file's own line endings,
// reverting to dev, and what has changed. Path safety comes from main/code.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { GitClient } from "../git";
import { normaliseRelPath, resolveCodePath, UnsafePathError } from "../code/file";
import { isSkippedDir, languageOf } from "../code/tree";

/** Folders whose changes are never part of an edit (Unity's caches and Loomwork's own task folder). */
const NEVER_STAGED = new Set(["library", "temp", "logs", "obj", "usersettings", ".task"]);

/** True for paths an edit may commit: not under Library/, Temp/, Logs/ and friends. */
export function isStageable(relPath: string): boolean {
  const first = relPath.replace(/\\/g, "/").split("/")[0]?.toLowerCase() ?? "";
  return first !== "" && !NEVER_STAGED.has(first);
}

const inside = (root: string, abs: string): boolean => {
  const r = relative(root, abs);
  return r !== "" && !r.startsWith("..") && !isAbsolute(r) && !r.split(sep).includes("..");
};

export class EditRefusedError extends Error {
  readonly name = "EditRefusedError";
}

/** Code-view rules plus: no skipped folders (Library/, .git, hidden ones) anywhere in the path. */
function checkRel(relPath: unknown): string {
  const rel = normaliseRelPath(relPath);
  const dirs = rel.split("/").slice(0, -1);
  if (dirs.some(isSkippedDir) || !isStageable(rel)) throw new UnsafePathError();
  if (!languageOf(rel)) throw new EditRefusedError("Only code and text files can be edited here.");
  return rel;
}

/** Where a write may go: an existing code/text file, or a new one under Assets/. */
export async function resolveWritePath(root: string, relPath: unknown): Promise<{ rel: string; abs: string; exists: boolean }> {
  const rel = checkRel(relPath);
  const base = resolve(root);
  const abs = resolve(base, rel);
  if (!inside(base, abs)) throw new UnsafePathError();
  if (existsSync(abs)) {
    const r = await resolveCodePath(base, rel);
    return { rel, abs: r.abs, exists: true };
  }
  if (!rel.startsWith("Assets/")) throw new EditRefusedError("New files can only go in the Assets folder.");
  // The nearest folder that exists must really be inside the copy (no links out of it).
  let dir = dirname(abs);
  while (!existsSync(dir)) dir = dirname(dir);
  const realBase = realpathSync.native(base);
  const realDir = realpathSync.native(dir);
  if (realDir !== realBase && !inside(realBase, realDir)) throw new UnsafePathError();
  return { rel, abs, exists: false };
}

/** The path to revert: the same rules as writing, but the file may be gone (deleted by the edit). */
export function resolveRevertPath(root: string, relPath: unknown): { rel: string; abs: string } {
  const rel = checkRel(relPath);
  const base = resolve(root);
  const abs = resolve(base, rel);
  if (!inside(base, abs)) throw new UnsafePathError();
  return { rel, abs };
}

/** `text` with the line endings of `existing` (CRLF if it has any CRLF, else LF); new files get LF. */
export function withLineEndings(text: string, existing: string | null): string {
  const lf = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  return existing !== null && existing.includes("\r\n") ? lf.replace(/\n/g, "\r\n") : lf;
}

export const MAX_WRITE_BYTES = 4 * 1024 * 1024;

/** Writes UTF-8 without a BOM, keeping the file's line endings. */
export function writeKeepingLineEndings(abs: string, text: string, exists: boolean): void {
  if (Buffer.byteLength(text, "utf8") > MAX_WRITE_BYTES) throw new EditRefusedError("That file is too big to save here.");
  const existing = exists ? readFileSync(abs, "utf8") : null;
  if (!exists) mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, withLineEndings(text, existing), { encoding: "utf8" });
}

/** Puts one file back the way it is on dev (deleting it if dev doesn't have it). */
export async function revertToDev(g: GitClient, base: string, rel: string, abs: string): Promise<void> {
  const onDev = (await g.exec(["cat-file", "-e", `${base}:${rel}`])).code === 0;
  if (onDev) {
    await g.run(["checkout", base, "--", rel]);
    return;
  }
  await g.exec(["rm", "-q", "--cached", "--ignore-unmatch", "--", rel]);
  if (existsSync(abs)) rmSync(abs, { force: true });
}

/** Paths changed in the copy that an edit would commit (working tree and index), with renames' old paths. */
export async function pendingPaths(g: GitClient): Promise<string[]> {
  const out = new Set<string>();
  for (const c of (await g.status()).changes) {
    if (isStageable(c.path)) out.add(c.path);
    if (c.origPath && isStageable(c.origPath)) out.add(c.origPath);
  }
  return [...out].sort();
}

/** Project-relative paths changed vs where the edit branched off dev: committed, staged, unstaged and new. */
export async function changedVsBase(g: GitClient, base: string): Promise<string[]> {
  const out = new Set<string>();
  const mb = await g.exec(["merge-base", base, "HEAD"]);
  if (mb.code === 0) {
    const names = await g.run(["diff", "--name-only", "--no-renames", mb.stdout.trim(), "--"]);
    for (const n of names.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) if (isStageable(n)) out.add(n);
  }
  for (const c of (await g.status()).changes) if (c.kind === "untracked" && isStageable(c.path)) out.add(c.path);
  return [...out].sort();
}
