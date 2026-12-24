import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { UPDATE_MIN_BYTES, UPDATE_NEEDS_GH, UpdateDownloadChannels, type UpdateDownloadState } from "@shared/wave12";
import { UPDATES_REPO_URL } from "@shared/wave9";
import { MAC_ASSET_PATTERN, noMacDownload } from "@shared/wave16";
import { checkInstaller, createUpdateDownloader, DOWNLOAD_ERRORS, ghDownloadArgs, installerMatches, type LatestInfo, type UpdateDownloaderDeps } from "./download";
import { countRunningWorkers, registerUpdateDownloadIpc } from "./ipc";
import { fakeGh } from "./testkit";

const BIG = UPDATE_MIN_BYTES + 1024;
const NAME = "Loomwork-Setup-0.9.5.exe";
/** rebrand: the name 0.9.5 and earlier releases used (and copies on releases up to 1.0.0). */
const LEGACY_NAME = "Greenlight-Studio-Setup-0.9.5.exe";
const good = { FAKE_GH_ASSET: NAME, FAKE_GH_SIZE: String(BIG) };
const latest = (over: Partial<LatestInfo> = {}): LatestInfo => ({
  available: true,
  latest: "0.9.5",
  latestTag: "v0.9.5",
  releaseUrl: "https://github.com/mattyhill412/loomwork/releases/tag/v0.9.5",
  ...over,
});

function setup(ghEnv: Record<string, string> | null, over: Partial<UpdateDownloaderDeps> = {}) {
  const root = mkdtempSync(join(tmpdir(), "gl-upd-"));
  const dir = join(root, "greenlight-updates");
  const rec = join(root, "gh.jsonl");
  const emitted: UpdateDownloadState[] = [];
  const d = {
    latest: () => latest(),
    repoUrl: UPDATES_REPO_URL,
    dir,
    findGh: async () => (ghEnv ? fakeGh({ FAKE_GH_RECORD: rec, ...ghEnv }) : null),
    openExternal: vi.fn(),
    showItem: vi.fn(),
    spawnDetached: vi.fn(),
    quit: vi.fn(),
    platform: "win32",
    openPath: vi.fn(async () => ""),
    runningWorkers: () => 0,
    emit: (s: UpdateDownloadState) => void emitted.push(s),
    now: () => new Date("2026-11-22T12:00:00Z"),
    ...over,
  };
  const calls = (): string[][] =>
    existsSync(rec)
      ? readFileSync(rec, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as string[])
      : [];
  return { svc: createUpdateDownloader(d), d, dir, emitted, calls };
}

describe("installer checks", () => {
  it("the name must match the version", () => {
    expect(installerMatches(NAME, "0.9.5")).toBe(true);
    expect(installerMatches("Greenlight-Studio-Setup-0.9.5-a.exe", "0.9.5a")).toBe(true);
    expect(installerMatches("Greenlight-Studio-Setup-0.9.4.exe", "0.9.5")).toBe(false);
    expect(installerMatches("Greenlight-Studio-Setup-0.91.5.exe", "0.9.15")).toBe(false);
    expect(installerMatches("evil.exe", "0.9.5")).toBe(false);
    expect(installerMatches(LEGACY_NAME, "0.9.5")).toBe(true);
    expect(installerMatches("Loomwork-Setup-0.9.6-b.exe", "0.9.6b")).toBe(true);
    expect(installerMatches("Loomwork-Setup-0.9.4.exe", "0.9.5")).toBe(false);
  });
  it("gh args: the installer only, into the folder, overwriting", () => {
    expect(ghDownloadArgs("v0.9.5", "o/r", "D:\\t")).toEqual(["release", "download", "v0.9.5", "-R", "o/r", "-p", "Loomwork-Setup-*.exe", "-D", "D:\\t", "--clobber"]);
    expect(ghDownloadArgs("v0.9.5", "o/r", "D:\\t", "Greenlight-Studio-Setup-*.exe")).toContain("Greenlight-Studio-Setup-*.exe");
    expect(() => ghDownloadArgs("--help", "o/r", "D:\\t")).toThrow();
  });
  it("rebrand: prefers the Loomwork installer when the folder holds both names", () => {
    const dir = mkdtempSync(join(tmpdir(), "gl-chk-"));
    writeFileSync(join(dir, LEGACY_NAME), "x");
    writeFileSync(join(dir, NAME), "x");
    expect(checkInstaller(dir, "0.9.5", 0)).toMatchObject({ ok: true, file: join(dir, NAME) });
  });
  it("a small file fails the size check", () => {
    const dir = mkdtempSync(join(tmpdir(), "gl-chk-"));
    writeFileSync(join(dir, NAME), "tiny");
    expect(checkInstaller(dir, "0.9.5")).toEqual({ ok: false, error: DOWNLOAD_ERRORS.tooSmall(0) });
  });
});

