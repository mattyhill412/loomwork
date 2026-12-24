// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";

let api: MockBridge;

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
});
afterEach(() => cleanup());

const claudeCard = async (): Promise<HTMLElement> => {
  render(<Shell initialView="settings" />);
  const c = await screen.findByTestId("claude-card");
  await act(async () => {});
  return c;
};

describe("Claude Code card", () => {
  it("found and signed in: path, version and auth method, no hint", async () => {
    const c = await claudeCard();
    expect(within(c).getByText("Found")).toBeTruthy();
    expect(within(c).getByText("C:\\Users\\me\\.local\\bin\\claude.exe")).toBeTruthy();
    expect(within(c).getByText("3.1.0")).toBeTruthy();
    expect(within(c).getByText("Signed in with Claude subscription")).toBeTruthy();
    expect(within(c).queryByTestId("claude-hint")).toBeNull();
  });

  it("not found: explains how to install", async () => {
    api.findClaude.mockResolvedValue({ found: false, searched: ["C:\\x"] });
    api.checkSignedIn.mockResolvedValue({ status: "unknown", detail: "claude not found" });
    const c = await claudeCard();
    expect(within(c).getByText("Not found")).toBeTruthy();
    expect(within(c).getByTestId("claude-hint").textContent).toMatch(/Install Claude Code/);
  });

  it("signed out: tells the user to run claude and sign in", async () => {
    api.checkSignedIn.mockResolvedValue({ status: "signed-out" });
    const c = await claudeCard();
    expect(within(c).getByText("Signed out")).toBeTruthy();
    expect(within(c).getByTestId("claude-hint").textContent).toBe("Open a terminal, run claude and sign in, then click Check again.");
  });

  it("unknown: shows the detail and the sign-in hint; Check again re-runs both", async () => {
    api.checkSignedIn.mockResolvedValue({ status: "unknown", authMethod: "api_key", detail: "timed out" });
    const c = await claudeCard();
    expect(within(c).getByText("Unknown")).toBeTruthy();
    expect(within(c).getByText(/timed out/)).toBeTruthy();
    expect(within(c).getByTestId("claude-hint")).toBeTruthy();

    api.checkSignedIn.mockResolvedValue({ status: "signed-in", authMethod: "api_key" });
    await act(async () => fireEvent.click(within(c).getByRole("button", { name: "Check again" })));
    expect(api.findClaude).toHaveBeenCalledTimes(2);
    expect(within(c).getByText("Signed in with API key")).toBeTruthy();
  });

  it("is reachable with no projects (no welcome panel in Settings)", async () => {
    api.projectsList.mockResolvedValue([]);
    const c = await claudeCard();
    expect(c).toBeTruthy();
    expect(screen.queryByText("Welcome to Greenlight Studio")).toBeNull();
  });
});
