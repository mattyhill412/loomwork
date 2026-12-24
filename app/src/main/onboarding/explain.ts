// Pure: turns what a failed `claude -p` run left behind (stderr, result text, exit) into plain English and a fix.
import type { FixStep } from "@shared/setup";
import { installClaudeFix, networkFix, RETRY_FIX, signInFix, updateClaudeFix, USAGE_LIMIT_FIX } from "./fixes";
import { PRODUCT_NAME } from "@shared/wave14";
import { terminalName } from "@shared/wave16";

export type AgentFailureKind = "not-found" | "not-signed-in" | "usage-limit" | "network" | "timeout" | "busy" | "outdated" | "unknown";

export interface AgentFailureInput {
  stderr?: string;
  /** The `result` text from the stream-json result event (claude puts API errors here). */
  result?: string;
  exitCode?: number | null;
  timedOut?: boolean;
  /** Set when the process couldn't be started at all. */
  spawnError?: string;
  timeoutSeconds?: number;
}

export interface AgentFailure {
  kind: AgentFailureKind;
  message: string;
  fix: FixStep[];
}

const RULES: { kind: AgentFailureKind; test: RegExp }[] = [
  { kind: "not-signed-in", test: /not logged in|please run \/login|\/login|invalid api key|authentication_error|invalid x-api-key|oauth token (has )?expired|token (has )?expired|\b401\b|unauthori[sz]ed|not authenticated/i },
  { kind: "usage-limit", test: /usage limit|limit reached|rate[ _-]?limit|\b429\b|credit balance|quota|out of credits/i },
  { kind: "busy", test: /overloaded|\b529\b|\b50[023]\b|internal server error|service unavailable/i },
  { kind: "network", test: /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|getaddrinfo|fetch failed|socket hang up|network|unable to connect|connection (error|refused)|certificate|self.signed|proxy/i },
  { kind: "outdated", test: /unknown option|unrecognized option|unknown argument|error: option/i },
];

const MESSAGES: Record<AgentFailureKind, string> = {
  "not-found": `${PRODUCT_NAME} couldn't start Claude Code. It may not be installed yet.`,
  "not-signed-in": "Your Claude isn't signed in yet.",
  "usage-limit": "Your Claude has reached its usage limit for now.",
  busy: "Claude is busy right now. This usually clears up in a minute.",
  network: "Your Claude couldn't reach the internet.",
  timeout: "Your Claude didn't answer in time.",
  outdated: "Your Claude Code didn't understand the test. It may need an update.",
  unknown: "The test didn't work.",
};

const fixesFor = (platform: string): Record<AgentFailureKind, FixStep[]> => ({
  "not-found": installClaudeFix(platform),
  "not-signed-in": signInFix(platform),
  "usage-limit": USAGE_LIMIT_FIX,
  busy: RETRY_FIX,
  network: networkFix(platform),
  timeout: [...networkFix(platform).slice(0, 1), ...RETRY_FIX],
  outdated: updateClaudeFix(platform),
  unknown: [{ text: `Open ${terminalName(platform)}, run claude and check that it works there, then try again.` }, ...RETRY_FIX],
});

/** The last few meaningful lines, for the "unknown" case. Never more than 300 characters. */
function tail(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const out = lines.slice(-3).join(" ");
  return out.length > 300 ? out.slice(0, 297) + "..." : out;
}

export function explainAgentFailure(input: AgentFailureInput, platform: string = process.platform): AgentFailure {
  const fixes = fixesFor(platform);
  const make = (kind: AgentFailureKind, message = MESSAGES[kind]): AgentFailure => ({ kind, message, fix: fixes[kind] });
  if (input.spawnError && /ENOENT|not found|cannot find/i.test(input.spawnError)) return make("not-found");
  const text = [input.result ?? "", input.stderr ?? "", input.spawnError ?? ""].join("\n");
  for (const r of RULES) if (r.test.test(text)) return make(r.kind);
  if (input.timedOut) {
    const s = input.timeoutSeconds ?? 60;
    return make("timeout", `Your Claude didn't answer within ${s} ${s === 1 ? "second" : "seconds"}.`);
  }
  const said = tail(input.result || input.stderr || input.spawnError || "");
  const code = input.exitCode !== undefined && input.exitCode !== null && input.exitCode !== 0 ? ` (exit code ${input.exitCode})` : "";
  return make("unknown", `${MESSAGES.unknown}${code}${said ? ` Claude said: ${said}` : ""}`);
}
