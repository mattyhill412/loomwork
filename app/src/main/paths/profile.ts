// profile-move: picks the profile folder (userData) explicitly, so it no longer depends on productName, and moves the
// old %APPDATA%\Greenlight Studio profile to %APPDATA%\Loomwork once. Nothing is ever copied half way: the move is one
// folder rename on the same drive, and if it fails the old folder is used for this run and the move is tried next launch.
import { appendFileSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LEGACY_PRODUCT_NAME, PRODUCT_NAME, PROFILE_MOVE_LOG, PROFILE_MOVED_MARKER } from "@shared/wave14";

export interface ProfileFs {
  isDir(path: string): boolean;
  /** True for a folder with nothing in it. */
  isEmptyDir(path: string): boolean;
  removeEmptyDir(path: string): void;
  rename(from: string, to: string): void;
  writeFile(path: string, text: string): void;
  appendFile(path: string, text: string): void;
  readFile(path: string): string | null;
}

export type ProfileAction =
  /** Started with --user-data-dir (smoke, tests, previews): Electron's choice is left alone. */
  | "custom"
  /** Neither folder exists: a new install. */
  | "fresh"
  /** Only the new folder exists. */
  | "new"
  /** The old folder was renamed to the new one just now. */
  | "moved"
  /** Both exist: the new one is used and the old one is left untouched. */
  | "both"
  /** The rename failed (a file is locked, for example the old app is still running): the old folder is used this run. */
  | "rename-failed";

export interface ProfileChoice {
  action: ProfileAction;
  /** The profile folder to use, or null to leave Electron's userData alone ("custom"). */
  dir: string | null;
  newDir: string;
  legacyDir: string;
  /** One line for the log, explaining the choice. */
  message: string;
}

/** True when Chromium was given --user-data-dir (either `--user-data-dir=x` or `--user-data-dir x`). */
export function hasUserDataDirSwitch(argv: readonly string[]): boolean {
  return argv.some((a) => /^--user-data-dir(=|$)/i.test(a));
}

const errText = (err: unknown): string => {
  const e = err as { code?: unknown; message?: unknown } | null;
  const code = typeof e?.code === "string" ? `${e.code}: ` : "";
  return `${code}${typeof e?.message === "string" ? e.message : String(err)}`;
};

/** The marker's text: the old path and the time of the move. */
export const markerText = (from: string, at: Date): string => `from=${from}\nat=${at.toISOString()}\n`;

/** The old path recorded in a marker, or null. */
export function parseMarker(text: string | null): string | null {
  const m = text?.match(/^from=(.+)$/m);
  return m ? m[1]!.trim() : null;
}

/** Reads the marker in a profile folder: where it was moved from, if it was. */
export function readMovedFrom(dir: string, fs: Pick<ProfileFs, "readFile"> = realProfileFs): string | null {
  return parseMarker(fs.readFile(join(dir, PROFILE_MOVED_MARKER)));
}

/**
 * Decides which profile folder this run uses, and moves the old one when that's safe:
 * - `--user-data-dir` given: nothing changes;
 * - new folder missing (or empty) and the old one present: rename old to new and write the marker;
 * - rename fails: use the old folder this run (the next launch tries again);
 * - both present: use the new one, leave the old one alone.
 */
export function chooseProfile(opts: { argv: readonly string[]; appData: string; now: Date; fs?: ProfileFs }): ProfileChoice {
  const fs = opts.fs ?? realProfileFs;
  const newDir = join(opts.appData, PRODUCT_NAME);
  const legacyDir = join(opts.appData, LEGACY_PRODUCT_NAME);
  const base = { newDir, legacyDir };
  if (hasUserDataDirSwitch(opts.argv)) return { ...base, action: "custom", dir: null, message: "Started with --user-data-dir: profile left as given." };
  const hasOld = fs.isDir(legacyDir);
  let hasNew = fs.isDir(newDir);
  // Electron or Chromium may create an empty profile folder before we run; an empty one holds nothing to keep.
  if (hasNew && hasOld && fs.isEmptyDir(newDir)) {
    try {
      fs.removeEmptyDir(newDir);
      hasNew = false;
    } catch {
      /* keep treating it as present */
    }
  }
  if (hasNew && hasOld) return { ...base, action: "both", dir: newDir, message: `Both ${newDir} and ${legacyDir} exist: using the new one, the old one is left untouched.` };
  if (hasNew) return { ...base, action: "new", dir: newDir, message: `Using ${newDir}.` };
  if (!hasOld) return { ...base, action: "fresh", dir: newDir, message: `New profile at ${newDir}.` };
  try {
    fs.rename(legacyDir, newDir);
  } catch (err) {
    return { ...base, action: "rename-failed", dir: legacyDir, message: `Couldn't move ${legacyDir} to ${newDir} (${errText(err)}). Using the old folder for this run; will try again next launch.` };
  }
  try {
    fs.writeFile(join(newDir, PROFILE_MOVED_MARKER), markerText(legacyDir, opts.now));
  } catch {
    /* the move itself worked; the marker is only for support */
  }
  return { ...base, action: "moved", dir: newDir, message: `Moved ${legacyDir} to ${newDir}.` };
}

/** Appends the choice to the profile's move log, for the choices worth telling support about. Never throws. */
export function logProfileChoice(choice: ProfileChoice, now: Date, fs: Pick<ProfileFs, "appendFile"> = realProfileFs): void {
  if (!choice.dir || (choice.action !== "moved" && choice.action !== "both" && choice.action !== "rename-failed")) return;
  try {
    fs.appendFile(join(choice.dir, PROFILE_MOVE_LOG), `${now.toISOString()} ${choice.action}: ${choice.message}\n`);
  } catch {
    /* logging is best effort */
  }
}

export const realProfileFs: ProfileFs = {
  isDir: (p) => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
  isEmptyDir: (p) => {
    try {
      return readdirSync(p).length === 0;
    } catch {
      return false;
    }
  },
  removeEmptyDir: (p) => rmdirSync(p),
  rename: (from, to) => renameSync(from, to),
  writeFile: (p, text) => writeFileSync(p, text, "utf8"),
  appendFile: (p, text) => appendFileSync(p, text, "utf8"),
  readFile: (p) => {
    try {
      return readFileSync(p, "utf8");
    } catch {
      return null;
    }
  },
};
