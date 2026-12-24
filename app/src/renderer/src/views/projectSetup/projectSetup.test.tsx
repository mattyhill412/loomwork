// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPEN_CHAT_EVENT } from "@shared/chat";
import { CHECK } from "@shared/projectSetup";
import type { SetupCheck } from "@shared/setup";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { resetContextStatus } from "../context/ContextBanner";
import { resetSetupGate } from "./SetupGate";

let api: MockBridge;
const tide = project();

const ok = (id: string, label: string, detail?: string): SetupCheck => ({ id, label, status: "ok", ...(detail ? { detail } : {}) });
const fail = (id: string, label: string, cmd: string): SetupCheck => ({ id, label, status: "fail", detail: `${label} is missing`, fix: [{ text: `Fix ${label}:`, command: cmd }] });

const detected: SetupCheck[] = [
  ok(CHECK.engine, "The engine is recognised", "Unity"),
  ok(CHECK.agentInstalled, "Claude Code is installed"),
  ok(CHECK.gitRepo, "The project is a git repo"),
  fail(CHECK.gitDev, "There's a dev branch", "git switch -c dev"),
  ok(CHECK.gitIdentity, "Your git name and email are set"),
  ok(CHECK.gitRemote, "It's connected to GitHub"),
  fail(CHECK.unityEditor, "Unity 6000.6.8f1 is installed", "unity-install"),
  ok(CHECK.mcpPackage, "The Unity MCP package is installed"),
  fail(CHECK.mcpConfig, ".mcp.json points at the Unity MCP server", "mcp-json-template"),
];

beforeEach(() => {
  window.localStorage.clear();
  resetSetupGate();
  resetContextStatus();
  api = installBridge({});
  api.projectsList.mockResolvedValue([tide]);
  api.projectSetupGet.mockResolvedValue({ projectId: "p1", status: "not-started" });
  api.projectDetect.mockResolvedValue(detected);
  api.projectCreateDevBranch = vi.fn().mockResolvedValue(detected.map((c) => (c.id === CHECK.gitDev ? ok(c.id, c.label) : c)));
  api.projectCompileCheck = vi.fn().mockResolvedValue(ok(CHECK.compile, "The project compiles", "Compile OK"));
});
afterEach(() => cleanup());

const dialog = async (): Promise<HTMLElement> => screen.findByRole("dialog");
const click = (name: string | RegExp): boolean => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name }));
const title = (): string => within(screen.getByRole("dialog")).getByRole("heading", { level: 2 }).textContent ?? "";

