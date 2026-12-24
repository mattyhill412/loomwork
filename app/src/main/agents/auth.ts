import type { SignInStatus } from "@shared/ipc";
import { runClaude, type ClaudeCommand } from "./exec";

/**
 * Asks claude itself whether the user is signed in, via `claude auth status --json`.
 * Never opens anything under ~/.claude. Only `loggedIn` and `authMethod` are kept;
 * the rest of claude's output (account email, org) is discarded and never stored or forwarded.
 */
export async function checkSignedIn(cmd: ClaudeCommand, timeoutMs = 20_000): Promise<SignInStatus> {
  const r = await runClaude(cmd, ["auth", "status", "--json"], timeoutMs);
  let parsed: unknown;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    return { status: "unknown", detail: r.error ?? `claude auth status exited ${r.code}` };
  }
  if (typeof parsed !== "object" || parsed === null) return { status: "unknown", detail: "unexpected output" };
  const o = parsed as Record<string, unknown>;
  const authMethod = typeof o["authMethod"] === "string" ? o["authMethod"] : undefined;
  if (o["loggedIn"] === true) return { status: "signed-in", authMethod };
  if (o["loggedIn"] === false) return { status: "signed-out" };
  return { status: "unknown", detail: "no loggedIn field" };
}
