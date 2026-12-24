import { describe, expect, it } from "vitest";
import { explainAgentFailure } from "./explain";
import { installClaudeFix, installGitFix, networkFix, signInFix, updateClaudeFix } from "./fixes";

/** Words that only make sense on Windows. */
const WINDOWS_ONLY = /powershell|winget|git for windows|start menu|\bPC\b|install\.ps1|administrator/i;

describe("explainAgentFailure", () => {
  it.each([
    [{ result: "Not logged in · Please run /login" }, "not-signed-in"],
    [{ result: "Invalid API key · Please run /login" }, "not-signed-in"],
    [{ stderr: 'API Error: 401 {"type":"error","error":{"type":"authentication_error"}}' }, "not-signed-in"],
    [{ result: "Claude AI usage limit reached|1763700000" }, "usage-limit"],
    [{ result: "Credit balance is too low" }, "usage-limit"],
    [{ stderr: "API Error: 429 rate_limit_error" }, "usage-limit"],
    [{ stderr: "API Error: 529 Overloaded" }, "busy"],
    [{ stderr: "Error: getaddrinfo ENOTFOUND api.anthropic.com" }, "network"],
    [{ stderr: "TypeError: fetch failed" }, "network"],
    [{ stderr: "error: unknown option '--tools'" }, "outdated"],
    [{ spawnError: "spawn C:\\x\\claude.exe ENOENT" }, "not-found"],
    [{ timedOut: true, stderr: "fake-claude: done" }, "timeout"],
  ])("%o -> %s", (input, kind) => {
    const f = explainAgentFailure(input);
    expect(f.kind).toBe(kind);
    expect(f.message).toBeTruthy();
    expect(f.fix.length).toBeGreaterThan(0);
  });

  it("timeout names the seconds", () => {
    expect(explainAgentFailure({ timedOut: true, timeoutSeconds: 60 }).message).toBe("Your Claude didn't answer within 60 seconds.");
  });

  it("unknown errors quote a short tail and the exit code", () => {
    const f = explainAgentFailure({ stderr: "line one\nsomething odd happened", exitCode: 3 });
    expect(f.kind).toBe("unknown");
    expect(f.message).toContain("exit code 3");
    expect(f.message).toContain("something odd happened");
    expect(explainAgentFailure({ stderr: "x".repeat(1000) }).message.length).toBeLessThan(400);
  });
});

describe("fix steps per platform", () => {
  const all = (p: string) => [installClaudeFix(p), signInFix(p), installGitFix(p), updateClaudeFix(p), networkFix(p)].flat();
  it("Mac steps use Terminal, the shell installer and xcode-select", () => {
    expect(JSON.stringify(all("darwin"))).not.toMatch(WINDOWS_ONLY);
    expect(installClaudeFix("darwin")[0]!.command).toBe("curl -fsSL https://claude.ai/install.sh | bash");
    expect(installGitFix("darwin")[0]!.command).toBe("xcode-select --install");
  });
  it("Windows steps are unchanged", () => {
    expect(installClaudeFix("win32").slice(0, 2)).toEqual([
      { text: "Open PowerShell (Start menu, type PowerShell) and run this. It can take a minute, and you don't need to run it as administrator:", command: "irm https://claude.ai/install.ps1 | iex" },
      { text: "Close and reopen PowerShell so it can find claude, then come back and click Check again." },
    ]);
    expect(installGitFix("win32").map((s) => s.command ?? s.url).slice(0, 2)).toEqual(["https://git-scm.com/download/win", "winget install --id Git.Git -e"]);
    expect(networkFix("win32")[0]!.text).toContain("this PC is online");
  });
  it("every explained failure on a Mac avoids Windows wording", () => {
    for (const input of [{ spawnError: "ENOENT" }, { result: "Please run /login" }, { stderr: "fetch failed" }, { stderr: "unknown option" }, { timedOut: true }, { stderr: "odd" }])
      expect(JSON.stringify(explainAgentFailure(input, "darwin"))).not.toMatch(WINDOWS_ONLY);
    expect(explainAgentFailure({ stderr: "odd" }, "win32").fix[0]!.text).toContain("Open PowerShell, run claude");
  });
});
