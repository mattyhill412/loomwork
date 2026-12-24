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
