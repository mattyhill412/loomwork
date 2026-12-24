// @vitest-environment jsdom
// run-all-progress: the stage list and platform rows of "Run all tests on dev", restored on mount and kept after the run.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunAllProgress } from "@shared/wave10";
import { installBridge, type MockBridge } from "../../test/mockBridge";
import { platformCounts, RunAllProgressView } from "./RunAllProgress";
import { SafetyNet } from ".";

let api: MockBridge;
beforeEach(() => {
  api = installBridge();
});
afterEach(() => cleanup());

const T0 = "2026-11-22T12:00:00.000Z";
const at = (s: number) => new Date(Date.parse(T0) + s * 1000).toISOString();

const running = (over: Partial<RunAllProgress> = {}): RunAllProgress => ({
  projectId: "p1",
  stage: "play-tests",
  startedAt: T0,
  stageStartedAt: at(70),
  steps: [
    { stage: "latest-dev", state: "done", startedAt: T0, finishedAt: at(5) },
    { stage: "second-copy", state: "done", startedAt: at(5), finishedAt: at(20) },
    { stage: "compiling", state: "done", startedAt: at(20), finishedAt: at(70) },
    { stage: "edit-tests", state: "running", startedAt: at(70) },
    { stage: "play-tests", state: "running", startedAt: at(70) },
  ],
  platforms: {
    editMode: { state: "running", startedAt: at(70), passed: 400, failed: 0, skipped: 0, total: 2100 },
    playMode: { state: "running", startedAt: at(70) },
  },
  ...over,
});

const finished = (): RunAllProgress => ({
  projectId: "p1",
  stage: "failed",
  detail: "1 test failed",
  startedAt: T0,
  stageStartedAt: at(600),
  finishedAt: at(600),
  steps: [
    { stage: "latest-dev", state: "done", startedAt: T0, finishedAt: at(5) },
    { stage: "compiling", state: "done", startedAt: at(5), finishedAt: at(65) },
    { stage: "edit-tests", state: "done", startedAt: at(65), finishedAt: at(300) },
    { stage: "play-tests", state: "failed", startedAt: at(300), finishedAt: at(590), detail: "1 test failed" },
    { stage: "reading", state: "done", startedAt: at(590), finishedAt: at(600) },
  ],
  platforms: {
    editMode: { state: "done", startedAt: at(65), finishedAt: at(300), passed: 2100, failed: 0, skipped: 3 },
    playMode: { state: "failed", startedAt: at(300), finishedAt: at(590), passed: 879, failed: 1, skipped: 0, detail: "1 test failed" },
  },
});

const mark = (row: HTMLElement) => row.querySelector(".run-all-mark")!.getAttribute("aria-label");

describe("RunAllProgressView", () => {
  it("shows a tick, spinner or cross per stage with its time", () => {
    render(<RunAllProgressView progress={finished()} />);
    expect(mark(screen.getByTestId("run-all-step-latest-dev"))).toBe("Done");
    expect(mark(screen.getByTestId("run-all-step-play-tests"))).toBe("Failed");
    expect(screen.getByTestId("run-all-step-edit-tests").textContent).toContain("Running EditMode tests");
    expect(screen.getByTestId("run-all-step-edit-tests").textContent).toContain("3:55");
    expect(screen.getByTestId("run-all-final").textContent).toContain("Failed");
    expect(screen.getByTestId("run-all-final").textContent).toContain("1 test failed");
    expect(screen.getByTestId("run-all-total").textContent).toBe("10:00");
    expect(screen.getByTestId("run-all-EditMode").textContent).toContain("2100 passed, 3 skipped");
    expect(screen.getByTestId("run-all-PlayMode").textContent).toContain("879 passed, 1 failed");
  });

  it("running: spinners, both platforms at once, and no invented count", () => {
    render(<RunAllProgressView progress={running()} />);
    expect(mark(screen.getByTestId("run-all-step-edit-tests"))).toBe("Running");
    expect(mark(screen.getByTestId("run-all-step-play-tests"))).toBe("Running");
    expect(screen.getByTestId("run-all-step-second-copy").textContent).toContain("Preparing the second copy");
    expect(screen.getByTestId("run-all-EditMode").textContent).toContain("400 of 2100 done");
    const play = screen.getByTestId("run-all-PlayMode").textContent!;
    expect(play).toContain("Running…");
    expect(play).not.toMatch(/\d+ (of|done|passed)/);
    expect(screen.queryByTestId("run-all-final")).toBeNull();
  });

  it("waiting and skipped platforms", () => {
    render(
      <RunAllProgressView
        progress={running({
          stage: "compiling",
          steps: [{ stage: "compiling", state: "running", startedAt: T0 }],
          platforms: { editMode: { state: "waiting" }, playMode: { state: "skipped", detail: "Skipped: EditMode failed" } },
        })}
      />,
    );
    expect(mark(screen.getByTestId("run-all-EditMode"))).toBe("Waiting");
    expect(mark(screen.getByTestId("run-all-PlayMode"))).toBe("Skipped");
    expect(screen.getByTestId("run-all-PlayMode").textContent).toContain("Skipped: EditMode failed");
  });

  it("platformCounts says nothing without a count", () => {
    expect(platformCounts({ state: "running" })).toBeNull();
    expect(platformCounts({ state: "running", passed: 5, failed: 1, skipped: 0 })).toBe("6 done so far");
  });
});

describe("SafetyNet with progress", () => {
  it("restores the progress on mount (leaving and coming back keeps it)", async () => {
    api.runAllProgress.mockResolvedValue(running());
    render(<SafetyNet projectId="p1" />);
    await screen.findByTestId("run-all-progress");
    expect(api.runAllProgress).toHaveBeenCalledWith("p1");
    // a run in progress keeps the button busy (shown when the safety net has a warning)
    cleanup();
    api.testSafetyNet.mockResolvedValue({ mergesSinceFull: 2, lastFullAt: null });
    render(<SafetyNet projectId="p1" />);
    const btn = await screen.findByRole("button", { name: "Running all tests…" });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
  });

  it("follows pushes for its project, and keeps the final list after the run", async () => {
    api.testSafetyNet.mockResolvedValue({ mergesSinceFull: 2, lastFullAt: null });
    let finish!: (v: never) => void;
    api.testRunAllOnDev.mockImplementation(() => new Promise((r) => (finish = r)));
    render(<SafetyNet projectId="p1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Run all tests on dev" }));
    act(() => api.emitRunAllProgress(running({ projectId: "other" })));
    expect(screen.queryByTestId("run-all-progress")).toBeNull();
    act(() => api.emitRunAllProgress(running()));
    expect(within(screen.getByTestId("run-all-progress")).getByTestId("run-all-step-compiling")).toBeTruthy();
    act(() => api.emitRunAllProgress(finished()));
    await act(async () => finish({ ok: false } as never));
    await waitFor(() => expect(screen.getByText(/Some tests failed on dev/)).toBeTruthy());
    expect(screen.getByTestId("run-all-final").textContent).toContain("Failed");
  });
});
