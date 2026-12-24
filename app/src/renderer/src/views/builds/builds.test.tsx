// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuildInfo } from "@shared/release";
import { installBridge, project, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { formatElapsed, formatSize } from "./format";
import { upsertBuild } from "./useBuilds";

let api: MockBridge;
let push: (b: BuildInfo) => void;

const build = (over: Partial<BuildInfo> = {}): BuildInfo => ({
  id: 1,
  projectId: "p1",
  version: null,
  commit: "8655518abcdef0123456789",
  status: "ok",
  startedAt: "2026-11-20T10:00:00.000Z",
  finishedAt: "2026-11-20T10:05:00.000Z",
  exePath: "C:\\builds\\p1\\1\\player\\TidePool.exe",
  sizeBytes: 88 * 1024 * 1024,
  tests: { edit: { passed: 12, failed: 0, skipped: 0 }, play: { passed: 4, failed: 0, skipped: 1 } },
  screenshots: [],
  logPath: "C:\\builds\\p1\\1\\build.log",
  ...over,
});

beforeEach(() => {
  const listeners = new Set<(b: BuildInfo) => void>();
  api = installBridge({
    onBuildUpdate: vi.fn((fn: (b: BuildInfo) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }),
    buildsScreenshot: vi.fn(async (_id: number, i: number) => `data:image/png;base64,SHOT${i}`),
    buildsShowInFolder: vi.fn(async () => {}),
    buildsPlay: vi.fn(async () => {}),
  });
  api.projectsList.mockResolvedValue([project()]);
  push = (b) => act(() => listeners.forEach((fn) => fn(b)));
});
afterEach(() => cleanup());

async function open(builds: BuildInfo[] = []): Promise<void> {
  api.buildsList.mockResolvedValue(builds);
  render(<Shell initialView="builds" />);
  await screen.findByRole("heading", { name: "Playable builds" });
  await act(async () => {});
}

describe("Builds view", () => {
  it("shows an empty state, then Build now starts a build with tests on by default", async () => {
    await open();
    expect(screen.getByText("No builds yet")).toBeTruthy();
    api.buildsStart.mockResolvedValue(build({ status: "queued", exePath: undefined, sizeBytes: undefined, tests: undefined, logPath: undefined }));
    fireEvent.click(screen.getByRole("button", { name: "Build now" }));
    await act(async () => {});
    expect(api.buildsStart).toHaveBeenCalledWith("p1", { runTests: true });
    expect(within(screen.getByTestId("build-1")).getByText("Waiting")).toBeTruthy();
  });

  it("the Run tests first box turns tests off", async () => {
    await open();
    api.buildsStart.mockResolvedValue(build({ status: "queued" }));
    const box = screen.getByRole("checkbox", { name: "Run tests first" }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Build now" }));
    await act(async () => {});
    expect(api.buildsStart).toHaveBeenCalledWith("p1", { runTests: false });
  });

  it("shows live stages from onBuildUpdate, then the finished build", async () => {
    await open();
    const running = build({ status: "running", finishedAt: null, exePath: undefined, sizeBytes: undefined, tests: undefined, startedAt: new Date().toISOString() });
    push({ ...running, stage: "testing-edit" });
    const card = screen.getByTestId("build-1");
    expect(within(card).getByRole("status").textContent).toMatch(/^Testing \(EditMode\)…0:0\d$/);
    push({ ...running, stage: "testing-play" });
    expect(within(card).getByRole("status").textContent).toMatch(/Testing \(PlayMode\)…/);
    push({ ...running, stage: "building" });
    expect(within(card).getByRole("status").textContent).toMatch(/Building the player…/);
    push({ ...running, stage: "screenshots" });
    expect(within(card).getByRole("status").textContent).toMatch(/Taking screenshots…/);
    expect(within(card).getByRole("button", { name: "Cancel" })).toBeTruthy();
    push(build());
    expect(within(screen.getByTestId("build-1")).queryByRole("status")).toBeNull();
    expect(within(screen.getByTestId("build-1")).getByText("Ready to play")).toBeTruthy();
    // Updates for other projects are ignored.
    push(build({ id: 9, projectId: "other" }));
    expect(screen.queryByTestId("build-9")).toBeNull();
  });

  it("lists builds newest first with commit, size, tests, log and screenshots", async () => {
    await open([build({ id: 1 }), build({ id: 2, version: "v0.5.0", screenshots: ["a.png", "b.png"] })]);
    const cards = screen.getAllByRole("article");
    expect(cards.map((c) => c.getAttribute("aria-label"))).toEqual(["Build 2", "Build 1"]);
    const c = within(cards[0]);
    expect(c.getByText("v0.5.0 build")).toBeTruthy();
    expect(c.getByText("Latest")).toBeTruthy();
    expect(c.getByText("8655518")).toBeTruthy();
    expect(c.getByText("88.0 MB")).toBeTruthy();
    expect(c.getByText("EditMode 12 passed")).toBeTruthy();
    expect(c.getByText("PlayMode 4 passed, 1 skipped")).toBeTruthy();
    expect(c.getByText("C:\\builds\\p1\\1\\build.log")).toBeTruthy();
    await act(async () => {});
    expect(api.buildsScreenshot).toHaveBeenCalledWith(2, 0);
    expect(api.buildsScreenshot).toHaveBeenCalledWith(2, 1);
    fireEvent.click(c.getByRole("button", { name: "Enlarge screenshot 2" }));
    const dialog = screen.getByRole("dialog");
    expect((within(dialog).getByRole("img") as HTMLImageElement).src).toBe("data:image/png;base64,SHOT1");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Play and Show in folder call the bridge", async () => {
    await open([build({ id: 3 })]);
    const c = within(screen.getByTestId("build-3"));
    fireEvent.click(c.getByRole("button", { name: "Play" }));
    fireEvent.click(c.getByRole("button", { name: "Show in folder" }));
    await act(async () => {});
    expect(api.buildsPlay).toHaveBeenCalledWith(3);
    expect(api.buildsShowInFolder).toHaveBeenCalledWith(3);
  });

  it("shows a failed build's plain error and no Play button", async () => {
    await open([build({ status: "failed", exePath: undefined, error: "The EditMode tests didn't pass, so the game wasn't built: 2 EditMode tests failed." })]);
    const c = within(screen.getByTestId("build-1"));
    expect(c.getByText("Failed")).toBeTruthy();
    expect(c.getByTestId("build-error").textContent).toMatch(/EditMode tests didn't pass/);
    expect(c.queryByRole("button", { name: "Play" })).toBeNull();
  });

  it("shows why Build now failed", async () => {
    await open();
    api.buildsStart.mockRejectedValue(new Error("Error invoking remote method 'builds:start': BuildError: Project p1 not found."));
    fireEvent.click(screen.getByRole("button", { name: "Build now" }));
    await act(async () => {});
    expect(screen.getByRole("alert").textContent).toBe("Project p1 not found.");
  });
});

describe("title bar Play latest build", () => {
  const playButton = (): HTMLButtonElement => screen.getByRole("button", { name: "Play latest build" }) as HTMLButtonElement;

  it("is disabled with a tooltip when there's no ok build", async () => {
    await open([build({ status: "failed", exePath: undefined })]);
    expect(playButton().disabled).toBe(true);
    expect(playButton().title).toBe("No build yet. Build the game from the Builds view first.");
  });

  it("is enabled once a build is ok, and plays the latest", async () => {
    await open();
    expect(playButton().disabled).toBe(true);
    push(build({ id: 4 }));
    expect(playButton().disabled).toBe(false);
    api.buildsPlayLatest.mockResolvedValue(undefined);
    fireEvent.click(playButton());
    await act(async () => {});
    expect(api.buildsPlayLatest).toHaveBeenCalledWith("p1");
  });

  it("shows the reason in the tooltip when launching fails", async () => {
    await open([build()]);
    api.buildsPlayLatest.mockRejectedValue(new Error("The latest build's files are gone. Build the game again from the Builds view."));
    fireEvent.click(playButton());
    await act(async () => {});
    expect(playButton().title).toMatch(/files are gone/);
  });
});

describe("helpers", () => {
  it("formats sizes and elapsed time, and keeps builds newest first", () => {
    expect(formatSize(900)).toBe("900 bytes");
    expect(formatSize(414 * 1024 * 1024)).toBe("414 MB");
    expect(formatSize(undefined)).toBeNull();
    expect(formatElapsed(65_000)).toBe("1:05");
    expect(formatElapsed(3_723_000)).toBe("1:02:03");
    expect(upsertBuild([build({ id: 1 })], build({ id: 2 })).map((b) => b.id)).toEqual([2, 1]);
    expect(upsertBuild([build({ id: 2, status: "running" })], build({ id: 2 }))[0].status).toBe("ok");
  });
});
