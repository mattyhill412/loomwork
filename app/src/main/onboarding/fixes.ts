// Plain-English fix steps shown under a failing first-run check. Main owns them so the renderer just renders them.
import type { FixStep } from "@shared/setup";
import { PRODUCT_NAME } from "@shared/wave14";

export const CLAUDE_SETUP_URL = "https://docs.claude.com/en/docs/claude-code/setup";

/** Install Claude Code on Windows (native installer, checked against the setup docs 2026-11-20). */
export const INSTALL_CLAUDE_FIX: FixStep[] = [
  { text: "Open PowerShell (Start menu, type PowerShell) and run this. It can take a minute, and you don't need to run it as administrator:", command: "irm https://claude.ai/install.ps1 | iex" },
  { text: "Close and reopen PowerShell so it can find claude, then come back and click Check again." },
  { text: "Stuck? The official setup guide has other ways to install.", url: CLAUDE_SETUP_URL },
];

export const SIGN_IN_FIX: FixStep[] = [
  { text: "You need a Claude Pro or Max plan, or an API key from the Anthropic Console.", url: "https://claude.ai" },
  { text: "Using an API key instead? Get one from the Anthropic Console.", url: "https://console.anthropic.com" },
  { text: "Open PowerShell and run this, then follow the sign-in in your browser:", command: "claude" },
  { text: "When it says you're signed in, type this to close it, then click Check again here:", command: "/exit" },
];

export const INSTALL_GIT_FIX: FixStep[] = [
  { text: "Download Git for Windows and run the installer with the default options.", url: "https://git-scm.com/download/win" },
  { text: "Or open PowerShell and run:", command: "winget install --id Git.Git -e" },
  { text: `Then close and reopen ${PRODUCT_NAME}, or click Check again.` },
];

export const UPDATE_CLAUDE_FIX: FixStep[] = [
  { text: "Your Claude Code may be out of date. Open PowerShell and run:", command: "claude update" },
  { text: "Then click Test the connection again." },
];

export const RETRY_FIX: FixStep[] = [{ text: "Wait a moment, then click Test the connection again." }];

export const NETWORK_FIX: FixStep[] = [
  { text: "Check that this PC is online, and that a VPN or firewall isn't blocking claude.ai or anthropic.com." },
  { text: "Then click Test the connection again." },
];

export const USAGE_LIMIT_FIX: FixStep[] = [
  { text: "Your Claude has hit its usage limit for now. Wait for it to reset, or check your plan or credit balance." },
  { text: "Claude plan usage", url: "https://claude.ai" },
  { text: "API key billing", url: "https://console.anthropic.com" },
];
