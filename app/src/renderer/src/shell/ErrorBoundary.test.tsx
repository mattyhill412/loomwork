// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installBridge, project, type MockBridge } from "../test/mockBridge";
import { onDemand } from "../lib/onDemand";
import { VIEW_COMPONENTS } from "../views";
import { DialogBoundary, PartBoundary, WindowBoundary } from "./ErrorBoundary";
import { homeFrom, redactHome } from "./errorDetails";
import { Shell } from "./Shell";
import { VIEWS, type ViewId } from "./views";

let api: MockBridge;
let broken = true;
const original = { ...VIEW_COMPONENTS };

/** Fails until `broken` is false. */
function Fragile(): ReactElement {
  if (broken) throw new Error("ENOENT: C:\\Users\\Mary Ann\\games\\tide-pool\\Builds");
  return <h2>All good</h2>;
}

beforeEach(() => {
  broken = true;
  window.localStorage.clear();
  vi.spyOn(console, "error").mockImplementation(() => {}); // React logs every caught error
  api = installBridge({});
  api.projectsList.mockResolvedValue([project()]);
  VIEW_COMPONENTS.builds = Fragile;
});
afterEach(() => {
  cleanup();
  Object.assign(VIEW_COMPONENTS, original);
  vi.restoreAllMocks();
});

const tab = (id: ViewId): HTMLElement => screen.getByRole("tab", { name: new RegExp(`^${VIEWS[id].label}`) });
const failed = (): Promise<HTMLElement> => screen.findByRole("alert");
const openShell = async (view: ViewId = "builds"): Promise<void> => {
  render(<Shell initialView={view} />);
  await screen.findByRole("button", { name: /Tide Pool/ });
};