describe("project setup flow", () => {
  it("doesn't show for a project that's already set up (existing projects)", async () => {
    api.projectSetupGet.mockResolvedValue({ projectId: "p1", status: "done" });
    render(<Shell />);
    await screen.findByRole("button", { name: /Tide Pool/ });
    await waitFor(() => expect(api.projectSetupGet).toHaveBeenCalledWith("p1"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("detect → pre-filled questions → only missing steps → test all → failure fix, Try again, Ask Claude → Finish saves", async () => {
    const opened = vi.fn();
    window.addEventListener(OPEN_CHAT_EVENT, opened as EventListener);
    api.chatCreate.mockResolvedValue({ id: "c9", title: "Setup help: Tide Pool", createdAt: "", updatedAt: "", preview: "", messages: [] });
    const mcpDown: SetupCheck = { id: CHECK.mcpServer, label: "The Unity editor bridge is running", status: "fail", detail: "connection refused", fix: [{ text: "Open Window > MCP for Unity and start the server." }] };
    api.projectTestAll.mockResolvedValueOnce([ok(CHECK.agentReply, "Your Claude replies"), mcpDown]).mockResolvedValueOnce([ok(CHECK.agentReply, "Your Claude replies"), { ...mcpDown, status: "ok", fix: undefined }]);

    render(<Shell />);
    const d = await dialog();
    // 1. detection checklist
    expect(await within(d).findByText("There's a dev branch")).toBeTruthy();
    expect(title()).toBe("What you already have");
    click("Next");
    // 2. questions, pre-filled from detection
    expect(title()).toBe("Your engine");
    expect((within(d).getByRole("radio", { name: /Unity/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(d).getByRole("radio", { name: /Godot/ }));
    expect(within(d).getByText(/doesn't support Godot yet/)).toBeTruthy();
    fireEvent.click(within(d).getByRole("radio", { name: /Unity/ }));
    click("Next");
    expect(title()).toBe("Your coding agent");
    expect((within(d).getByRole("radio", { name: /Claude Code/ }) as HTMLInputElement).checked).toBe(true);
    click("Next");
    expect(title()).toBe("The editor bridge");
    expect((within(d).getByRole("radio", { name: /Yes, set up/ }) as HTMLInputElement).checked).toBe(true); // MCP package detected
    click("Next");
    expect(title()).toBe("Version control");
    expect((within(d).getByRole("radio", { name: /GitHub/ }) as HTMLInputElement).checked).toBe(true);
    click("Next");
    // 3. only what's missing
    expect(title()).toBe("What's left to do");
    const pres = Array.from(d.querySelectorAll(".fix-steps pre")).map((p) => p.textContent);
    expect(pres).toEqual(["git switch -c dev", "unity-install", "mcp-json-template"]);
    expect(within(d).getAllByRole("button", { name: "Copy" })).toHaveLength(3);
    // create dev for me (with confirmation)
    click("Create dev branch for me");
    click("Yes, create dev");
    await waitFor(() => expect(api.projectCreateDevBranch).toHaveBeenCalledWith("p1"));
    await waitFor(() => expect(Array.from(d.querySelectorAll(".fix-steps pre")).map((p) => p.textContent)).toEqual(["unity-install", "mcp-json-template"]));
    click("Next");
    // 4. test all: failure shows its fix, Try again, Ask Claude
    expect(title()).toBe("Test everything");
    const failed = await within(d).findByText("The Unity editor bridge is running");
    const row = failed.closest("li")!;
    expect(within(row as HTMLElement).getByText(/start the server/)).toBeTruthy();
    click("Ask Claude for help");
    await waitFor(() => expect(api.chatCreate).toHaveBeenCalled());
    const [, opts] = api.chatCreate.mock.calls[0]!;
    expect(opts?.title).toBe("Setup help: Tide Pool");
    expect(opts?.context).toContain("unity.mcp.server");
    expect(opts?.context).toContain("connection refused");
    expect(opts?.context).toContain("OS: win32");
    await waitFor(() => expect(opened).toHaveBeenCalled());
    expect((opened.mock.calls[0]![0] as CustomEvent).detail).toEqual({ chatId: "c9" });
    window.removeEventListener(OPEN_CHAT_EVENT, opened as EventListener);
    // Asking for help closes the modal so the chat shows; the project isn't marked done.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.projectSetupSave).not.toHaveBeenCalled();
  });

  it("Try again reruns the tests, the compile check is optional, Finish saves done", async () => {
    api.projectTestAll
      .mockResolvedValueOnce([{ id: CHECK.agentReply, label: "Your Claude replies", status: "fail", detail: "Please run /login", fix: [{ text: "Sign in", command: "claude" }] }])
      .mockResolvedValueOnce([ok(CHECK.agentReply, "Your Claude replies")]);
    render(<Shell />);
    const d = await dialog();
    await within(d).findByText("There's a dev branch");
    for (let i = 0; i < 6; i++) click("Next");
    expect(title()).toBe("Test everything");
    await within(d).findByText("Please run /login");
    expect(api.projectCompileCheck).not.toHaveBeenCalled(); // off by default
    click("Try again");
    await within(d).findByText("Everything's connected.");
    expect(api.projectTestAll).toHaveBeenCalledTimes(2);
    click("Run a compile check");
    await within(d).findByText("Compile OK");
    click("Finish");
    await waitFor(() => expect(api.projectSetupSave).toHaveBeenCalled());
    const saved = api.projectSetupSave.mock.calls[0]![0];
    expect(saved).toMatchObject({ projectId: "p1", status: "done", answers: { engine: "unity", agent: "claude-code", editorBridge: true, extra: { versionControl: "github" } } });
    expect(typeof saved.finishedAt).toBe("string");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  for (const n of [0, 1, 2, 3, 4, 5, 6]) {
    it(`Skip on step ${n + 1} saves skipped`, async () => {
      render(<Shell />);
      const d = await dialog();
      await within(d).findByText("There's a dev branch");
      for (let i = 0; i < n; i++) click("Next");
      click("Skip, I'm already set up");
      await waitFor(() => expect(api.projectSetupSave).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p1", status: "skipped" })));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });
  }

  it("non-Unity engines skip the bridge question and get git-only guidance", async () => {
    api.projectDetect.mockResolvedValue([ok(CHECK.engine, "The engine is recognised", "Godot"), fail(CHECK.gitDev, "There's a dev branch", "git switch -c dev"), fail(CHECK.unityEditor, "Unity", "unity-install")]);
    render(<Shell />);
    const d = await dialog();
    await within(d).findByText("There's a dev branch");
    click("Next");
    expect((within(d).getByRole("radio", { name: /Godot/ }) as HTMLInputElement).checked).toBe(true);
    click("Next");
    click("Next");
    expect(title()).toBe("Version control");
    click("Next");
    expect(within(d).getByText(/doesn't support Godot yet/)).toBeTruthy();
    expect(Array.from(d.querySelectorAll(".fix-steps pre")).map((p) => p.textContent)).toEqual(["git switch -c dev"]);
  });
});

describe("Engine view", () => {
  it("shows the saved setup, tests connections and can run setup again", async () => {
    api.projectSetupGet.mockResolvedValue({ projectId: "p1", status: "done", answers: { engine: "unity", agent: "claude-code", editorBridge: false, extra: { versionControl: "none" } }, finishedAt: "2026-11-20T10:00:00.000Z" });
    api.projectTestAll.mockResolvedValue([ok(CHECK.agentReply, "Your Claude replies")]);
    render(<Shell initialView="engine" />);
    const summary = await screen.findByTestId("setup-summary");
    expect(within(summary).getByText("Set up")).toBeTruthy();
    expect(within(summary).getByText("Off")).toBeTruthy();
    expect(within(summary).getByText("Just this computer")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Test connections" }));
    await screen.findByText("Your Claude replies");
    fireEvent.click(screen.getByRole("button", { name: "Run setup again" }));
    await screen.findByText("There's a dev branch");
    expect(screen.getByRole("heading", { name: "What you already have" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skip, I'm already set up" }));
    await waitFor(() => expect(api.projectSetupSave).toHaveBeenCalledWith(expect.objectContaining({ status: "skipped", answers: expect.objectContaining({ editorBridge: false }) })));
  });
});
