// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { resetContextStatus, useContextStatus } from "./ContextBanner";

const FILE = "D:\games\tide-pool\CLAUDE.md";
const status = (installed: boolean, upToDate: boolean, supported = true) => ({ supported, installed, upToDate, file: FILE });

let api: MockBridge;
beforeEach(() => {
  resetContextStatus();
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
});
afterEach(() => cleanup());

const banner = (): HTMLElement | null => document.querySelector(".ctx-banner");

describe("ContextBanner", () => {
  it("asks to add the rules when CLAUDE.md has none, and explains what it touches", async () => {
    api.contextStatus.mockResolvedValue(status(false, false));
    render(<Shell />);
    expect(await screen.findByText("Loomwork needs to add its rules for agents to CLAUDE.md.")).toBeTruthy();
    expect(screen.getByText(/What's this\?.*only ever changes that section/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add rules" })).toBeTruthy();
    expect(api.contextStatus).toHaveBeenCalledWith("p1");
  });

  it("asks to update when the section is out of date", async () => {
    api.contextStatus.mockResolvedValue(status(true, false));
    render(<Shell />);
    expect(await screen.findByText("Loomwork's rules in CLAUDE.md are out of date.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Update" })).toBeTruthy();
  });

  it("shows nothing when the rules are current or the engine is unsupported", async () => {
    render(<Shell />);
    await waitFor(() => expect(api.contextStatus).toHaveBeenCalled());
    expect(banner()).toBeNull();
    cleanup();
    resetContextStatus();
    api.contextStatus.mockResolvedValue(status(false, false, false));
    render(<Shell />);
    await waitFor(() => expect(api.contextStatus).toHaveBeenCalledTimes(2));
    expect(banner()).toBeNull();
  });

  it("Add rules: installs, then says to commit and lists the changed files", async () => {
    api.contextStatus.mockResolvedValueOnce(status(false, false)).mockResolvedValue(status(true, true));
    api.contextInstall.mockResolvedValue({ changed: ["CLAUDE.md", "tools/greenlight/check.ps1"] });
    render(<Shell />);
    fireEvent.click(await screen.findByRole("button", { name: "Add rules" }));
    expect(await screen.findByText("Added — commit CLAUDE.md when you're ready.")).toBeTruthy();
    expect(screen.getByText("Changed: CLAUDE.md, tools/greenlight/check.ps1")).toBeTruthy();
    expect(api.contextInstall).toHaveBeenCalledWith("p1");
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(banner()).toBeNull();
  });

  it("rebrand: shows the install note (an edited old folder kept) under the Changed list", async () => {
    api.contextStatus.mockResolvedValueOnce(status(true, false)).mockResolvedValue(status(true, true));
    const note = "tools/greenlight was kept because you edited it. Delete it when you no longer need it.";
    api.contextInstall.mockResolvedValue({ changed: ["CLAUDE.md"], note } as never);
    render(<Shell />);
    fireEvent.click(await screen.findByRole("button", { name: "Update" }));
    expect(await screen.findByText("Changed: CLAUDE.md")).toBeTruthy();
    expect(screen.getByTestId("ctx-added-note").textContent).toBe(note);
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(banner()).toBeNull();
  });

  it("shows the error and keeps the button when adding fails", async () => {
    api.contextStatus.mockResolvedValue(status(false, false));
    api.contextInstall.mockRejectedValue(new Error("Error invoking remote method 'context:install': Error: EACCES"));
    render(<Shell />);
    fireEvent.click(await screen.findByRole("button", { name: "Add rules" }));
    expect((await screen.findByRole("alert")).textContent).toContain("EACCES");
    expect(screen.getByRole("button", { name: "Add rules" })).toBeTruthy();
  });
});

describe("useContextStatus", () => {
  it("needsRules is shared: it flips for every reader once the banner adds the rules", async () => {
    api.contextStatus.mockResolvedValueOnce(status(false, false)).mockResolvedValue(status(true, true));
    const other = renderHook(() => useContextStatus("p1"));
    await waitFor(() => expect(other.result.current.needsRules).toBe(true));
    render(<Shell />);
    fireEvent.click(await screen.findByRole("button", { name: "Add rules" }));
    await waitFor(() => expect(other.result.current.needsRules).toBe(false));
  });

  it("is false while loading, with no project, and for unsupported engines", async () => {
    api.contextStatus.mockResolvedValue(status(false, false, false));
    const none = renderHook(() => useContextStatus(null));
    expect(none.result.current.needsRules).toBe(false);
    const h = renderHook(() => useContextStatus("p1"));
    expect(h.result.current.needsRules).toBe(false);
    await act(async () => {});
    expect(h.result.current.status?.supported).toBe(false);
    expect(h.result.current.needsRules).toBe(false);
  });

  // project-contract: a CLAUDE.md with only the old 0.9.5 section gets the update offered, but Plan wave isn't blocked.
  it("an old-name section offers the update without blocking planning", async () => {
    api.contextStatus.mockResolvedValue({ ...status(true, false), legacySection: true } as ReturnType<typeof status>);
    const h = renderHook(() => useContextStatus("p1"));
    await waitFor(() => expect(h.result.current.offerRules).toBe(true));
    expect(h.result.current.needsRules).toBe(false);
    render(<Shell />);
    expect(await screen.findByRole("button", { name: "Update" })).toBeTruthy();
  });
});
