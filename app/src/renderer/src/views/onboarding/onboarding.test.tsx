// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SetupCheck } from "@shared/setup";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";

let api: MockBridge;

const ok: SetupCheck[] = [
  { id: "claude.installed", label: "Claude Code is installed", status: "ok", detail: "Version 2.1.330 at C:\\Users\\me\\.local\\bin\\claude.exe" },
  { id: "claude.signedIn", label: "Your Claude is signed in", status: "ok", detail: "Signed in with a Claude subscription" },
  { id: "git.installed", label: "Git is installed", status: "ok", detail: "git version 2.47.1" },
];
const missing: SetupCheck[] = [
  {
    id: "claude.installed",
    label: "Claude Code is installed",
    status: "fail",
    detail: "Not found on this PC",
    fix: [
      { text: "Open PowerShell and run:", command: "irm https://claude.ai/install.ps1 | iex" },
      { text: "Setup guide", url: "https://docs.claude.com/en/docs/claude-code/setup" },
    ],
  },
  { id: "claude.signedIn", label: "Your Claude is signed in", status: "skipped", detail: "Install Claude Code first" },
  { id: "git.installed", label: "Git is installed", status: "fail", detail: "Not found", fix: [{ text: "Or run:", command: "winget install --id Git.Git -e" }] },
];

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
  api.onboardingState.mockResolvedValue({ done: false });
  api.agentChecks.mockResolvedValue(ok);
});
afterEach(() => cleanup());

const onScreen = async (): Promise<void> => {
  await screen.findByText("Welcome to Loomwork");
};
const toChecks = async (): Promise<void> => {
  await onScreen();
  fireEvent.click(screen.getByRole("button", { name: "Get started" }));
  await screen.findByTestId("check-claude.installed");
};

describe("first-run gate", () => {
  it("shows the setup screen on first run instead of the app", async () => {
    render(<Shell />);
    await onScreen();
    expect(screen.getByText(/never sees your password or keys/)).toBeTruthy();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
  });

  it("doesn't show once setup is done", async () => {
    api.onboardingState.mockResolvedValue({ done: true });
    render(<Shell />);
    await screen.findByRole("button", { name: /Tide Pool/ });
    await act(async () => {});
    expect(screen.queryByText("Connect your Claude")).toBeNull();
    expect(screen.queryByRole("button", { name: "Get started" })).toBeNull();
  });
});

describe("checks", () => {
  it("runs the checks automatically and shows each one", async () => {
    render(<Shell />);
    await toChecks();
    expect(api.agentChecks).toHaveBeenCalledTimes(1);
    expect(within(screen.getByTestId("check-claude.installed")).getByText(/2\.1\.330/)).toBeTruthy();
    expect(within(screen.getByTestId("check-claude.signedIn")).getByText("Signed in with a Claude subscription")).toBeTruthy();
    expect(screen.getAllByText("Ready")).toHaveLength(3);
    expect((screen.getByRole("button", { name: "Next: test the connection" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows instructions with Copy buttons and links for failing checks, and Check again re-runs them", async () => {
    api.agentChecks.mockResolvedValueOnce(missing);
    render(<Shell />);
    await toChecks();
    const claude = screen.getByTestId("check-claude.installed");
    expect(within(claude).getByText("irm https://claude.ai/install.ps1 | iex")).toBeTruthy();
    expect(within(claude).getByRole("button", { name: "Copy irm https://claude.ai/install.ps1 | iex" })).toBeTruthy();
    expect(within(claude).getByRole("link").getAttribute("href")).toBe("https://docs.claude.com/en/docs/claude-code/setup");
    expect(within(screen.getByTestId("check-git.installed")).getByText("winget install --id Git.Git -e")).toBeTruthy();
    expect(within(screen.getByTestId("check-claude.signedIn")).queryByRole("list")).toBeNull();
    expect((screen.getByRole("button", { name: "Next: test the connection" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(screen.getAllByText("Ready")).toHaveLength(3));
    expect(api.agentChecks).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("irm https://claude.ai/install.ps1 | iex")).toBeNull();
  });
});

describe("test the connection", () => {
  const toTest = async (): Promise<void> => {
    await toChecks();
    fireEvent.click(screen.getByRole("button", { name: "Next: test the connection" }));
  };

  it("success: shows the reply in green, then You're set up completes and opens the app", async () => {
    api.agentTest.mockResolvedValue({
      ok: true,
      reply: "Loomwork connected",
      costUsd: 0.003,
      checks: [...ok, { id: "agent.reply", label: "Your Claude answers", status: "ok" }],
    });
    render(<Shell />);
    await toTest();
    fireEvent.click(screen.getByRole("button", { name: "Test the connection" }));
    expect((await screen.findByTestId("test-ok")).textContent).toBe("Connected. Your Claude replied: Loomwork connected");
    expect(screen.queryByText("Skip for now")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "You're set up" }));
    await screen.findByRole("button", { name: /Tide Pool/ });
    expect(api.onboardingComplete).toHaveBeenCalledTimes(1);
  });

  it("failure: shows the plain-English reason and the fix", async () => {
    api.agentTest.mockResolvedValue({
      ok: false,
      checks: [
        ...ok,
        {
          id: "agent.reply",
          label: "Your Claude answers",
          status: "fail",
          detail: "Your Claude isn't signed in yet.",
          fix: [{ text: "Open PowerShell and run this:", command: "claude" }],
        },
      ],
    });
    render(<Shell />);
    await toTest();
    fireEvent.click(screen.getByRole("button", { name: "Test the connection" }));
    const fail = await screen.findByTestId("test-fail");
    expect(within(fail).getByText("Your Claude isn't signed in yet.")).toBeTruthy();
    expect(within(fail).getByRole("button", { name: "Copy claude" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Test again" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "You're set up" })).toBeNull();
  });
});

describe("skip and run again", () => {
  it("Skip for now completes setup and opens the app", async () => {
    render(<Shell />);
    await onScreen();
    expect(screen.getByText(/won't work until your Claude is connected/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    await screen.findByRole("button", { name: /Tide Pool/ });
    expect(api.onboardingComplete).toHaveBeenCalledTimes(1);
  });

  it("Run setup again in Settings clears the flag and shows the setup screen", async () => {
    api.onboardingState.mockResolvedValue({ done: true });
    render(<Shell initialView="settings" />);
    const card = await screen.findByTestId("setup-again");
    await act(async () => {});
    fireEvent.click(within(card).getByRole("button", { name: "Run setup again" }));
    await onScreen();
    expect(api.settingsSet).toHaveBeenCalledWith("onboarding.done", false);
  });
});
