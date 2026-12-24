// update-download: downloads the latest release's installer with the user's own GitHub CLI, checks it, and runs it
// on a confirmed click. Never auto-downloads or auto-installs. Without a signed-in gh, Download opens the release page.
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { UPDATE_MIN_BYTES, UPDATE_NEEDS_GH, type UpdateDownloadState, type UpdateInstallCheck } from "@shared/wave12";
import { ghStatus, runGh, type GhCommand } from "../github/gh";
import { githubSlug } from "../github/remote";
import { UPDATE_ASSET_PATTERNS } from "@shared/wave14";

export const DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000;

export const DOWNLOAD_ERRORS = {
  notAvailable: "There's no newer version to download.",
  failed: "The download didn't finish. Check your connection and try again.",
  noAsset: "That release has no installer to download yet.",
  wrongName: (v: string) => `The downloaded file isn't the installer for ${v}.`,
  tooSmall: (mb: number) => `The downloaded installer looks incomplete (${mb} MB). Try again.`,
} as const;

/** What the downloader needs from the update check. */
export interface LatestInfo {
  available: boolean;
  latest: string | null;
  latestTag: string | null;
  releaseUrl: string | null;
}

export interface UpdateDownloaderDeps {
  latest(): LatestInfo;
  repoUrl: string;
  /** app.getPath("temp")/greenlight-updates. */
  dir: string;
  findGh(): Promise<GhCommand | null>;
  openExternal(url: string): Promise<void> | void;
  showItem(path: string): void;
  /** Starts the installer detached so it outlives Greenlight. Faked in tests: the real installer never runs. */
  spawnDetached?(exe: string): void;
  quit(): void;
  runningWorkers(): number;
  emit?(s: UpdateDownloadState): void;
  now?(): Date;
  /** False under smoke: Download does nothing. */
  enabled?: boolean;
}

export interface UpdateDownloader {
  state(): UpdateDownloadState;
  download(): Promise<UpdateDownloadState>;
  installCheck(): UpdateInstallCheck;
  install(): Promise<void>;
  showDownloaded(): void;
}

export const realSpawnDetached = (exe: string): void => {
  spawn(exe, [], { detached: true, stdio: "ignore" }).unref();
};

/** rebrand: Loomwork-Setup-<v>.exe, or Greenlight-Studio-Setup-<v>.exe on releases up to 0.9.5 (and copies up to 1.0.0). */
const INSTALLER_RE = /^(?:Loomwork|Greenlight-Studio)-Setup-(.+)\.exe$/i;
const isNewName = (n: string): boolean => /^Loomwork-/i.test(n);
/** "0.9.5-a" and "0.9.5a" are the same version; dots stay so 0.9.15 and 0.91.5 differ. */
const normVersion = (v: string): string => v.toLowerCase().replace(/^v/, "").replace(/[-_]/g, "");

/** True when this file name is the installer for this version. */
export function installerMatches(name: string, version: string): boolean {
  const m = INSTALLER_RE.exec(name);
  return !!m && normVersion(m[1]) === normVersion(version);
}

export type InstallerCheck = { ok: true; file: string; sizeBytes: number } | { ok: false; error: string };

/** Finds and checks the installer for `version` in `dir`: the name matches and it's above UPDATE_MIN_BYTES. */
export function checkInstaller(dir: string, version: string, minBytes = UPDATE_MIN_BYTES): InstallerCheck {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return { ok: false, error: DOWNLOAD_ERRORS.noAsset };
  }
  const installers = names.filter((n) => INSTALLER_RE.test(n));
  if (!installers.length) return { ok: false, error: DOWNLOAD_ERRORS.noAsset };
  // The new name first, when a folder somehow holds both.
  const name = [...installers.filter(isNewName), ...installers.filter((n) => !isNewName(n))].find((n) => installerMatches(n, version));
  if (!name) return { ok: false, error: DOWNLOAD_ERRORS.wrongName(version) };
  const file = join(dir, name);
  const size = statSync(file).size;
  if (size <= minBytes) return { ok: false, error: DOWNLOAD_ERRORS.tooSmall(Math.round((size / 1024 / 1024) * 10) / 10) };
  return { ok: true, file, sizeBytes: size };
}

/** The gh call: the release's installer only, into `dir`, overwriting a partial one. `pattern` is one of UPDATE_ASSET_PATTERNS. */
export function ghDownloadArgs(tag: string, repo: string, dir: string, pattern: string = UPDATE_ASSET_PATTERNS[0]): string[] {
  if (!/^v[\w.-]+$/.test(tag)) throw new Error(`Not a version tag: ${JSON.stringify(tag)}`);
  return ["release", "download", tag, "-R", repo, "-p", pattern, "-D", dir, "--clobber"];
}

const idle = (): UpdateDownloadState => ({ phase: "idle", version: null, startedAt: null, file: null, sizeBytes: null, error: null });

