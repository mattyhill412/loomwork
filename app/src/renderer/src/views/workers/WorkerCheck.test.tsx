// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorkerCheckResult } from "@shared/wave6";
import { installBridge, project, worker, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";

let api: MockBridge;

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
});
afterEach(() => cleanup());

const result = (over: Partial<WorkerCheckResult> = {}): WorkerCheckResult => ({
  workerId: 1,
  slug: "crab-enemy",
  checkedAt: new Date().toISOString(),
  verdict: "working",
  headline: "Your worker is busy",
  details: ["Last thing it did: Edit Assets/Crab.cs"],
  lastActivityAt: new Date(Date.now() - 3 * 60_000).toISOString(),
  processes: [],
  actions: [{ label: "Open its log", action: "open-log" }],
  ...over,
});

const STUCK = result({
  verdict: "stalled",
  headline: "The merge is stuck: Unity finished but didn't close.",
  details: ["Tests: all 41 passed."],
  processes: [
    {
      name: "Unity.exe",
      pid: 37356,
      startedAt: null,
      role: "Unity PlayMode tests in the merge copy",
      problem: "Unity said it was quitting 24 min ago but hasn't exited",
    },
  ],
  actions: [
    { label: "Stop stuck process", action: "stop-stuck-process", pid: 37356 },
    { label: "Open its log", action: "open-log" },
  ],
});

async function openCard(w = worker()): Promise<HTMLElement> {
  api.workersList.mockResolvedValue([w]);
  render(<Shell initialView="workers" />);
  return screen.findByTestId(`worker-${w.slug}`);
}

const clickCheck = async (c: HTMLElement, name: RegExp = /^Check on worker$/): Promise<void> => {
  await act(async () => fireEvent.click(within(c).getByRole("button", { name })));
};

