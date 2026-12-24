// Wave 14 contract (v0.9.6, the Loomwork rename). Append-only. One section per task: add your types ONLY inside your own section.

// ---------- shared (commander) ----------
/** The app's new name, shown everywhere a person can see it. */
export const PRODUCT_NAME = "Loomwork";
/** The old name. Only for finding and moving old data and files, never shown as the app's name. */
export const LEGACY_PRODUCT_NAME = "Greenlight Studio";
/** Short lowercase forms, for folders, markers, env vars and file prefixes. */
export const PRODUCT_SLUG = "loomwork";
export const LEGACY_PRODUCT_SLUG = "greenlight";

// ---------- profile-move ----------
/** Written in the new profile after the old one is moved into it: the old path and the time, for support. */
export const PROFILE_MOVED_MARKER = "moved-from.txt";
/** One line per profile decision (moved, kept, rename failed), in the profile folder in use. */
export const PROFILE_MOVE_LOG = "profile-move.log";
/** Setting set once the stored absolute paths have been rewritten from the old profile to the new one. */
export const PROFILE_PATHS_REWRITTEN_KEY = "profileMove.pathsRewritten";
/** Worktree folder under %USERPROFILE% for fresh installs; the old one keeps being used where it exists. */
export const WORKTREE_DIR = "loomwork-worktrees";
export const LEGACY_WORKTREE_DIR = "gl-worktrees";
/** Env vars with an old name that still works. The new name wins when both are set. */
export const ENV_SMOKE = "LOOMWORK_SMOKE";
export const LEGACY_ENV_SMOKE = "GREENLIGHT_SMOKE";
export const ENV_TEST_WORKERS = "LOOMWORK_TEST_WORKERS";
export const LEGACY_ENV_TEST_WORKERS = "GREENLIGHT_TEST_WORKERS";

// ---------- project-contract ----------
/**
 * Extra fields context:status may carry on top of ContextStatus (shared/wave.ts).
 * `legacySection`: CLAUDE.md only has the section 0.9.5 wrote under the old markers. It counts as installed but out of
 * date, so the banner offers the update, but it must not block planning.
 */
export interface ProjectContractContextStatus {
  legacySection?: boolean;
}
/** What context:install returns: the project-relative paths it changed, and a note when it left old files alone. */
export interface ProjectContractInstallResult {
  changed: string[];
  note?: string;
}

// ---------- rebrand ----------
/**
 * Installer names on a release, preferred first (electron-builder.yml `nsis.artifactName`). Releases from 0.9.6 to
 * 1.0.0 carry both: 0.9.5 only knows the old name, so CI uploads a copy under it.
 */
export const UPDATE_ASSET_PATTERNS = ["Loomwork-Setup-*.exe", "Greenlight-Studio-Setup-*.exe"] as const;
/** Setting set when the user dismisses the one-time "Greenlight Studio is now Loomwork" note. */
export const RENAMED_NOTE_DISMISSED_KEY = "rebrand.renamedNoteDismissed";
/** The one-time note shown after a 0.9.5 profile was moved (profile-move wrote PROFILE_MOVED_MARKER). */
export const RENAMED_NOTE_TEXT = `${LEGACY_PRODUCT_NAME} is now ${PRODUCT_NAME}. Your projects and settings came with it.`;
/** rebrand: the renamed note. `show` is true only after a move from the old profile, until dismissed. */
export interface RenamedNoteApi {
  renamedNote(): Promise<{ show: boolean }>;
  renamedNoteDismiss(): Promise<void>;
}
export const RenamedNoteChannels = {
  get: "rebrand:renamedNote",
  dismiss: "rebrand:renamedNoteDismiss",
} as const;
/** PLAN_FINISHED_CLOSED_NOTE (wave9) as 0.9.5 stored it in settings. Frozen old text, still recognised. */
export const LEGACY_PLAN_FINISHED_CLOSED_NOTE = "Finished while Greenlight was closed";
