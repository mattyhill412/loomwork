import { describe, expect, it } from "vitest";
import { checkSignedIn } from "./auth";
import { fakeClaude } from "./testkit";

describe("checkSignedIn (fake claude)", () => {
  it("signed in, keeping only loggedIn and authMethod", async () => {
    const out = JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "someone@example.com", orgName: "x" });
    const r = await checkSignedIn(fakeClaude({ FAKE_CLAUDE_STDOUT: out }));
    expect(r).toEqual({ status: "signed-in", authMethod: "claude.ai" });
    expect(JSON.stringify(r)).not.toContain("example.com");
  });

  it("signed out (even with a non-zero exit)", async () => {
    const r = await checkSignedIn(fakeClaude({ FAKE_CLAUDE_STDOUT: '{"loggedIn":false}', FAKE_CLAUDE_EXIT: "1" }));
    expect(r.status).toBe("signed-out");
  });

  it("unknown on garbage or a missing binary", async () => {
    expect((await checkSignedIn(fakeClaude({ FAKE_CLAUDE_STDOUT: "huh" }))).status).toBe("unknown");
    expect((await checkSignedIn({ path: "Z:\\definitely\\not\\claude.exe" })).status).toBe("unknown");
  });
});
