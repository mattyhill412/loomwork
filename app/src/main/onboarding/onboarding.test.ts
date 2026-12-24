import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ClaudeInfo, SignInStatus } from "@shared/ipc";
import { SetupChannels } from "@shared/setup";
import { openStore } from "../store";
import { fakeClaude, tempDir } from "../agents/testkit";
import { installClaudeCommand } from "./fixes";
import type { ClaudeCommand } from "../agents/exec";
import { createOnboarding, registerOnboardingIpc, ONBOARDING_KEY, TEST_PROMPT, type OnboardingDeps } from "./index";

const fixture = (name: string): string => join(__dirname, "fixtures", name);
const installed: ClaudeInfo = { found: true, path: "C:\\Users\\me\\.local\\bin\\claude.exe", version: "2.1.330 (Claude Code)" };
const missing: ClaudeInfo = { found: false, searched: ["C:\\Users\\me\\.local\\bin\\claude.exe"] };
const signedIn = (authMethod = "claude.ai"): (() => Promise<SignInStatus>) => async () => ({ status: "signed-in", authMethod });

function setup(over: Partial<OnboardingDeps> & { fakeEnv?: Record<string, string> } = {}) {
  const store = openStore();
  const temp = tempDir();
  const cmd: ClaudeCommand = fakeClaude(over.fakeEnv ?? { FAKE_CLAUDE_FIXTURE: fixture("connected.jsonl") });
  const o = createOnboarding({
    store,
    findClaude: async () => installed,
    command: () => cmd,
    signedIn: signedIn(),
    gitVersion: async () => "git version 2.47.1.windows.1",
    tempRoot: temp,
    ...over,
  });
  return { o, store, temp };
}

const byId = (checks: { id: string }[], id: string) => checks.find((c) => c.id === id) as { id: string; status: string; detail?: string; fix?: { text: string; command?: string; url?: string }[] };

describe("onboardingState", () => {
  it("is not done on a fresh install, and done after onboardingComplete", async () => {
    const { o, store } = setup();
    expect(await o.onboardingState()).toEqual({ done: false });
    await o.onboardingComplete();
    expect(await o.onboardingState()).toEqual({ done: true });
    expect(store.settings.get(ONBOARDING_KEY)).toBe(true);
  });

  it("treats an existing install with projects as done", async () => {
    const { o, store } = setup();
    store.projects.create({ name: "Tide Pool", path: tempDir(), engine: "unity" });
    expect(await o.onboardingState()).toEqual({ done: true });
  });

  it("shows setup again when the flag is set to false (Run setup again), even with projects", async () => {
    const { o, store } = setup();
    store.projects.create({ name: "Tide Pool", path: tempDir(), engine: "unity" });
    store.settings.set(ONBOARDING_KEY, false);
    expect(await o.onboardingState()).toEqual({ done: false });
  });
});

describe("agentChecks", () => {
  it("claude missing: install steps, sign-in skipped", async () => {
    const signed = vi.fn(signedIn());
    const { o } = setup({ findClaude: async () => missing, signedIn: signed });
    const checks = await o.agentChecks();
    expect(checks.map((c) => c.id)).toEqual(["claude.installed", "claude.signedIn", "git.installed"]);
    const inst = byId(checks, "claude.installed");
    expect(inst.status).toBe("fail");
    expect(inst.fix?.some((s) => s.command === installClaudeCommand(process.platform))).toBe(true);
    expect(inst.fix?.some((s) => s.url === "https://docs.claude.com/en/docs/claude-code/setup")).toBe(true);
    expect(byId(checks, "claude.signedIn").status).toBe("skipped");
    expect(signed).not.toHaveBeenCalled();
  });

  it("installed but not signed in: path, version and sign-in steps", async () => {
    const { o } = setup({ signedIn: async () => ({ status: "signed-out" }) });
    const checks = await o.agentChecks();
    const inst = byId(checks, "claude.installed");
    expect(inst.status).toBe("ok");
    expect(inst.detail).toContain("2.1.330");
    expect(inst.detail).toContain("claude.exe");
    const s = byId(checks, "claude.signedIn");
    expect(s.status).toBe("fail");
    expect(s.fix?.map((f) => f.command)).toEqual(expect.arrayContaining(["claude", "/exit"]));
    expect(s.fix?.map((f) => f.url)).toEqual(expect.arrayContaining(["https://claude.ai", "https://console.anthropic.com"]));
  });

  it("signed in: names the method", async () => {
    const sub = await setup().o.agentChecks();
    expect(byId(sub, "claude.signedIn")).toMatchObject({ status: "ok", detail: "Signed in with a Claude subscription" });
    const key = await setup({ signedIn: signedIn("api_key") }).o.agentChecks();
    expect(byId(key, "claude.signedIn").detail).toBe("Signed in with an API key");
    expect(byId(key, "git.installed")).toMatchObject({ status: "ok", detail: "git version 2.47.1.windows.1" });
  });

  it("git missing: the install steps for this computer", async () => {
    const checks = await setup({ gitVersion: async () => null }).o.agentChecks();
    const g = byId(checks, "git.installed");
    expect(g.status).toBe("fail");
    if (process.platform === "darwin") {
      expect(g.fix?.some((s) => s.command === "xcode-select --install")).toBe(true);
    } else {
      expect(g.fix?.some((s) => s.command === "winget install --id Git.Git -e")).toBe(true);
      expect(g.fix?.some((s) => s.url === "https://git-scm.com/download/win")).toBe(true);
    }
  });
});

