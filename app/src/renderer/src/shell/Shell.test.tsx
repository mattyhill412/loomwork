// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installBridge, project, worker, type MockBridge } from "../test/mockBridge";
import { sortProjects } from "../state/projects";
import { plainError } from "../lib/format";
import { Shell } from "./Shell";
import { applyTheme, nextTheme } from "./theme";
import { VIEW_IDS, VIEWS } from "./views";

let api: MockBridge;
const tide = project();
const lantern = project({ id: "p2", name: "Lantern Keeper", path: "D:\\games\\lantern", lastOpenedAt: "2026-11-10T10:00:00.000Z" });

beforeEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset["theme"];
  api = installBridge({});
  api.projectsList.mockResolvedValue([lantern, tide]);
});
afterEach(() => cleanup());

const tab = (id: (typeof VIEW_IDS)[number]): HTMLElement => screen.getByRole("tab", { name: new RegExp(`^${VIEWS[id].label}`) });
const heading = (): string => screen.getByRole("heading", { level: 2 }).textContent ?? "";
const ready = async (): Promise<void> => {
  await screen.findByRole("button", { name: /Tide Pool/ });
};

describe("Shell", () => {
  it("renders the title bar, a rail button per view and the status bar with real counts", async () => {
    api.workersList.mockResolvedValue([worker({ id: 1, state: "running" }), worker({ id: 2, slug: "b", state: "blocked" })]);
    render(<Shell />);
    await ready();
    expect(screen.getByText("Loomwork")).toBeTruthy();
    expect(screen.getAllByRole("tab")).toHaveLength(VIEW_IDS.length);
    const status = screen.getByRole("contentinfo", { name: "Status" });
    await waitFor(() => expect(status.textContent).toContain("1 worker running"));
    expect(status.textContent).toContain("Unity 6000.2.1f1");
    expect(status.textContent).toContain("Git —");
    expect(status.textContent).not.toContain("Pocket Orchard");
    expect(within(tab("workers")).getByText("1")).toBeTruthy();
    expect(screen.getByText("1 needs you")).toBeTruthy();
  });

  it("switches views when a rail button is clicked", async () => {
    render(<Shell />);
    await ready();
    fireEvent.click(tab("assets")); // Assets is real since wave 6 (assets task)
    expect(heading()).toBe("Art and models");
    expect(tab("assets").getAttribute("aria-selected")).toBe("true");
  });

  it("moves through views with the arrow keys and keeps one tab stop", async () => {
    render(<Shell initialView="builds" />);
    await ready();
    tab("builds").focus();
    fireEvent.keyDown(tab("builds"), { key: "ArrowDown" });
    expect(heading()).toBe("Code");
    expect(document.activeElement).toBe(tab("code"));
    fireEvent.keyDown(tab("code"), { key: "End" });
    expect(heading()).toBe("Studio settings");
    expect(screen.getAllByRole("tab").filter((t) => t.tabIndex === 0)).toEqual([tab("settings")]);
  });

  it("opens the Git view from the status bar", async () => {
    render(<Shell />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Git: —" }));
    expect(heading()).toBe("Git and GitHub");
  });

  it("shows badges only for non-zero counts", async () => {
    render(<Shell badges={{ workers: 3, git: 0 }} />);
    await ready();
    expect(within(tab("workers")).getByText("3")).toBeTruthy();
    expect(tab("git").querySelector(".badge")).toBeNull();
  });

  it("lists real projects most recent first, switches, and closes with Escape", async () => {
    api.projectsTouch.mockResolvedValue({ ...lantern, lastOpenedAt: "2026-11-20T12:00:00.000Z" });
    render(<Shell initialView="builds" />);
    await ready();
    const btn = screen.getByRole("button", { name: /Tide Pool/ });
    fireEvent.click(btn);
    const menu = screen.getByRole("menu", { name: "Projects" });
    const items = within(menu).getAllByRole("menuitem").map((i) => i.textContent);
    expect(items[0]).toContain("Tide Pool");
    expect(items[1]).toContain("Lantern Keeper");
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(btn);

    fireEvent.click(btn);
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: /Lantern Keeper/ }));
    });
    expect(api.projectsTouch).toHaveBeenCalledWith("p2");
    expect(await screen.findByRole("button", { name: /Lantern Keeper/ })).toBeTruthy();
    expect(screen.getByRole("contentinfo").textContent).toContain("D:\\games\\lantern");
    expect(heading()).toBe("Wave 1");
    expect(api.workersList).toHaveBeenLastCalledWith("p2");
  });

  it("shows the app version in Settings", async () => {
    render(<Shell initialView="settings" />);
    expect(await screen.findByText("v0.1.0")).toBeTruthy();
  });
});

