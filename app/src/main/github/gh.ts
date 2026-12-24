// The one helper every `gh` (GitHub CLI) call goes through.
// Rules: Greenlight never stores, reads, asks for or shows a GitHub token or password. Sign-in happens in the user's own
// terminal with `gh auth login`. Greenlight only runs `gh auth status` and keeps the signed-in state and the login.
// It never runs `gh auth token` or `gh auth login`, and never reads gh's hosts.yml.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import type { GithubStatus } from "@shared/wave12";
import { PRODUCT_NAME } from "@shared/wave14";
import { pathPending } from "../paths/shellPath";

/** How to start gh. In the app: { path: "...\gh.exe" }. In tests: node + the fake gh script. */
export interface GhCommand {
  path: string;
  prefixArgs?: string[];
  env?: NodeJS.ProcessEnv;
}

export interface GhResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** True when gh was killed because it ran past the time limit. */
  timedOut: boolean;
  error?: string;
}

/** Set on every gh call: never prompt (there's no terminal), never print update notices. */
export const GH_ENV = {
  GH_PROMPT_DISABLED: "1",
  GH_NO_UPDATE_NOTIFIER: "1",
  GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
  GH_SPINNER_DISABLED: "1",
  NO_COLOR: "1",
} as const;

export const GH_TIMEOUT_MS = 30_000;

export class GhRefusedError extends Error {
  readonly name = "GhRefusedError";
}

/** Only `gh auth status` is allowed under `gh auth`: never token, login, refresh or setup-git. */
export function assertAllowedGhArgs(args: readonly string[]): void {
  const first = args.find((a) => !a.startsWith("-"));
  if (first !== "auth") return;
  const sub = args.slice(args.indexOf("auth") + 1).find((a) => !a.startsWith("-"));
  if (sub !== "status") throw new GhRefusedError(`${PRODUCT_NAME} doesn't run "gh auth ${sub ?? ""}". Sign in from your own terminal with gh auth login.`);
}

/** Runs gh without a shell, with the no-prompt env and a time limit. Resolves (never rejects) unless the args are refused. */
export function runGh(cmd: GhCommand, args: string[], opts: { timeoutMs?: number } = {}): Promise<GhResult> {
  assertAllowedGhArgs(args);
  const wait = pathPending();
  if (wait) return wait.then(() => runGh(cmd, args, opts));
  const timeout = opts.timeoutMs ?? GH_TIMEOUT_MS;
  return new Promise((resolve) => {
    execFile(
      cmd.path,
      [...(cmd.prefixArgs ?? []), ...args],
      { timeout, killSignal: "SIGKILL", windowsHide: true, env: { ...process.env, ...cmd.env, ...GH_ENV }, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const e = err as (Error & { code?: unknown; killed?: boolean; signal?: string | null }) | null;
        const timedOut = !!e && (e.killed === true || !!e.signal) && typeof e.code !== "number";
        const code = e ? (typeof e.code === "number" ? e.code : null) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr), timedOut, ...(e ? { error: timedOut ? `gh took longer than ${Math.round(timeout / 1000)} seconds` : e.message } : {}) });
      },
    );
  });
}

export type GhJson<T> = { ok: true; data: T } | { ok: false; result: GhResult; message: string };

/** The first useful line of gh's error output, for a plain-English message. Never includes stdout. */
export function ghErrorLine(r: GhResult): string {
  if (r.timedOut) return r.error ?? "gh took too long";
  const line = r.stderr.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  return line ?? r.error ?? `gh exited ${r.code}`;
}

/** Runs gh with `--json` style args and parses stdout. */
export async function runGhJson<T>(cmd: GhCommand, args: string[], opts: { timeoutMs?: number } = {}): Promise<GhJson<T>> {
  const r = await runGh(cmd, args, opts);
  if (r.code !== 0) return { ok: false, result: r, message: ghErrorLine(r) };
  try {
    return { ok: true, data: JSON.parse(r.stdout) as T };
  } catch {
    return { ok: false, result: r, message: `gh gave an answer ${PRODUCT_NAME} couldn't read` };
  }
}

// ---------- finding gh ----------

export type GhInfo = { found: true; path: string } | { found: false; searched: string[] };

export interface FindGhDeps {
  /** PATH lookup; candidate paths in order (like `where gh`). */
  where(): Promise<string[]>;
  exists(path: string): boolean;
  homedir(): string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
}

