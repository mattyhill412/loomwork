import { describe, expect, it } from "vitest";
import { explainAgentFailure } from "./explain";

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
