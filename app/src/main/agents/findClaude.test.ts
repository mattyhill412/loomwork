import { describe, expect, it, vi } from "vitest";
import { findClaude, type FindClaudeDeps } from "./findClaude";

const deps = (o: Partial<FindClaudeDeps>): FindClaudeDeps => ({
  where: async () => [],
  exists: () => false,
  homedir: () => "C:\\Users\\u",
  version: async () => "2.1.330 (Claude Code)",
  platform: "win32",
  ...o,
});

describe("findClaude", () => {
  it("prefers the first .exe on PATH and reports its version", async () => {
    const version = vi.fn(async (_p: string) => "2.1.330 (Claude Code)");
    const r = await findClaude(
      deps({ where: async () => ["C:\\npm\\claude", "C:\\npm\\claude.cmd", "C:\\bin\\claude.exe"], exists: () => true, version }),
    );
    expect(r).toEqual({ found: true, path: "C:\\bin\\claude.exe", version: "2.1.330 (Claude Code)" });
    expect(version).toHaveBeenCalledWith("C:\\bin\\claude.exe");
  });

  it("falls back to %USERPROFILE%\\.local\\bin\\claude.exe", async () => {
    const r = await findClaude(deps({ exists: (p) => p.endsWith("claude.exe") }));
    expect(r).toMatchObject({ found: true, path: expect.stringMatching(/\.local[\\/]bin[\\/]claude\.exe$/) });
  });

  it("reports what it searched when nothing is found", async () => {
    const r = await findClaude(deps({ where: async () => ["C:\\npm\\claude.cmd"] }));
    expect(r.found).toBe(false);
    if (!r.found) expect(r.searched).toEqual(["C:\\npm\\claude.cmd", "C:\\Users\\u\\.local\\bin\\claude.exe", "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"]);
  });

  it("finds WinGet's link when PATH and .local miss", async () => {
    const env = { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local", APPDATA: "C:\\Users\\u\\AppData\\Roaming" };
    const winget = "C:\\Users\\u\\AppData\\Local\\Microsoft\\WinGet\\Links\\claude.exe";
    const r = await findClaude(deps({ env, exists: (p) => p === winget }));
    expect(r).toMatchObject({ found: true, path: winget });
  });

  it("finds an npm global install's native claude.exe under %APPDATA%\\npm, never the .cmd shim", async () => {
    const env = { APPDATA: "C:\\Users\\u\\AppData\\Roaming" };
    const npmExe = "C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe";
    const r = await findClaude(deps({ env, where: async () => ["C:\\Users\\u\\AppData\\Roaming\\npm\\claude.cmd"], exists: (p) => p === npmExe || p.endsWith(".cmd") }));
    expect(r).toMatchObject({ found: true, path: npmExe });
  });

  it("prefers the native installer over an npm install", async () => {
    const env = { APPDATA: "C:\\Users\\u\\AppData\\Roaming" };
    const r = await findClaude(deps({ env, exists: () => true }));
    expect(r).toMatchObject({ found: true, path: "C:\\Users\\u\\.local\\bin\\claude.exe" });
  });

  it("on a Mac looks in PATH, the native installer, Homebrew on both prefixes and npm's global folder", async () => {
    const mac = (o: Partial<FindClaudeDeps>) => findClaude(deps({ platform: "darwin", homedir: () => "/Users/u", ...o }));
    const usual = ["/Users/u/.local/bin/claude", "/opt/homebrew/bin/claude", "/usr/local/bin/claude", "/Users/u/.npm-global/bin/claude"];
    expect(await mac({})).toEqual({ found: false, searched: usual });
    for (const path of usual) expect(await mac({ exists: (p) => p === path })).toMatchObject({ found: true, path });
    expect(await mac({ where: async () => ["/x/claude"], exists: () => true })).toMatchObject({ path: "/x/claude" });
  });

  it("survives a failing PATH lookup and a failing --version", async () => {
    const r = await findClaude(
      deps({
        where: async () => Promise.reject(new Error("boom")),
        exists: () => true,
        version: async () => Promise.reject(new Error("x")),
      }),
    );
    expect(r).toMatchObject({ found: true, version: null });
  });
});