describe("download", () => {
  it("runs gh release download with the right arguments, then checks the file", async () => {
    const { svc, dir, calls, emitted } = setup(good);
    const s = await svc.download();
    expect(s).toMatchObject({ phase: "downloaded", version: "0.9.5", sizeBytes: BIG, error: null, file: join(dir, NAME) });
    expect(calls()).toEqual([
      ["auth", "status", "--hostname", "github.com"],
      ["release", "download", "v0.9.5", "-R", "mattyhill412/loomwork", "-p", "Loomwork-Setup-*.exe", "-D", dir, "--clobber"],
    ]);
    expect(emitted.map((e) => e.phase)).toEqual(["downloading", "downloaded"]);
    expect(emitted[0]!.startedAt).toBe("2026-11-22T12:00:00.000Z");
    await svc.download(); // a second click reuses the file
    expect(calls()).toHaveLength(2);
  });

  it("overlapping clicks share one download", async () => {
    const { svc, calls } = setup(good);
    await Promise.all([svc.download(), svc.download()]);
    expect(calls().filter((c) => c[0] === "release")).toHaveLength(1);
  });

  it("deletes older installers in the folder first", async () => {
    const { svc, dir } = setup(good);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "Greenlight-Studio-Setup-0.9.4.exe"), "old");
    await svc.download();
    expect(existsSync(join(dir, "Greenlight-Studio-Setup-0.9.4.exe"))).toBe(false);
    expect(existsSync(join(dir, NAME))).toBe(true);
  });

  it("no gh: opens the release page with the sign-in line", async () => {
    const { svc, d } = setup(null);
    expect(await svc.download()).toMatchObject({ phase: "browser", error: UPDATE_NEEDS_GH, version: "0.9.5" });
    expect(d.openExternal).toHaveBeenCalledWith(latest().releaseUrl);
  });

  it("signed-out gh: opens the release page and never downloads", async () => {
    const { svc, d, calls } = setup({ ...good, FAKE_GH_AUTH: "out" });
    expect((await svc.download()).phase).toBe("browser");
    expect(d.openExternal).toHaveBeenCalled();
    expect(calls().map((c) => c[0])).toEqual(["auth"]);
  });

  it("a small download fails the size check and is deleted", async () => {
    const { svc, dir } = setup({ FAKE_GH_ASSET: NAME, FAKE_GH_SIZE: "1000" });
    expect(await svc.download()).toMatchObject({ phase: "failed", error: DOWNLOAD_ERRORS.tooSmall(0) });
    expect(existsSync(join(dir, NAME))).toBe(false);
  });

  it("a file for another version fails the name check", async () => {
    const { svc } = setup({ FAKE_GH_ASSET: "Loomwork-Setup-0.9.4.exe", FAKE_GH_SIZE: String(BIG) });
    expect(await svc.download()).toMatchObject({ phase: "failed", error: DOWNLOAD_ERRORS.wrongName("0.9.5") });
  });

  it("rebrand: a release with only the old installer name downloads that one", async () => {
    const { svc, dir, calls } = setup({ FAKE_GH_ASSET: LEGACY_NAME, FAKE_GH_SIZE: String(BIG) });
    expect(await svc.download()).toMatchObject({ phase: "downloaded", file: join(dir, LEGACY_NAME) });
    expect(calls().filter((c) => c[0] === "release").map((c) => c[c.indexOf("-p") + 1])).toEqual(["Loomwork-Setup-*.exe", "Greenlight-Studio-Setup-*.exe"]);
  });

  it("rebrand: a release with both names downloads only the Loomwork installer", async () => {
    const { svc, dir, calls } = setup({ FAKE_GH_ASSET: `${LEGACY_NAME},${NAME}`, FAKE_GH_SIZE: String(BIG) });
    expect(await svc.download()).toMatchObject({ phase: "downloaded", file: join(dir, NAME) });
    expect(calls().filter((c) => c[0] === "release")).toHaveLength(1);
    expect(existsSync(join(dir, LEGACY_NAME))).toBe(false);
  });

  it("gh failing, or a release with no installer", async () => {
    expect(await setup({ FAKE_GH_EXIT: "1" }).svc.download()).toMatchObject({ phase: "failed", error: DOWNLOAD_ERRORS.failed });
    expect(await setup({}).svc.download()).toMatchObject({ phase: "failed", error: DOWNLOAD_ERRORS.noAsset });
  });

  it("nothing to download when up to date", async () => {
    const { svc, calls } = setup(good, { latest: () => latest({ available: false }) });
    expect(await svc.download()).toMatchObject({ phase: "failed", error: DOWNLOAD_ERRORS.notAvailable });
    expect(calls()).toEqual([]);
  });

  it("off under smoke: never downloads or installs", async () => {
    const { svc, calls, d } = setup(good, { enabled: false });
    expect((await svc.download()).phase).toBe("idle");
    await expect(svc.install()).rejects.toThrow();
    expect(calls()).toEqual([]);
    expect(d.spawnDetached).not.toHaveBeenCalled();
  });

  it("finds an installer kept from an earlier session", () => {
    const { svc, dir } = setup({});
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, NAME), Buffer.alloc(BIG));
    expect(svc.state()).toMatchObject({ phase: "downloaded", file: join(dir, NAME) });
  });

  it("a download for an older release no longer counts once a newer one is out", async () => {
    let l = latest();
    const { svc } = setup(good, { latest: () => l });
    await svc.download();
    l = latest({ latest: "0.9.6", latestTag: "v0.9.6" });
    expect(svc.state().phase).toBe("idle");
  });
});