export function createUpdateDownloader(deps: UpdateDownloaderDeps): UpdateDownloader {
  const now = deps.now ?? (() => new Date());
  const spawnDetached = deps.spawnDetached ?? realSpawnDetached;
  const enabled = deps.enabled ?? true;
  let current: UpdateDownloadState = idle();
  let inFlight: Promise<UpdateDownloadState> | null = null;
  let restored = false;

  const set = (s: UpdateDownloadState): UpdateDownloadState => {
    current = s;
    try {
      deps.emit?.(s);
    } catch {
      // a closed window shouldn't break the download
    }
    return s;
  };

  const state = (): UpdateDownloadState => {
    const l = deps.latest();
    // An installer kept from an earlier session for this latest version is ready to install.
    if (!restored && enabled && current.phase === "idle" && l.available && l.latest) {
      restored = true;
      const c = safeCheck(deps.dir, l.latest);
      if (c.ok) current = { phase: "downloaded", version: l.latest, startedAt: null, file: c.file, sizeBytes: c.sizeBytes, error: null };
    }
    // A finished download for an older release than the latest no longer counts.
    if (current.phase === "downloaded" && l.latest && current.version !== l.latest) return idle();
    return { ...current };
  };

  const toBrowser = async (version: string, url: string | null): Promise<UpdateDownloadState> => {
    if (url) await Promise.resolve(deps.openExternal(url)).catch(() => {});
    return set({ ...idle(), phase: "browser", version, error: UPDATE_NEEDS_GH });
  };

  const doDownload = async (): Promise<UpdateDownloadState> => {
    const l = deps.latest();
    if (!l.available || !l.latest || !l.latestTag) return set({ ...idle(), phase: "failed", error: DOWNLOAD_ERRORS.notAvailable });
    const version = l.latest;
    const s = state();
    if (s.phase === "downloaded" && s.version === version) return s;

    const gh = await deps.findGh().catch(() => null);
    const repo = githubSlug(deps.repoUrl);
    if (!gh || !repo) return toBrowser(version, l.releaseUrl);
    const auth = await ghStatus(async () => gh);
    if (!auth.signedIn) return toBrowser(version, l.releaseUrl);

    set({ ...idle(), phase: "downloading", version, startedAt: now().toISOString() });
    try {
      mkdirSync(deps.dir, { recursive: true });
      clearDir(deps.dir); // older installers and partial downloads
      // rebrand: the Loomwork installer first; a release that only has the old name gets that one (one download, never both).
      for (const pattern of UPDATE_ASSET_PATTERNS) {
        const r = await runGh(gh, ghDownloadArgs(l.latestTag, repo, deps.dir, pattern), { timeoutMs: DOWNLOAD_TIMEOUT_MS });
        if (r.code === 0) break;
        const noAsset = /no assets? (to download|match)/i.test(`${r.stderr}\n${r.stdout}`);
        if (noAsset && pattern !== UPDATE_ASSET_PATTERNS[UPDATE_ASSET_PATTERNS.length - 1]) continue;
        return set({ ...idle(), phase: "failed", version, error: noAsset ? DOWNLOAD_ERRORS.noAsset : DOWNLOAD_ERRORS.failed });
      }
      const c = checkInstaller(deps.dir, version);
      if (!c.ok) {
        clearDir(deps.dir);
        return set({ ...idle(), phase: "failed", version, error: c.error });
      }
      return set({ phase: "downloaded", version, startedAt: null, file: c.file, sizeBytes: c.sizeBytes, error: null });
    } catch {
      return set({ ...idle(), phase: "failed", version, error: DOWNLOAD_ERRORS.failed });
    }
  };

  return {
    state,
    download() {
      if (!enabled) return Promise.resolve(state());
      if (inFlight) return inFlight;
      inFlight = doDownload().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    installCheck: () => ({ runningWorkers: Math.max(0, deps.runningWorkers()) }),
    async install() {
      const s = state();
      if (!enabled || s.phase !== "downloaded" || !s.version) throw new Error("Download the update first.");
      // Check the file again: it sits in a temp folder that anything could have touched.
      const c = checkInstaller(deps.dir, s.version);
      if (!c.ok) {
        set({ ...idle(), phase: "failed", version: s.version, error: c.error });
        throw new Error(c.error);
      }
      spawnDetached(c.file);
      deps.quit();
    },
    showDownloaded() {
      const s = state();
      if (s.phase === "downloaded" && s.file) deps.showItem(s.file);
    },
  };
}

function safeCheck(dir: string, version: string): InstallerCheck {
  try {
    return checkInstaller(dir, version);
  } catch {
    return { ok: false, error: DOWNLOAD_ERRORS.noAsset };
  }
}

function clearDir(dir: string): void {
  for (const n of readdirSync(dir)) {
    try {
      rmSync(join(dir, n), { recursive: true, force: true });
    } catch {
      // in use; --clobber overwrites it anyway
    }
  }
}
