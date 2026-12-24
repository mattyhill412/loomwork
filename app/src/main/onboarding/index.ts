// First-run setup: is the user's own Claude Code installed and signed in, is git there, and does a tiny prompt work.
// Sign-in state comes only from `claude auth status`; Greenlight never reads Claude's credential files.
import { recordUsageTag } from "../usage/tags";
import { spawn } from "node:child_process";
import type { IpcMain } from "electron";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClaudeInfo, SignInStatus } from "@shared/ipc";
import { SetupChannels, type AgentTestResult, type SetupCheck } from "@shared/setup";
import { checkSignedIn } from "../agents/auth";
import { execCapture, killTree, type ClaudeCommand } from "../agents/exec";
import { findClaude } from "../agents/findClaude";
import { LineSplitter, parseLine } from "../agents/parser";
import { ownTree, TREE_SPAWN } from "../agents/processTree";
import { resolveGit } from "../git/macGit";
import { explainAgentFailure } from "./explain";
import { INSTALL_CLAUDE_FIX, INSTALL_GIT_FIX, SIGN_IN_FIX } from "./fixes";
import { PRODUCT_NAME } from "@shared/wave14";
import { deviceName } from "@shared/wave16";

export { explainAgentFailure } from "./explain";

/** The settings key for the first-run flag. true = done, false = show setup (Run setup again), missing = decide from projects. */
export const ONBOARDING_KEY = "onboarding.done";
export const TEST_PROMPT = `Reply with exactly: ${PRODUCT_NAME} connected`;
export const EXPECTED_REPLY = `${PRODUCT_NAME} connected`;
export const TEST_TIMEOUT_MS = 60_000;

export interface OnboardingStore {
  settings: { get<T = unknown>(key: string): T | null; set(key: string, value: unknown): void };
  projects: { list(): unknown[] };
}

export interface OnboardingDeps {
  store: OnboardingStore;
  findClaude?: () => Promise<ClaudeInfo>;
  /** Turns a found claude path into how to start it (tests: the fake claude). */
  command?: (path: string) => ClaudeCommand;
  signedIn?: (cmd: ClaudeCommand) => Promise<SignInStatus>;
  /** `git --version` output, or null when git isn't installed. */
  gitVersion?: () => Promise<string | null>;
  testTimeoutMs?: number;
  tempRoot?: string;
}

export interface Onboarding {
  onboardingState(): Promise<{ done: boolean }>;
  onboardingComplete(): Promise<void>;
  agentChecks(): Promise<SetupCheck[]>;
  agentTest(): Promise<AgentTestResult>;
}

const AUTH_LABEL: Record<string, string> = {
  "claude.ai": "Claude subscription",
  oauth_token: "Claude subscription",
  api_key: "API key",
  apiKey: "API key",
};
export const authLabel = (m: string | undefined): string | undefined => (m ? (AUTH_LABEL[m] ?? m) : undefined);

async function defaultGitVersion(): Promise<string | null> {
  const git = await resolveGit("git");
  if (git === null) return null;
  const r = await execCapture(git, ["--version"], { timeoutMs: 10_000 });
  return r.code === 0 ? r.stdout.trim() || null : null;
}

/** Runs claude once with the test prompt in an empty folder, no MCP servers and no tools. */
export function runTestPrompt(
  cmd: ClaudeCommand,
  opts: { cwd: string; timeoutMs: number },
): Promise<{ reply?: string; isError: boolean; costUsd?: number; stderr: string; exitCode: number | null; timedOut: boolean; spawnError?: string }> {
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--tools", ""];
  return new Promise((resolve) => {
    let reply: string | undefined;
    let text = "";
    let isError = false;
    let costUsd: number | undefined;
    let stderr = "";
    let timedOut = false;
    let spawnError: string | undefined;
    let settled = false;
    let tagged = false;
    const child = spawn(cmd.path, [...(cmd.prefixArgs ?? []), ...args], {
      cwd: opts.cwd,
      env: { ...process.env, ...cmd.env },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      ...TREE_SPAWN,
    });
    ownTree(child);
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid, () => child.kill());
      // If the kill doesn't produce a 'close' quickly, give up on waiting for it.
      setTimeout(() => finish(null), 2_000).unref?.();
    }, opts.timeoutMs);
    const out = new LineSplitter();
    const onLine = (line: string): void => {
      for (const e of parseLine(line)) {
        if (e.kind === "init" || e.kind === "result") {
          if (!tagged && e.sessionId) recordUsageTag({ kind: "onboarding", label: "Test prompt" }, e.sessionId);
          tagged ||= Boolean(e.sessionId);
        }
        if (e.kind === "text") text += e.text;
        if (e.kind === "result") {
          reply = e.result;
          isError = e.isError;
          costUsd = e.costUsd;
        }
      }
    };
    child.stdin.on("error", () => {});
    child.stdin.end(TEST_PROMPT, "utf8");
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (c: string) => out.push(c).forEach(onLine));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (c: string) => {
      if (stderr.length < 20_000) stderr += c;
    });
    child.on("error", (e) => {
      spawnError = e.message;
      setTimeout(() => finish(null), 50);
    });
    child.on("close", (code) => finish(code));
    function finish(code: number | null): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      out.flush().forEach(onLine);
      const exitCode = code;
      const failed = timedOut || spawnError !== undefined || (code !== null && code !== 0) || isError || (code === null && !timedOut && reply === undefined);
      resolve({ reply: reply ?? (text || undefined), isError: failed, costUsd, stderr, exitCode, timedOut, spawnError });
    }
  });
}