describe("a view that throws", () => {
  it("is replaced by a focused message while the frame keeps working", async () => {
    await openShell();
    const message = await failed();
    expect(message.textContent).toContain("This view hit a problem");
    expect(message.textContent).toContain("Builds and play-tests couldn't be shown. Nothing that was running has been stopped");
    expect(document.activeElement).toBe(message);
    expect(screen.getByRole("contentinfo", { name: "Status" })).toBeTruthy();
    fireEvent.click(tab("code"));
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Code");
    expect(screen.queryByText("This view hit a problem")).toBeNull();
  });

  it("Try again mounts it again, and a second failure takes focus again", async () => {
    await openShell();
    await failed();
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    expect(document.activeElement).toBe(await failed());
    broken = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("heading", { name: "All good" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("switching away and back clears the error", async () => {
    await openShell();
    await failed();
    fireEvent.click(tab("code"));
    broken = false;
    fireEvent.click(tab("builds"));
    expect(screen.getByRole("heading", { name: "All good" })).toBeTruthy();
  });

  it("loads the view's code again if that's what failed", async () => {
    broken = false;
    const load = vi.fn(async () => ({ default: Fragile }));
    load.mockRejectedValueOnce(new Error("Failed to fetch dynamically imported module"));
    VIEW_COMPONENTS.builds = onDemand(load);
    await openShell();
    await failed();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "All good" })).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("doesn't take focus out of an open dialog", async () => {
    api.projectSetupGet.mockResolvedValue({ projectId: "p1", status: "not-started" } as never);
    await openShell("code");
    const dialog = await screen.findByRole("dialog");
    await act(async () => fireEvent.click(tab("builds")));
    await waitFor(() => expect(screen.getByText("This view hit a problem")).toBeTruthy());
    expect(dialog.contains(document.activeElement)).toBe(true);
  });
});

describe("Copy details", () => {
  const copyWith = async (writeText: (t: string) => Promise<void>): Promise<void> => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await openShell();
    await failed();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy details" })));
  };

  it("copies the message, component stack, version and view, without the home folder or user name", async () => {
    api.worktreeRootInfo.mockResolvedValue({ current: "E:\\w", isDefault: false, defaultPath: "C:\\Users\\Mary Ann\\loomwork-worktrees" });
    const writeText = vi.fn().mockResolvedValue(undefined);
    await copyWith(writeText);
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const text = writeText.mock.calls[0]![0] as string;
    expect(text).toContain("Loomwork 0.1.0");
    expect(text).toContain("Where: Builds and play-tests");
    expect(text).toContain("Error: Error: ENOENT: ~\\games\\tide-pool\\Builds");
    expect(text).toMatch(/Component stack:\n\s*at Fragile/);
    expect(text).not.toMatch(/Mary/i);
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
  });

  it("still works when the bridge doesn't, and shows the text if the clipboard refuses", async () => {
    api.appInfo.mockRejectedValue(new Error("gone"));
    api.worktreeRootInfo.mockRejectedValue(new Error("gone"));
    await copyWith(() => Promise.reject(new Error("denied")));
    const shown = await screen.findByLabelText("Error details");
    expect(shown.textContent).toContain("Loomwork unknown");
    expect(shown.textContent).not.toMatch(/Mary/i);
  });
});

describe("redactHome", () => {
  it.each([
    ["C:\\Users\\Mary Ann\\games\\x.cs", "~\\games\\x.cs"],
    ["at App (file:///C:/Users/Mary%20Ann/AppData/Local/x.js:1:2)", "at App (file:///~/AppData/Local/x.js:1:2)"],
    ['{"path":"C:\\\\Users\\\\mary\\\\games"}', '{"path":"~\\\\games"}'],
    ["c:\\users\\MARY~1\\AppData", "~\\AppData"],
    ["Not a folder: C:\\Users\\mary", "Not a folder: ~"],
    ["/Users/mary/games and /home/mary", "~/games and ~"],
    ["C:\\Users\\mary\\x; D:\\backup\\mary\\y; owner Mary", "~\\x; D:\\backup\\<user>\\y; owner <user>"],
    ["D:\\games\\tide-pool is missing", "D:\\games\\tide-pool is missing"],
  ])("%s", (text, expected) => expect(redactHome(text)).toBe(expected));

  it("knows a home folder in an unusual place", () => {
    const home = homeFrom("E:\\Profiles\\mary\\gl-worktrees");
    expect(home).toBe("E:\\Profiles\\mary");
    expect(redactHome("e:/profiles/mary/games, file:///E:/Profiles/mary/x", home)).toBe("~/games, file:///~/x");
    expect(homeFrom("D:\\worktrees")).toBeNull(); // the old default isn't inside the home folder
    expect(homeFrom(undefined)).toBeNull();
  });
});

describe("around the views", () => {
  it("a failing part leaves the rest of the frame alone and can be tried again", () => {
    render(
      <>
        <PartBoundary name="The usage notice" as="chip">
          <Fragile />
        </PartBoundary>
        <p>Still here</p>
      </>,
    );
    expect(screen.getByRole("alert").textContent).toContain("The usage notice hit a problem.");
    expect(screen.getByText("Still here")).toBeTruthy();
    broken = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("heading", { name: "All good" })).toBeTruthy();
  });

  it("a failing project setup dialog leaves the view alone", async () => {
    api.projectSetupGet.mockResolvedValue({ projectId: "p1", status: "not-started" } as never);
    api.projectDetect.mockResolvedValue([null] as never); // not a list of checks: drawing it throws
    await openShell("code");
    expect(await screen.findByText("Project setup hit a problem.")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Code");
  });

  it("a failing dialog is replaced by one that closes", () => {
    const onClose = vi.fn();
    render(
      <DialogBoundary name="New project" onClose={onClose}>
        <Fragile />
      </DialogBoundary>,
    );
    expect(screen.getByRole("dialog", { name: "New project hit a problem" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("an error in the frame itself shows a full-window message with Reload window", () => {
    const reload = vi.fn();
    render(
      <WindowBoundary reload={reload}>
        <Fragile />
      </WindowBoundary>,
    );
    expect(document.activeElement).toBe(screen.getByRole("alert"));
    fireEvent.click(screen.getByRole("button", { name: "Reload window" }));
    expect(reload).toHaveBeenCalled();
  });
});
