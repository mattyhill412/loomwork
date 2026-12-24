import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import type { ClaudeInfo } from "@shared/ipc";
import { execCapture, runClaude } from "./exec";

export interface FindClaudeDeps {
  /** PATH lookup; returns candidate paths in order (like `where claude`). */
  where(): Promise<string[]>;
  exists(path: string): boolean;
  homedir(): string;
  /** Returns the trimmed output of `<path> --version`, or null on failure. */
  version(path: string): Promise<string | null>;
  platform: NodeJS.Platform;
  /** Environment for %APPDATA% / %LOCALAPPDATA%. Optional so older callers and tests keep working. */
  env?: NodeJS.ProcessEnv;
}

export const defaultFindClaudeDeps: FindClaudeDeps = {
  async where() {
    const r = process.platform === "win32" ? await execCapture("where", ["claude"], { timeoutMs: 10_000 }) : await execCapture("which", ["-a", "claude"], { timeoutMs: 10_000 });
    return r.code === 0 ? r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  },
  exists: (p) => existsSync(p),
  homedir: () => homedir(),
  async version(path) {
    const r = await runClaude({ path }, ["--version"], 15_000);
    return r.code === 0 ? r.stdout.trim() || null : null;
  },
  platform: process.platform,
  env: process.env,
};

/** The npm package's native binary, next to an npm global shim folder (e.g. %APPDATA%\npm). */
const npmNative = (dir: string): string => win32.join(dir, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");

/**
 * Locates the user's installed claude executable, in order:
 * 1. PATH (`where claude`), .exe entries only;
 * 2. the native installer's %USERPROFILE%\.local\bin\claude.exe;
 * 3. WinGet's %LOCALAPPDATA%\Microsoft\WinGet\Links\claude.exe;
 * 4. an npm global install: the package's native claude.exe beside each claude.cmd shim on PATH, and under %APPDATA%\npm.
 * On a Mac: PATH (`which -a claude`), then the native installer's ~/.local/bin, Homebrew and npm global on both prefixes
 * (/opt/homebrew/bin, /usr/local/bin), and ~/.npm-global/bin (the usual npm prefix without sudo).
 * On Windows only .exe is accepted, because we spawn without a shell (a .cmd shim would need one).
 */
export async function findClaude(deps: FindClaudeDeps = defaultFindClaudeDeps): Promise<ClaudeInfo> {
  const fromPath = await deps.where().catch(() => [] as string[]);
  const win = deps.platform === "win32";
  const { dirname, join } = win ? win32 : posix;
  const usable = (p: string): boolean => (win ? p.toLowerCase().endsWith(".exe") : true);
  const local = win ? join(deps.homedir(), ".local", "bin", "claude.exe") : join(deps.homedir(), ".local", "bin", "claude");
  const extra: string[] = [];
  if (win) {
    const env = deps.env ?? {};
    if (env.LOCALAPPDATA) extra.push(join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", "claude.exe"));
    const shimDirs = fromPath.filter((p) => /\.cmd$/i.test(p)).map((p) => dirname(p));
    if (env.APPDATA) shimDirs.push(join(env.APPDATA, "npm"));
    extra.push(...shimDirs.map(npmNative));
  } else if (deps.platform === "darwin") {
    extra.push("/opt/homebrew/bin/claude", "/usr/local/bin/claude", join(deps.homedir(), ".npm-global", "bin", "claude"));
  }
  const candidates = [...new Set([...fromPath.filter(usable), local, ...extra])];
  for (const p of candidates) {
    if (!deps.exists(p)) continue;
    return { found: true, path: p, version: await deps.version(p).catch(() => null) };
  }
  return { found: false, searched: [...new Set([...fromPath, local, ...extra])] };
}