describe("projects empty state", () => {
  it("shows the welcome panel, then opens a folder: pickFolder → projectsAdd → projectsTouch", async () => {
    api.projectsList.mockResolvedValue([]);
    const added = project({ id: "new", name: "Reef", path: "D:\\games\\reef", lastOpenedAt: null });
    api.pickFolder.mockResolvedValue("D:\\games\\reef");
    api.projectsAdd.mockResolvedValue(added);
    api.projectsTouch.mockResolvedValue({ ...added, lastOpenedAt: "2026-11-20T12:00:00.000Z" });
    render(<Shell />);
    expect(await screen.findByRole("heading", { name: "Welcome to Loomwork" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /No project/ })).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Open a project folder" }));
    });
    expect(api.projectsAdd).toHaveBeenCalledWith("D:\\games\\reef");
    expect(api.projectsTouch).toHaveBeenCalledWith("new");
    expect(await screen.findByRole("button", { name: /Reef/ })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Welcome to Loomwork" })).toBeNull();
    expect(await screen.findByRole("heading", { name: "Wave 1" })).toBeTruthy();
  });

  it("does nothing when the picker is cancelled, and explains a failed add", async () => {
    api.projectsList.mockResolvedValue([]);
    render(<Shell />);
    const open = await screen.findByRole("button", { name: "Open a project folder" });
    await act(async () => fireEvent.click(open));
    expect(api.projectsAdd).not.toHaveBeenCalled();

    api.pickFolder.mockResolvedValue("D:\\nope");
    api.projectsAdd.mockRejectedValue(new Error("Error invoking remote method 'projects:add': Error: Not a folder: D:\\nope"));
    await act(async () => fireEvent.click(open));
    expect((await screen.findByRole("alert")).textContent).toBe("Not a folder: D:\\nope.");
  });

  it("opens an already-added folder from the switcher instead of failing", async () => {
    api.pickFolder.mockResolvedValue("d:\\GAMES\\lantern\\");
    api.projectsAdd.mockRejectedValue(new Error("This project is already in Loomwork: d:\\GAMES\\lantern"));
    api.projectsTouch.mockResolvedValue({ ...lantern, lastOpenedAt: "2026-11-20T12:00:00.000Z" });
    render(<Shell initialView="builds" />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: /Tide Pool/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: /Open an existing project folder/ }));
    });
    expect(api.projectsTouch).toHaveBeenCalledWith("p2");
    expect(await screen.findByRole("button", { name: /Lantern Keeper/ })).toBeTruthy();
  });
});

describe("helpers", () => {
  it("sortProjects puts the most recently opened first", () => {
    const never = project({ id: "n", lastOpenedAt: null, addedAt: "2026-11-30T00:00:00.000Z" });
    expect(sortProjects([lantern, never, tide]).map((p) => p.id)).toEqual(["p1", "p2", "n"]);
  });

  it("plainError strips IPC wrapping", () => {
    expect(plainError(new Error("Error invoking remote method 'commander:plan': Error: Claude Code is not signed in"))).toBe(
      "Claude Code is not signed in.",
    );
    expect(plainError(new Error("No handler registered for 'commander:plan'"))).toMatch(/isn't available/);
    expect(plainError(undefined)).toMatch(/Something went wrong/);
  });
});

describe("theme", () => {
  it("cycles system → light → dark → system from the title bar and sets data-theme", async () => {
    render(<Shell />);
    await ready();
    const root = document.documentElement;
    expect(root.dataset["theme"]).toBeUndefined();
    const toggle = (): HTMLElement => screen.getByRole("button", { name: /^Theme:/ });
    fireEvent.click(toggle());
    expect(root.dataset["theme"]).toBe("light");
    fireEvent.click(toggle());
    expect(root.dataset["theme"]).toBe("dark");
    expect(window.localStorage.getItem("greenlight.theme")).toBe("dark");
    fireEvent.click(toggle());
    expect(root.dataset["theme"]).toBeUndefined();
  });

  it("restores the saved theme and can be changed in Settings", async () => {
    window.localStorage.setItem("greenlight.theme", "dark");
    render(<Shell initialView="settings" />);
    expect(document.documentElement.dataset["theme"]).toBe("dark");
    const select = (await screen.findByRole("combobox", { name: "Theme" })) as HTMLSelectElement;
    expect(select.value).toBe("dark");
    await act(async () => {
      fireEvent.change(select, { target: { value: "light" } });
    });
    expect(document.documentElement.dataset["theme"]).toBe("light");
  });

  it("applyTheme and nextTheme", () => {
    const el = document.createElement("div");
    applyTheme("dark", el);
    expect(el.dataset["theme"]).toBe("dark");
    applyTheme("system", el);
    expect(el.dataset["theme"]).toBeUndefined();
    expect(nextTheme("dark")).toBe("system");
  });
});