describe("install", () => {
  it("refuses before a download", async () => {
    const { svc, d } = setup({});
    await expect(svc.install()).rejects.toThrow("Download the update first.");
    expect(d.spawnDetached).not.toHaveBeenCalled();
    expect(d.quit).not.toHaveBeenCalled();
  });

  it("starts the (faked) installer detached, then quits", async () => {
    const order: string[] = [];
    const { svc, dir } = setup(good, { spawnDetached: (exe: string) => void order.push(`spawn ${exe}`), quit: () => void order.push("quit") });
    await svc.download();
    await svc.install();
    expect(order).toEqual([`spawn ${join(dir, NAME)}`, "quit"]);
  });

  it("re-checks the file: a damaged installer is never started", async () => {
    const { svc, d, dir } = setup(good);
    await svc.download();
    writeFileSync(join(dir, NAME), "truncated");
    await expect(svc.install()).rejects.toThrow(/incomplete/);
    expect(d.spawnDetached).not.toHaveBeenCalled();
    expect(svc.state().phase).toBe("failed");
  });

  it("reports running workers for the warning", () => {
    expect(setup({}, { runningWorkers: () => 3 }).svc.installCheck()).toEqual({ runningWorkers: 3 });
    const registry = {
      list: () => [
        { id: "worker-1", status: "running" },
        { id: "worker-2", status: "queued" },
        { id: "worker-3", status: "done" },
        { id: "chat-1", status: "running" },
      ],
    };
    expect(countRunningWorkers(registry)).toBe(2);
  });

  it("Show in folder shows the downloaded file", async () => {
    const { svc, d, dir } = setup(good);
    svc.showDownloaded();
    expect(d.showItem).not.toHaveBeenCalled();
    await svc.download();
    svc.showDownloaded();
    expect(d.showItem).toHaveBeenCalledWith(join(dir, NAME));
  });
});

