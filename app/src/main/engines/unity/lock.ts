// Detecting a Unity Editor that has the project open, the same way compile-check.ps1 does:
// Temp/UnityLockfile exists and can't be opened for read/write (the editor holds it with no sharing).
import { closeSync, existsSync, openSync } from "node:fs";
import { join } from "node:path";

export const lockfilePath = (projectPath: string): string => join(projectPath, "Temp", "UnityLockfile");

export function isEditorOpen(projectPath: string): boolean {
  const lock = lockfilePath(projectPath);
  if (!existsSync(lock)) return false;
  try {
    closeSync(openSync(lock, "r+"));
    return false;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    // A stale lockfile left by a crashed editor opens fine; a held one fails with EBUSY (or EPERM/EACCES).
    return code === "EBUSY" || code === "EPERM" || code === "EACCES";
  }
}