export const defaultFindGhDeps: FindGhDeps = {
  where: async () => {
    await pathPending();
    return new Promise((resolve) => {
      const [file, args] = process.platform === "win32" ? ["where", ["gh"]] : ["which", ["-a", "gh"]];
      execFile(file, args, { timeout: 10_000, windowsHide: true }, (err, stdout) =>
        resolve(err ? [] : String(stdout).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)),
      );
    });
  },
  exists: (p) => existsSync(p),
  homedir: () => homedir(),
  platform: process.platform,
  env: process.env,
};

/**
 * Locates the user's installed gh, in order: PATH (.exe only on Windows, since we spawn without a shell), then the usual
 * install folders: the MSI / winget machine install (Program Files\GitHub CLI), a per-user winget install
 * (%LOCALAPPDATA%\Programs\GitHub CLI), WinGet's Links folder and Scoop's shims. Elsewhere: Homebrew and /usr/bin.
 */
export async function findGh(deps: FindGhDeps = defaultFindGhDeps): Promise<GhInfo> {
  const fromPath = await deps.where().catch(() => [] as string[]);
  const win = deps.platform === "win32";
  const { join } = win ? win32 : posix;
  const extra: string[] = [];
  if (win) {
    const env = deps.env;
    for (const pf of [env["ProgramFiles"], env["ProgramW6432"], env["ProgramFiles(x86)"]]) if (pf) extra.push(join(pf, "GitHub CLI", "gh.exe"));
    if (env["LOCALAPPDATA"]) {
      extra.push(join(env["LOCALAPPDATA"], "Programs", "GitHub CLI", "gh.exe"));
      extra.push(join(env["LOCALAPPDATA"], "Microsoft", "WinGet", "Links", "gh.exe"));
    }
    extra.push(join(deps.homedir(), "scoop", "shims", "gh.exe"));
  } else {
    extra.push("/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh");
  }
  const usable = (p: string): boolean => (win ? p.toLowerCase().endsWith(".exe") : true);
  const candidates = [...new Set([...fromPath.filter(usable), ...extra])];
  for (const p of candidates) if (deps.exists(p)) return { found: true, path: p };
  return { found: false, searched: [...new Set([...fromPath, ...extra])] };
}

// ---------- sign-in state ----------

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/**
 * Reads `gh auth status --hostname github.com` output (stdout and stderr together) and keeps only whether the active
 * github.com account is signed in, and its login. Handles both "account <login>" (gh 2.40+) and "as <login>" (older).
 * Everything else in the text (token hints, scopes, protocol) is dropped here and never returned.
 */
export function parseGhAuthStatus(text: string): { signedIn: boolean; login?: string } {
  interface Block {
    ok: boolean;
    login?: string;
    active: boolean;
  }
  const blocks: Block[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const m = /(Logged in|Failed to log in) to github\.com (?:account|as) (\S+)/i.exec(line);
    if (m) {
      const login = m[2].replace(/[()]/g, "");
      blocks.push({ ok: /^logged in$/i.test(m[1]), active: false, ...(LOGIN.test(login) ? { login } : {}) });
      continue;
    }
    if (blocks.length && /Active account:\s*true/i.test(line)) blocks[blocks.length - 1].active = true;
  }
  const chosen = blocks.find((b) => b.active) ?? blocks[0];
  if (!chosen || !chosen.ok) return { signedIn: false };
  return chosen.login ? { signedIn: true, login: chosen.login } : { signedIn: true };
}

/** Whether gh is installed and signed in to github.com. Runs `gh auth status` only. */
export async function ghStatus(locate: () => Promise<GhCommand | null>, opts: { timeoutMs?: number } = {}): Promise<GithubStatus> {
  const cmd = await locate().catch(() => null);
  if (!cmd) return { installed: false, signedIn: false };
  const r = await runGh(cmd, ["auth", "status", "--hostname", "github.com"], { timeoutMs: opts.timeoutMs ?? 20_000 });
  if (r.code === null && !r.timedOut && /ENOENT/.test(r.error ?? "")) return { installed: false, signedIn: false };
  const parsed = parseGhAuthStatus(`${r.stdout}\n${r.stderr}`);
  // Copy just the two fields: nothing else from gh's output leaves this function.
  return parsed.signedIn ? { installed: true, signedIn: true, ...(parsed.login ? { login: parsed.login } : {}) } : { installed: true, signedIn: false };
}

/** The app's locator: the gh found on this machine, or null. */
export async function locateGh(deps: FindGhDeps = defaultFindGhDeps): Promise<GhCommand | null> {
  const info = await findGh(deps);
  return info.found ? { path: info.path } : null;
}