describe("on a Mac", () => {
  const DMG = "Loomwork-0.9.5-mac-arm64.dmg";
  const both = { FAKE_GH_ASSET: `${NAME},${DMG}`, FAKE_GH_SIZE: String(BIG) };
  const darwin = { platform: "darwin" };

  it("matches the .dmg by version, and each platform ignores the other's file", () => {
    expect(installerMatches(DMG, "0.9.5", "darwin")).toBe(true);
    expect(installerMatches(DMG, "0.9.6", "darwin")).toBe(false);
    expect(installerMatches("Loomwork-0.9.5-mac-x64.dmg", "0.9.5", "darwin")).toBe(false);
    expect(installerMatches(NAME, "0.9.5", "darwin")).toBe(false);
    expect(installerMatches(DMG, "0.9.5", "win32")).toBe(false);
  });

  it("downloads only the .dmg on a Mac and only the .exe on Windows", async () => {
    const m = setup(both, darwin);
    expect(await m.svc.download()).toMatchObject({ phase: "downloaded", file: join(m.dir, DMG) });
    expect(m.calls().filter((c) => c[0] === "release").map((c) => c[c.indexOf("-p") + 1])).toEqual([MAC_ASSET_PATTERN]);
    expect(existsSync(join(m.dir, NAME))).toBe(false);
    const w = setup(both);
    expect(await w.svc.download()).toMatchObject({ phase: "downloaded", file: join(w.dir, NAME) });
    expect(existsSync(join(w.dir, DMG))).toBe(false);
  });

  it("Windows never picks a .dmg, even when it's the only file", async () => {
    expect(await setup({ ...both, FAKE_GH_ASSET: DMG }).svc.download()).toMatchObject({ phase: "failed", error: DOWNLOAD_ERRORS.noAsset });
  });

  it("a release without a .dmg says so without failing, until a newer release is out", async () => {
    let l = latest();
    const { svc, emitted } = setup(good, { ...darwin, latest: () => l });
    expect(await svc.download()).toMatchObject({ phase: "idle", version: "0.9.5", error: noMacDownload("0.9.5") });
    expect(emitted.map((e) => e.phase)).toEqual(["downloading", "idle"]);
    expect(svc.state().error).toBe(noMacDownload("0.9.5"));
    l = latest({ latest: "0.9.6", latestTag: "v0.9.6" });
    expect(svc.state().error).toBeNull();
  });

  it("checks the size and the version, and a real failure still says it failed", async () => {
    expect(await setup({ ...both, FAKE_GH_SIZE: "1000" }, darwin).svc.download()).toMatchObject({ phase: "failed", error: DOWNLOAD_ERRORS.tooSmall(0) });
    expect(await setup({ ...both, FAKE_GH_ASSET: "Loomwork-0.9.4-mac-arm64.dmg" }, darwin).svc.download()).toMatchObject({ phase: "failed", error: DOWNLOAD_ERRORS.wrongName("0.9.5") });
    expect(await setup({ FAKE_GH_EXIT: "1" }, darwin).svc.download()).toMatchObject({ phase: "failed", error: DOWNLOAD_ERRORS.failed });
  });

  it("Install opens the .dmg; it never runs it and never quits", async () => {
    const { svc, d, dir } = setup(both, darwin);
    await svc.download();
    await svc.install();
    expect(d.openPath).toHaveBeenCalledWith(join(dir, DMG));
    expect(d.spawnDetached).not.toHaveBeenCalled();
    expect(d.quit).not.toHaveBeenCalled();
  });

  it("says why when the .dmg can't be opened", async () => {
    const { svc } = setup(both, { ...darwin, openPath: async () => "No application" });
    await svc.download();
    await expect(svc.install()).rejects.toThrow("Couldn't open the download. No application");
  });
});

describe("ipc", () => {
  it("registers every invoke channel", () => {
    const handled: string[] = [];
    registerUpdateDownloadIpc({ handle: (c) => void handled.push(c) }, setup({}).svc);
    expect(handled.sort()).toEqual(Object.values(UpdateDownloadChannels).filter((c) => c !== UpdateDownloadChannels.update).sort());
  });
});