describe("agentTest (fake claude)", () => {
  it("OK: runs the tiny prompt in an empty temp folder with no MCP and no tools, returns reply and cost", async () => {
    const rec = join(tempDir(), "rec.json");
    const { o, temp } = setup({ fakeEnv: { FAKE_CLAUDE_FIXTURE: fixture("connected.jsonl"), FAKE_CLAUDE_RECORD: rec } });
    const r = await o.agentTest();
    expect(r.ok).toBe(true);
    expect(r.reply).toBe("Loomwork connected");
    expect(r.costUsd).toBe(0.0031);
    const last = r.checks[r.checks.length - 1]!;
    expect(last).toMatchObject({ id: "agent.reply", status: "ok" });
    expect(r.checks.map((c) => c.id)).toEqual(["claude.installed", "claude.signedIn", "git.installed", "agent.reply"]);
    const { argv, stdin } = JSON.parse(readFileSync(rec, "utf8")) as { argv: string[]; stdin: string };
    expect(stdin).toBe(TEST_PROMPT);
    expect(argv).toEqual(expect.arrayContaining(["-p", "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--tools"]));
    expect(argv[argv.indexOf("--tools") + 1]).toBe("");
    expect(argv).not.toContain("--mcp-config");
    // The temp folder is cleaned up afterwards.
    expect(readdirSync(temp)).toEqual([]);
  });

  it("not signed in: the result error becomes sign-in steps", async () => {
    const { o } = setup({ signedIn: async () => ({ status: "unknown" }), fakeEnv: { FAKE_CLAUDE_FIXTURE: fixture("signed-out.jsonl"), FAKE_CLAUDE_EXIT: "1" } });
    const r = await o.agentTest();
    expect(r.ok).toBe(false);
    const last = byId(r.checks, "agent.reply");
    expect(last.status).toBe("fail");
    expect(last.detail).toBe("Your Claude isn't signed in yet.");
    expect(last.fix?.some((s) => s.command === "claude")).toBe(true);
  });

  it("skips the live test when auth status already says signed out", async () => {
    const rec = join(tempDir(), "rec.json");
    const { o } = setup({ signedIn: async () => ({ status: "signed-out" }), fakeEnv: { FAKE_CLAUDE_RECORD: rec } });
    const r = await o.agentTest();
    expect(r.ok).toBe(false);
    expect(byId(r.checks, "agent.reply").status).toBe("skipped");
    expect(existsSync(rec)).toBe(false);
  });

  it("usage limit", async () => {
    const { o } = setup({ fakeEnv: { FAKE_CLAUDE_FIXTURE: fixture("usage-limit.jsonl"), FAKE_CLAUDE_EXIT: "1" } });
    const r = await o.agentTest();
    expect(r.ok).toBe(false);
    expect(byId(r.checks, "agent.reply").detail).toBe("Your Claude has reached its usage limit for now.");
  });

  it("timeout: kills a hung claude and says so", async () => {
    const { o } = setup({ testTimeoutMs: 1000, fakeEnv: { FAKE_CLAUDE_HANG: "1" } });
    const started = Date.now();
    const r = await o.agentTest();
    expect(r.ok).toBe(false);
    expect(byId(r.checks, "agent.reply").detail).toBe("Your Claude didn't answer within 1 second.");
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 15_000);

  it("claude missing: no live test", async () => {
    const r = await setup({ findClaude: async () => missing }).o.agentTest();
    expect(r.ok).toBe(false);
    expect(byId(r.checks, "agent.reply").status).toBe("skipped");
  });
});

describe("registerOnboardingIpc", () => {
  it("registers the four first-run channels only", () => {
    const handle = vi.fn();
    registerOnboardingIpc({ handle } as unknown as Parameters<typeof registerOnboardingIpc>[0], setup().o);
    expect(handle.mock.calls.map((c) => c[0])).toEqual([
      SetupChannels.onboardingState,
      SetupChannels.onboardingComplete,
      SetupChannels.agentChecks,
      SetupChannels.agentTest,
    ]);
  });
});