export function createOnboarding(deps: OnboardingDeps): Onboarding {
  const find = deps.findClaude ?? (() => findClaude());
  const command = deps.command ?? ((path: string): ClaudeCommand => ({ path }));
  const signedIn = deps.signedIn ?? ((cmd: ClaudeCommand) => checkSignedIn(cmd));
  const gitVersion = deps.gitVersion ?? defaultGitVersion;
  const timeoutMs = deps.testTimeoutMs ?? TEST_TIMEOUT_MS;

  /** The fast checks, plus the claude command when it was found and sign-in isn't known to be missing. */
  async function checks(): Promise<{ checks: SetupCheck[]; cmd: ClaudeCommand | null; signedOut: boolean }> {
    const [info, git] = await Promise.all([find().catch((): ClaudeInfo => ({ found: false, searched: [] })), gitVersion().catch(() => null)]);
    const out: SetupCheck[] = [];
    let cmd: ClaudeCommand | null = null;
    let signedOut = false;
    if (info.found) {
      cmd = command(info.path);
      out.push({
        id: "claude.installed",
        label: "Claude Code is installed",
        status: "ok",
        detail: `${info.version ? `Version ${info.version}` : "Version unknown"} at ${info.path}`,
      });
      const s = await signedIn(cmd).catch((): SignInStatus => ({ status: "unknown", detail: "couldn't ask claude" }));
      if (s.status === "signed-in") {
        const m = authLabel(s.authMethod);
        out.push({ id: "claude.signedIn", label: "Your Claude is signed in", status: "ok", detail: m ? `Signed in with ${m === "API key" ? "an API key" : `a ${m}`}` : "Signed in" });
      } else if (s.status === "signed-out") {
        signedOut = true;
        out.push({ id: "claude.signedIn", label: "Your Claude is signed in", status: "fail", detail: "Not signed in yet", fix: SIGN_IN_FIX });
      } else {
        out.push({
          id: "claude.signedIn",
          label: "Your Claude is signed in",
          status: "warn",
          detail: "Couldn't tell. Test the connection to find out.",
          fix: SIGN_IN_FIX,
        });
      }
    } else {
      out.push({ id: "claude.installed", label: "Claude Code is installed", status: "fail", detail: `Not found on this ${deviceName(process.platform)}`, fix: INSTALL_CLAUDE_FIX });
      out.push({ id: "claude.signedIn", label: "Your Claude is signed in", status: "skipped", detail: "Install Claude Code first" });
    }
    out.push(
      git
        ? { id: "git.installed", label: "Git is installed", status: "ok", detail: git }
        : { id: "git.installed", label: "Git is installed", status: "fail", detail: `Not found. ${PRODUCT_NAME} needs Git for every project.`, fix: INSTALL_GIT_FIX },
    );
    return { checks: out, cmd, signedOut };
  }

  return {
    async onboardingState() {
      const flag = deps.store.settings.get<boolean>(ONBOARDING_KEY);
      if (flag === true) return { done: true };
      if (flag === false) return { done: false };
      // Existing installs: someone who already has projects has clearly got going; don't show setup to them.
      return { done: deps.store.projects.list().length > 0 };
    },
    async onboardingComplete() {
      deps.store.settings.set(ONBOARDING_KEY, true);
    },
    async agentChecks() {
      return (await checks()).checks;
    },
    async agentTest() {
      const c = await checks();
      const label = "Your Claude answers";
      if (!c.cmd) {
        return { ok: false, checks: [...c.checks, { id: "agent.reply", label, status: "skipped", detail: "Install Claude Code first", fix: INSTALL_CLAUDE_FIX }] };
      }
      if (c.signedOut) {
        return { ok: false, checks: [...c.checks, { id: "agent.reply", label, status: "skipped", detail: "Sign in first", fix: SIGN_IN_FIX }] };
      }
      const cwd = mkdtempSync(join(deps.tempRoot ?? tmpdir(), "greenlight-test-"));
      try {
        const r = await runTestPrompt(c.cmd, { cwd, timeoutMs });
        if (r.isError) {
          const f = explainAgentFailure({
            stderr: r.stderr,
            result: r.reply,
            exitCode: r.exitCode,
            timedOut: r.timedOut,
            spawnError: r.spawnError,
            timeoutSeconds: Math.round(timeoutMs / 1000),
          });
          return { ok: false, checks: [...c.checks, { id: "agent.reply", label, status: "fail", detail: f.message, fix: f.fix }] };
        }
        const reply = (r.reply ?? "").trim();
        const exact = reply.toLowerCase().includes(EXPECTED_REPLY.toLowerCase());
        const cost = r.costUsd !== undefined ? ` (cost $${r.costUsd.toFixed(4)})` : "";
        const check: SetupCheck = exact
          ? { id: "agent.reply", label, status: "ok", detail: `Replied "${reply}"${cost}` }
          : { id: "agent.reply", label, status: "warn", detail: `Connected, but it replied "${reply.slice(0, 200)}"${cost}` };
        return { ok: true, checks: [...c.checks, check], reply, costUsd: r.costUsd };
      } finally {
        try {
          rmSync(cwd, { recursive: true, force: true });
        } catch {
          // A leftover empty temp folder is harmless.
        }
      }
    },
  };
}

/** Registers the four first-run setup:* handlers. The per-project ones belong to main/projectSetup. */
export function registerOnboardingIpc(ipc: Pick<IpcMain, "handle">, o: Onboarding): void {
  ipc.handle(SetupChannels.onboardingState, () => o.onboardingState());
  ipc.handle(SetupChannels.onboardingComplete, () => o.onboardingComplete());
  ipc.handle(SetupChannels.agentChecks, () => o.agentChecks());
  ipc.handle(SetupChannels.agentTest, () => o.agentTest());
}
