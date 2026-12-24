// @vitest-environment jsdom
// The views converted to SplitPane still show their content, and their panels resize, collapse and remember it.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installBridge, project, wave, worker, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../Shell";
import { VIEWS } from "../views";
import { LAYOUT_PREFIX } from "./storage";

let api: MockBridge;
beforeEach(() => {
  window.localStorage.clear();
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const pane = (id: string): HTMLElement => document.querySelector(`[data-pane="${id}"]`) as HTMLElement;
const hidden = (el: HTMLElement): boolean => !!el.closest(".split-pane-body")?.hasAttribute("hidden");

describe("Design doc layout", () => {
  it("keeps the waves, editor and commander, all resizable, with waves and commander collapsible", async () => {
    api.wavesList.mockResolvedValue([wave({ n: 1, status: "draft", designText: "Crabs" })]);
    render(<Shell />);
    await screen.findByRole("textbox", { name: "Design doc for wave 1" });
    const waves = screen.getByRole("complementary", { name: "Waves" });
    const commander = screen.getByRole("complementary", { name: "Commander" });
    expect(within(waves).getByRole("button", { name: /Wave 1/ })).toBeTruthy();
    expect(screen.getAllByRole("separator")).toHaveLength(2);

    fireEvent.keyDown(screen.getByRole("separator", { name: "Resize Waves" }), { key: "ArrowRight" });
    expect(pane("waves").style.flex).toBe("0 0 246px");

    fireEvent.click(screen.getByRole("button", { name: "Hide Commander" }));
    expect(hidden(commander)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Hide Waves" }));
    expect(hidden(waves)).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(LAYOUT_PREFIX + "doc")!)).toEqual({ sizes: { waves: 246 }, collapsed: { commander: true, waves: true } });

    // Remembered across a remount.
    cleanup();
    render(<Shell />);
    await screen.findByRole("textbox", { name: "Design doc for wave 1" });
    expect(hidden(screen.getByRole("complementary", { name: "Waves", hidden: true }))).toBe(true);
    fireEvent.click(screen.getAllByRole("button", { name: "Show Waves" })[0]!);
    expect(hidden(screen.getByRole("complementary", { name: "Waves" }))).toBe(false);
    expect(pane("waves").style.flex).toBe("0 0 246px");
  });
});

describe("Git layout", () => {
  it("shows the three sections side by side with dividers, keeping the narrow-width tabs", async () => {
    api.gitOverview.mockResolvedValue({
      projectId: "p1",
      isRepo: true,
      branch: "dev",
      remoteUrl: null,
      remoteWebUrl: null,
      branches: [{ name: "dev", current: true, sha: "a".repeat(40), kind: "dev" }],
      versions: [],
      commits: [],
      changes: [],
      fetchedAt: null,
    });
    render(<Shell initialView="git" />);
    await screen.findByTestId("git-history");
    expect(screen.getByTestId("git-branches")).toBeTruthy();
    expect(screen.getByTestId("git-changes")).toBeTruthy();
    expect(screen.getAllByRole("separator")).toHaveLength(2);
    expect(pane("history").className).toContain("active");
    fireEvent.click(screen.getByRole("tab", { name: "Uncommitted changes" }));
    expect(pane("changes").className).toContain("active");
    expect(pane("history").className).not.toContain("active");
    // No collapse buttons here: the three columns only resize.
    expect(screen.queryByRole("button", { name: /^Hide / })).toBeNull();
  });
});

describe("Chat layout", () => {
  it("the chat list resizes and collapses, the conversation stays", async () => {
    api.chatList.mockResolvedValue([]);
    render(<Shell initialView="chat" />);
    const list = await screen.findByRole("complementary", { name: "Chats" });
    expect(screen.getByRole("textbox", { name: "Message" })).toBeTruthy();
    const sep = screen.getByRole("separator", { name: "Resize Chats" });
    fireEvent.keyDown(sep, { key: "ArrowLeft", shiftKey: true });
    expect(pane("list").style.flex).toBe("0 0 206px");
    fireEvent.keyDown(sep, { key: "Enter" });
    expect(hidden(list)).toBe(true);
    expect(screen.getByRole("textbox", { name: "Message" })).toBeTruthy();
  });
});

describe("Rail labels", () => {
  it("toggles the labels off and on and remembers it", async () => {
    render(<Shell />);
    await screen.findByRole("button", { name: /Tide Pool/ });
    const toggle = screen.getByRole("button", { name: "Icons only" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(document.querySelector(".rail-wrap")!.className).toContain("compact");
    // The tabs keep their names for screen readers.
    expect(screen.getByRole("tab", { name: new RegExp(`^${VIEWS.doc.label}`) })).toBeTruthy();
    cleanup();
    render(<Shell />);
    await screen.findByRole("button", { name: /Tide Pool/ });
    expect(document.querySelector(".rail-wrap")!.className).toContain("compact");
    fireEvent.click(screen.getByRole("button", { name: "Icons only" }));
    expect(document.querySelector(".rail-wrap")!.className).not.toContain("compact");
  });
});

describe("Workers layout", () => {
  it("still renders the worker's latest log in a region", async () => {
    api.workersList.mockResolvedValue([worker({ id: 1, state: "running", lastText: "Building the crab" })]);
    render(<Shell initialView="workers" />);
    const log = await screen.findByRole("region", { name: "Latest from the worker" });
    expect(log.textContent).toContain("Building the crab");
  });
});