describe("Check on worker", () => {
  it("checks, shows the panel, and re-checking replaces it", async () => {
    const c = await openCard();
    api.workersCheck.mockResolvedValueOnce(result());
    await clickCheck(c);
    expect(api.workersCheck).toHaveBeenCalledWith(1);
    const panel = within(c).getByRole("region", { name: "Worker check" });
    expect(within(panel).getByText("Your worker is busy")).toBeTruthy();
    expect(within(panel).getByText("Last thing it did: Edit Assets/Crab.cs")).toBeTruthy();
    expect(within(panel).getByText(/Last activity 3 min ago\. Checked just now\./)).toBeTruthy();
    expect(within(panel).getByText("Working").className).toContain("ok");

    await act(async () => fireEvent.click(within(panel).getByRole("button", { name: "Open its log" })));
    expect(api.workersCheckOpen).toHaveBeenCalledWith(1, "log");

    api.workersCheck.mockResolvedValueOnce(result({ verdict: "merging", headline: "Running PlayMode tests in the merge copy", details: [] }));
    await clickCheck(c, /^Check again$/);
    expect(within(c).getAllByRole("region", { name: "Worker check" })).toHaveLength(1);
    expect(within(c).queryByText("Your worker is busy")).toBeNull();
    expect(within(c).getByText("Merging").className).toContain("info");
  });

  it.each([
    ["waiting-for-you", "Waiting for you", "warn"],
    ["stalled", "Stuck", "bad"],
    ["merging", "Merging", "info"],
    ["working", "Working", "ok"],
    ["done", "Done", "ok"],
    ["stopped", "Stopped", "idle"],
    ["unknown", "Not sure", "idle"],
  ] as const)("shows the %s verdict chip", async (verdict, text, tone) => {
    const c = await openCard();
    api.workersCheck.mockResolvedValueOnce(result({ verdict, headline: `Headline ${verdict}`, actions: [] }));
    await clickCheck(c);
    const panel = within(c).getByRole("region", { name: "Worker check" });
    expect(panel.className).toContain(verdict);
    expect(within(panel).getByText(`Headline ${verdict}`)).toBeTruthy();
    expect(within(panel).getByText(text).className).toContain(tone);
  });

  it("asks before stopping a stuck process, then stops it and checks again", async () => {
    const c = await openCard(worker({ state: "done", report: "# Report" }));
    api.workersCheck.mockResolvedValueOnce(STUCK);
    await clickCheck(c);
    expect(within(c).getByText("Unity said it was quitting 24 min ago but hasn't exited")).toBeTruthy();
    expect(within(c).getByText("Unity PlayMode tests in the merge copy")).toBeTruthy();

    // Cancel first: nothing is stopped.
    fireEvent.click(within(c).getByRole("button", { name: "Stop stuck process" }));
    const confirm = within(c).getByRole("group", { name: "Stop stuck process" });
    expect(
      within(confirm).getByText(
        "Stop Unity (pid 37356)? It finished its work but didn't close. The merge will continue or report a result.",
      ),
    ).toBeTruthy();
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(api.workersStopStuck).not.toHaveBeenCalled();

    fireEvent.click(within(c).getByRole("button", { name: "Stop stuck process" }));
    api.workersStopStuck.mockResolvedValueOnce(undefined);
    api.workersCheck.mockResolvedValueOnce(result({ verdict: "done", headline: "Your worker finished and is ready to merge", actions: [] }));
    await act(async () => fireEvent.click(within(c).getByRole("button", { name: "Stop it" })));
    expect(api.workersStopStuck).toHaveBeenCalledWith(1, 37356);
    expect(api.workersCheck).toHaveBeenCalledTimes(2);
    expect(within(c).getByText("Stopped Unity (pid 37356).")).toBeTruthy();
    expect(within(c).getByText("Your worker finished and is ready to merge")).toBeTruthy();
  });

  it("shows a refusal in plain English", async () => {
    const c = await openCard(worker({ state: "done" }));
    api.workersCheck.mockResolvedValueOnce(STUCK);
    await clickCheck(c);
    fireEvent.click(within(c).getByRole("button", { name: "Stop stuck process" }));
    api.workersStopStuck.mockRejectedValueOnce(
      new Error("Error invoking remote method 'workers:stopStuck': WorkerCheckRefusedError: Process 37356 doesn't look stuck any more, so it was left alone. Check again."),
    );
    await act(async () => fireEvent.click(within(c).getByRole("button", { name: "Stop it" })));
    expect(within(c).getByRole("alert").textContent).toBe("Process 37356 doesn't look stuck any more, so it was left alone. Check again.");
  });

  it("answer-question focuses the answer box; retry-merge starts the merge", async () => {
    const c = await openCard(worker({ state: "blocked", blockedQuestion: "Which claw?" }));
    api.workersCheck.mockResolvedValueOnce(
      result({ verdict: "waiting-for-you", headline: "Your worker has a question", actions: [{ label: "Answer it", action: "answer-question" }] }),
    );
    await clickCheck(c);
    fireEvent.click(within(c).getByRole("button", { name: "Answer it" }));
    expect(document.activeElement).toBe(within(c).getByLabelText("Your answer"));
    cleanup();

    const d = await openCard(worker({ state: "done" }));
    api.workersCheck.mockResolvedValueOnce(result({ verdict: "done", headline: "Finished", actions: [{ label: "Retry the merge", action: "retry-merge" }] }));
    api.commanderIntegrate.mockReturnValue(new Promise(() => {}));
    await clickCheck(d);
    await act(async () => fireEvent.click(within(d).getByRole("button", { name: "Retry the merge" })));
    expect(api.commanderIntegrate).toHaveBeenCalledWith(1);
  });

  it("explains when the check itself fails", async () => {
    const c = await openCard();
    api.workersCheck.mockRejectedValueOnce(new Error("Worker 1 not found."));
    await clickCheck(c);
    expect(within(c).getByRole("alert").textContent).toBe("Couldn't check on the worker. Worker 1 not found.");
  });
});
