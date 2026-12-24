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

const card = async (): Promise<HTMLElement> => {
  render(<Shell initialView="settings" />);
  const c = await screen.findByTestId("github-card");
  await act(async () => {});
  return c;
};

describe("GitHub card", () => {
  it("not installed: winget and cli.github.com steps", async () => {
    const c = await card();
    expect(within(c).getByText("Not installed")).toBeTruthy();
    const hint = within(c).getByTestId("github-hint");
    expect(hint.textContent).toMatch(/winget install --id GitHub\.cli/);
    expect((within(hint).getByRole("link", { name: "cli.github.com" }) as HTMLAnchorElement).href).toBe("https://cli.github.com/");
    expect(within(c).getByText(/never sees your password or token/)).toBeTruthy();
  });

  it("signed out: shows gh auth login with a copy button", async () => {
    api.githubStatus.mockResolvedValue({ installed: true, signedIn: false });
    const c = await card();
    expect(within(c).getByText("Signed out")).toBeTruthy();
    expect(within(c).getByTestId("github-hint").textContent).toMatch(/Open a terminal and run gh auth login, then press Check again/);
    expect(within(c).getByRole("button", { name: "Copy gh auth login" })).toBeTruthy();
  });

  it("signed in: Connected as @login, and Check again asks again", async () => {
    api.githubStatus.mockResolvedValue({ installed: true, signedIn: true, login: "octocat" });
    const c = await card();
    expect(within(c).getByTestId("github-connected").textContent).toBe("Connected as @octocat");
    expect(within(c).queryByTestId("github-hint")).toBeNull();
    expect(api.githubStatus).toHaveBeenCalledTimes(1);
    fireEvent.click(within(c).getByRole("button", { name: "Check again" }));
    await act(async () => {});
    expect(api.githubStatus).toHaveBeenCalledTimes(2);
  });

  it("a failed check shows Unknown", async () => {
    api.githubStatus.mockRejectedValue(new Error("boom"));
    const c = await card();
    expect(within(c).getByText("Unknown")).toBeTruthy();
  });
});
