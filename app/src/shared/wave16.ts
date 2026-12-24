// Wave 16 contract (v0.9.9, the first Mac wave). Append-only. One section per task: add your types ONLY inside your own section.
// Scope: the basic app on Apple Silicon. Unity projects on Mac come in a later wave.

// ---------- shared (commander) ----------
/** Loomwork's supported desktops. Anything that isn't a Mac keeps the Windows behaviour and wording. */
export type DesktopOs = "windows" | "mac";
/** `platform` is process.platform in main, or AppInfo.platform in the renderer. */
export const desktopOs = (platform: string): DesktopOs => (platform === "darwin" ? "mac" : "windows");
/** The terminal app that fix steps tell people to open. */
export const terminalName = (platform: string): string => (desktopOs(platform) === "mac" ? "Terminal" : "PowerShell");
/** Shown wherever a Unity run (check, tests, build, model export) is asked for on a Mac. */
export const UNITY_ON_MAC_NOTE = "Unity projects aren't supported on Mac yet. Everything else in Loomwork works.";
/** The Mac installer's file name on a release (electron-builder.yml `mac.artifactName`). */
export const MAC_ASSET_PATTERN = "Loomwork-*-mac-arm64.dmg";

// ---------- mac-core ----------

// ---------- mac-ship ----------
/** What the text calls the user's machine: "this PC" / "this Mac". */
export const deviceName = (platform: string): string => (desktopOs(platform) === "mac" ? "Mac" : "PC");
/** The Install confirmation on a Mac: nothing is replaced automatically, the user drags the new app over the old one. */
export const UPDATE_INSTALL_MAC_NOTE = "This opens the download. Then quit Loomwork and drag the new one to Applications, replacing the old one. Your projects and settings are kept.";
/** Shown once the downloaded .dmg is open. */
export const UPDATE_OPENED_MAC_NOTE = "The download is open. Quit Loomwork, then drag the new one to Applications.";
/** A release that has no .dmg (yet). Not a failure. */
export const noMacDownload = (version: string): string => `There's no Mac download for ${version} yet.`;
