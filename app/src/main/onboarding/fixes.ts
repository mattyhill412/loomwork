// Plain-English fix steps shown under a failing first-run check. Main owns them so the renderer just renders them.
import type { FixStep } from "@shared/setup";
import { PRODUCT_NAME } from "@shared/wave14";
import { desktopOs, deviceName, terminalName } from "@shared/wave16";

export const CLAUDE_SETUP_URL = "https://docs.claude.com/en/docs/claude-code/setup";

// Each fix takes the platform (process.platform) so both desktops' wording is tested everywhere. The constants below are
// the ones for the machine the app runs on.

/** Claude Code's native installer (checked against the setup docs: Windows 2026-11-20, Mac 2026-12-24). */
export const installClaudeCommand = (platform: string): string =>
  desktopOs(platform) === "mac" ? "curl -fsSL https://claude.ai/install.sh | bash" : "irm https://claude.ai/install.ps1 | iex";

export const installClaudeFix = (platform: string): FixStep[] => [
  {
    text:
      desktopOs(platform) === "mac"
        ? "Open Terminal (press Command+Space, type Terminal) and run this. It can take a minute:"
        : "Open PowerShell (Start menu, type PowerShell) and run this. It can take a minute, and you don't need to run it as administrator:",
    command: installClaudeCommand(platform),
  },
  { text: `Close and reopen ${terminalName(platform)} so it can find claude, then come back and click Check again.` },
  { text: "Stuck? The official setup guide has other ways to install.", url: CLAUDE_SETUP_URL },
];

export const signInFix = (platform: string): FixStep[] => [
  { text: "You need a Claude Pro or Max plan, or an API key from the Anthropic Console.", url: "https://claude.ai" },
  { text: "Using an API key instead? Get one from the Anthropic Console.", url: "https://console.anthropic.com" },
  { text: `Open ${terminalName(platform)} and run this, then follow the sign-in in your browser:`, command: "claude" },
  { text: "When it says you're signed in, type this to close it, then click Check again here:", command: "/exit" },
];

export const installGitFix = (platform: string): FixStep[] => [
  ...(desktopOs(platform) === "mac"
    ? [{ text: "Open Terminal and run this, then click Install in the window that opens. It comes with Apple's command line tools and can take a few minutes:", command: "xcode-select --install" }]
    : [
        { text: "Download Git for Windows and run the installer with the default options.", url: "https://git-scm.com/download/win" },
        { text: "Or open PowerShell and run:", command: "winget install --id Git.Git -e" },
      ]),
  { text: `Then close and reopen ${PRODUCT_NAME}, or click Check again.` },
];

export const updateClaudeFix = (platform: string): FixStep[] => [
  { text: `Your Claude Code may be out of date. Open ${terminalName(platform)} and run:`, command: "claude update" },
  { text: "Then click Test the connection again." },
];

export const RETRY_FIX: FixStep[] = [{ text: "Wait a moment, then click Test the connection again." }];

export const networkFix = (platform: string): FixStep[] => [
  { text: `Check that this ${deviceName(platform)} is online, and that a VPN or firewall isn't blocking claude.ai or anthropic.com.` },
  { text: "Then click Test the connection again." },
];

export const USAGE_LIMIT_FIX: FixStep[] = [
  { text: "Your Claude has hit its usage limit for now. Wait for it to reset, or check your plan or credit balance." },
  { text: "Claude plan usage", url: "https://claude.ai" },
  { text: "API key billing", url: "https://console.anthropic.com" },
];

export const INSTALL_CLAUDE_FIX = installClaudeFix(process.platform);
export const SIGN_IN_FIX = signInFix(process.platform);
export const INSTALL_GIT_FIX = installGitFix(process.platform);
