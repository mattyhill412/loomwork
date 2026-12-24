import { existsSync, statSync } from "node:fs";
import { posix, win32 } from "node:path";
import { LEGACY_WORKTREE_DIR, WORKTREE_DIR } from "@shared/wave14";

export interface WorktreeRootDeps {
  /** The "worktreeRoot" setting, if the user set one. */
  setting: unknown;
  /** The user's home folder (%USERPROFILE%). */
  homedir: string;
  isDir(path: string): boolean;
  /** Default: this machine's. */
  platform?: NodeJS.Platform;
}

/** The default folder in early versions. Kept so existing worktrees stay where they are. */
export const LEGACY_WORKTREE_ROOT = "D:\\worktrees";
/** The default folder name under %USERPROFILE% for fresh installs (profile-move: Loomwork). */
export const DEFAULT_WORKTREE_DIR = WORKTREE_DIR;
/** The default before the Loomwork rename. Kept wherever it already exists, so existing worktrees are never moved. */
export const LEGACY_DEFAULT_WORKTREE_DIR = LEGACY_WORKTREE_DIR;

/**
 * Where worktrees (and the commander's integration worktrees) go:
 * 1. the "worktreeRoot" setting, when set;
 * 2. LEGACY_WORKTREE_ROOT, only if that folder already exists (machines that used the old default);
 * 3. %USERPROFILE%\gl-worktrees, if that folder already exists (installs from before the Loomwork rename);
 * 4. %USERPROFILE%\loomwork-worktrees.
 * A Mac skips 2 (there are no drive letters) and uses the home folder for the rest.
 * The default must be short: Unity's Library\PackageCache paths are deep, and under %APPDATA%\Greenlight Studio\worktrees
 * they overflow Windows' 260-character path limit. We don't pick D:\ just because the drive exists: on other machines it
 * may be a DVD drive, card reader or recovery partition. %USERPROFILE% is always writable without admin, unlike C:\.
 */
export function resolveWorktreeRoot(deps: WorktreeRootDeps): string {
  if (typeof deps.setting === "string" && deps.setting.trim()) return deps.setting.trim();
  const win = (deps.platform ?? process.platform) === "win32";
  const { join } = win ? win32 : posix;
  if (win && deps.isDir(LEGACY_WORKTREE_ROOT)) return LEGACY_WORKTREE_ROOT;
  const legacy = join(deps.homedir, LEGACY_DEFAULT_WORKTREE_DIR);
  if (deps.isDir(legacy)) return legacy;
  return join(deps.homedir, DEFAULT_WORKTREE_DIR);
}

export const isDir = (p: string): boolean => {
  try {
    return existsSync(p) && statSync(p).isDirectory();
  } catch {
    return false;
  }
};
