// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, AgentEventMessage } from "@shared/ipc";
import type { IntegrateOutcome } from "@shared/wave";
import { installBridge, project, wave, worker, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";

let api: MockBridge;

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
});
afterEach(() => cleanup());

const card = (slug: string): HTMLElement => screen.getByTestId(`worker-${slug}`);
const workersTab = (): HTMLElement => screen.getByRole("tab", { name: /^Workers/ });

describe("Workers view", () => {
  it("shows an empty state with no workers", async () => {
    render(<Shell initialView="workers" />);
    expect(await screen.findByText(/No workers yet/)).toBeTruthy();
  });

  it("renders cards, applies a live update, then answers a blocked worker", async () => {
    api.workersList.mockResolvedValue([worker({ lastText: "Writing CrabController.cs", costUsd: 0.4231 })]);
    render(<Shell initialView="workers" />);
    await screen.findByTestId("worker-crab-enemy");
    const c = card("crab-enemy");
    expect(within(c).getByText("Working")).toBeTruthy();
    expect(within(c).getByText("Writing CrabController.cs")).toBeTruthy();
    expect(within(c).getByText("$0.42")).toBeTruthy();
    expect(within(c).getByText("task/crab-enemy")).toBeTruthy();
    expect(within(c).getByText("C:\\Users\\dev\\loomwork-worktrees\\tide-pool\\crab-enemy")).toBeTruthy();
    expect(workersTab().querySelector(".badge")).toBeNull();

    // Another project's update is ignored.
    act(() => api.emitWorker(worker({ id: 9, projectId: "other", slug: "elsewhere" })));
    expect(screen.queryByTestId("worker-elsewhere")).toBeNull();

    act(() => api.emitWorker(worker({ state: "blocked", blockedQuestion: "Should the crab pinch the ball?", lastText: "Waiting" })));
    expect(within(card("crab-enemy")).getByText("Needs you")).toBeTruthy();
    expect(within(card("crab-enemy")).getByText("Should the crab pinch the ball?")).toBeTruthy();
    expect(within(workersTab()).getByText("1")).toBeTruthy();

    api.workersAnswer.mockResolvedValue(worker({ state: "running", lastText: "Resuming" }));
    const box = within(card("crab-enemy")).getByLabelText("Your answer");
    const send = within(card("crab-enemy")).getByRole("button", { name: "Send answer" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(box, { target: { value: "Yes, but only once" } });
    await act(async () => fireEvent.click(send));
    expect(api.workersAnswer).toHaveBeenCalledWith(1, "Yes, but only once");
    expect(within(card("crab-enemy")).getByText("Working")).toBeTruthy();
    expect(within(card("crab-enemy")).queryByLabelText("Your answer")).toBeNull();
    expect(workersTab().querySelector(".badge")).toBeNull();
  });

  it("shows an answer error in plain English and keeps the text", async () => {
    api.workersList.mockResolvedValue([worker({ state: "blocked", blockedQuestion: "Q?" })]);
    api.workersAnswer.mockRejectedValue(new Error("Error invoking remote method 'workers:answer': Error: The worker's session ended"));
    render(<Shell initialView="workers" />);
    const box = (await screen.findByLabelText("Your answer")) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "ok" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Send answer" })));
    expect(screen.getByRole("alert").textContent).toBe("The worker's session ended.");
    expect(box.value).toBe("ok");
  });

  it("merges a done worker and shows the review, merge result, conflicts and check", async () => {
    api.workersList.mockResolvedValue([worker({ state: "done", report: "## Summary\nAdded the crab." })]);
    api.commanderIntegrate.mockResolvedValue({
      slug: "crab-enemy",
      review: "Small, focused change. Owns only its folder.",
      merged: true,
      conflicts: [],
      check: { ok: true, headline: "Compile OK", errors: [], tests: { passed: 12, failed: 0, skipped: 1 } },
    });
    render(<Shell initialView="workers" />);
    await screen.findByTestId("worker-crab-enemy");
    const c = card("crab-enemy");
    expect(within(c).getByText("Ready to merge")).toBeTruthy();
    expect(within(c).getByText(/Added the crab\./)).toBeTruthy();
    expect(within(workersTab()).getByText("1")).toBeTruthy();
    await act(async () => fireEvent.click(within(c).getByRole("button", { name: "Merge" })));
    expect(api.commanderIntegrate).toHaveBeenCalledWith(1);
    const result = within(c).getByRole("region", { name: "Merge result for crab-enemy" });
    expect(within(result).getByText("Small, focused change. Owns only its folder.")).toBeTruthy();
    expect(within(result).getByText("Merged into dev")).toBeTruthy();
    expect(within(result).getByText("Compile OK")).toBeTruthy();
    expect(within(result).getByText("Tests: 12 passed, 0 failed, 1 skipped")).toBeTruthy();

    // The merged update arrives; the outcome stays on the card.
    act(() => api.emitWorker(worker({ state: "merged", report: "## Summary\nAdded the crab." })));
    expect(within(card("crab-enemy")).getByText("Merged")).toBeTruthy();
    expect(within(card("crab-enemy")).getByText("Merged into dev")).toBeTruthy();
    expect(workersTab().querySelector(".badge")).toBeNull();
  });

  it("shows conflicts and a failed check", async () => {
    api.workersList.mockResolvedValue([worker({ state: "done" })]);
    api.commanderIntegrate.mockResolvedValue({
      slug: "crab-enemy",
      review: "Touches a shared scene.",
      merged: false,
      conflicts: ["Assets/Scenes/Main.unity"],
      check: { ok: false, headline: "1 compile error", errors: [{ file: "Crab.cs", line: 4, message: "CS0103: x" }] },
    });
    render(<Shell initialView="workers" />);
    const merge = await screen.findByRole("button", { name: "Merge" });
    await act(async () => fireEvent.click(merge));
    const result = screen.getByRole("region", { name: "Merge result for crab-enemy" });
    expect(within(result).getByText("Not merged")).toBeTruthy();
    expect(within(result).getByText("Assets/Scenes/Main.unity")).toBeTruthy();
    expect(within(result).getByText("1 compile error")).toBeTruthy();
    expect(within(result).getByText("Crab.cs:4: CS0103: x")).toBeTruthy();
  });

  it("shows a busy state while the merge is tested", async () => {
    api.workersList.mockResolvedValue([worker({ state: "done" })]);
    let finish!: (o: IntegrateOutcome) => void;
    api.commanderIntegrate.mockReturnValue(new Promise((r) => (finish = r)));
    render(<Shell initialView="workers" />);
    const merge = await screen.findByRole("button", { name: "Merge" });
    await act(async () => fireEvent.click(merge));
    const busy = screen.getByRole("button", { name: "Testing the merge…" }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toMatch(/10 minutes or more/);
    await act(async () => finish({ slug: "crab-enemy", review: "Fine.", merged: true }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows the live stage, its elapsed time and the review's activity", async () => {
    const agentListeners = new Set<(m: AgentEventMessage) => void>();
    api.onAgentEvent.mockImplementation((fn: (m: AgentEventMessage) => void) => {
      agentListeners.add(fn);
      return () => agentListeners.delete(fn);
    });
    const emitAgent = (agentId: string, event: AgentEvent): void => act(() => agentListeners.forEach((fn) => fn({ agentId, event })));
    api.workersList.mockResolvedValue([worker({ state: "done" }), worker({ id: 2, slug: "gull", state: "done" })]);
    let finish!: (o: IntegrateOutcome) => void;
    api.commanderIntegrate.mockReturnValue(new Promise((r) => (finish = r)));
    render(<Shell initialView="workers" />);
    await screen.findByTestId("worker-gull");
    const c = card("crab-enemy");
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      await act(async () => fireEvent.click(within(c).getByRole("button", { name: "Merge" })));
      const stage = (): string => within(c).getByTestId("merge-stage").textContent ?? "";
      expect(stage()).toBe("Starting");

      act(() => api.emitStage({ workerId: 1, stage: "reviewing" }));
      expect(stage()).toBe("Reviewing the changes");
      expect(within(c).getByTestId("merge-activity").textContent).toBe("Waiting for your Claude");
      emitAgent("commander-review-abc", { kind: "init", sessionId: "s", tools: [] });
      emitAgent("commander-review-abc", { kind: "tool_use", id: "t", name: "Read", input: { file_path: "Assets/Crab.cs" } });
      expect(within(c).getByTestId("merge-activity").textContent).toMatch(/Crab\.cs/);

      act(() => vi.advanceTimersByTime(65_000));
      expect(within(c).getByTestId("merge-elapsed").textContent).toBe("1:05");

      // Another worker's stage is ignored; a new stage restarts the stage timer but not the total.
      act(() => api.emitStage({ workerId: 2, stage: "merging" }));
      expect(stage()).toBe("Reviewing the changes");
      act(() => api.emitStage({ workerId: 1, stage: "rerunning", detail: "2 PlayMode tests" }));
      expect(stage()).toBe("Rerunning failed tests (2 PlayMode tests)");
      expect(within(c).queryByTestId("merge-activity")).toBeNull();
      act(() => vi.advanceTimersByTime(3_000));
      expect(within(c).getByTestId("merge-stage-elapsed").textContent).toBe("0:03");
      expect(within(c).getByTestId("merge-elapsed").textContent).toBe("1:08");
      expect(within(card("gull")).queryByRole("status")).toBeNull();

      await act(async () => finish({ slug: "crab-enemy", review: "Fine.", merged: true }));
      expect(within(c).queryByTestId("merge-stage")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("explains a held-back merge, lists failing tests and merges anyway after a confirm", async () => {
    api.workersList.mockResolvedValue([worker({ state: "done" })]);
    api.commanderIntegrate.mockResolvedValueOnce({
      slug: "crab-enemy",
      review: "Looks good.\n\nNot merged: 1 test fails after merging. dev is unchanged.",
      merged: false,
      heldBack: true,
      check: { ok: true, headline: "Compile OK", errors: [] },
      tests: [
        { mode: "edit", summary: { ok: true, headline: "2095 EditMode tests passed", errors: [], tests: { passed: 2095, failed: 0, skipped: 0 } }, flaky: [], failing: [] },
        {
          mode: "play",
          summary: { ok: false, headline: "1 PlayMode test failed", errors: [{ message: "x" }], tests: { passed: 882, failed: 1, skipped: 0 } },
          flaky: [],
          failing: ["Game.Tests.Crab.Pinches"],
        },
      ],
    });
    render(<Shell initialView="workers" />);
    const merge = await screen.findByRole("button", { name: "Merge" });
    await act(async () => fireEvent.click(merge));
    const result = screen.getByRole("region", { name: "Merge result for crab-enemy" });
    expect(within(result).getByText("Held back")).toBeTruthy();
    expect(within(result).getByText("Not merged: 1 test fails after merging. dev is unchanged.")).toBeTruthy();
    expect(within(result).getByText("EditMode 2095 passed")).toBeTruthy();
    expect(within(result).getByText("PlayMode 882 passed, 1 failing")).toBeTruthy();
    expect(within(result).getByText("Game.Tests.Crab.Pinches")).toBeTruthy();

    // Merge anyway asks first; Cancel does nothing.
    fireEvent.click(within(result).getByRole("button", { name: "Merge anyway" }));
    expect(within(result).getByText("1 test fails. Merge into dev anyway?")).toBeTruthy();
    fireEvent.click(within(result).getByRole("button", { name: "Cancel" }));
    expect(api.commanderIntegrate).toHaveBeenCalledTimes(1);

    api.commanderIntegrate.mockResolvedValueOnce({ slug: "crab-enemy", review: "Merged anyway: 1 test fails after merging.", merged: true });
    fireEvent.click(within(result).getByRole("button", { name: "Merge anyway" }));
    await act(async () => fireEvent.click(within(result).getByRole("button", { name: "Yes, merge anyway" })));
    expect(api.commanderIntegrate).toHaveBeenLastCalledWith(1, { force: true });
    const after = screen.getByRole("region", { name: "Merge result for crab-enemy" });
    expect(within(after).getByText("Merged into dev")).toBeTruthy();
    expect(within(after).queryByRole("button", { name: "Merge anyway" })).toBeNull();
  });

  it("disables Merge and Merge anyway on every card while a merge runs, saying why", async () => {
    api.workersList.mockResolvedValue([worker({ state: "done" }), worker({ id: 2, slug: "gull", branch: "task/gull", state: "done" })]);
    api.commanderIntegrate.mockResolvedValueOnce({
      slug: "crab-enemy",
      review: "Not merged: the check fails after merging. dev is unchanged.",
      merged: false,
      heldBack: true,
      check: { ok: false, headline: "1 compile error", errors: [{ message: "CS0103" }] },
    });
    render(<Shell initialView="workers" />);
    await screen.findByTestId("worker-gull");
    await act(async () => fireEvent.click(within(card("crab-enemy")).getByRole("button", { name: "Merge" })));
    expect(within(card("crab-enemy")).getByText("Held back")).toBeTruthy();

    let finish!: (o: IntegrateOutcome) => void;
    // The main process pushes the merge status as it takes the lock (merge-status).
    api.commanderIntegrate.mockImplementationOnce(() => {
      api.emitMergeStatus({ projectId: "p1", status: { running: true, workerId: 2, waveId: 1, label: "gull", startedAt: new Date().toISOString() } });
      return new Promise<IntegrateOutcome>((r) => (finish = r));
    });
    await act(async () => fireEvent.click(within(card("gull")).getByRole("button", { name: "Merge" })));
    const running = /^A merge is already running for this project \(started \d{1,2}:\d\d [AP]M\)\.$/;
    const crabMerge = within(card("crab-enemy")).getByRole("button", { name: "Merge" }) as HTMLButtonElement;
    const anyway = within(card("crab-enemy")).getByRole("button", { name: "Merge anyway" }) as HTMLButtonElement;
    expect(crabMerge.disabled).toBe(true);
    expect(crabMerge.title).toMatch(running);
    expect(anyway.disabled).toBe(true);
    expect(anyway.title).toMatch(running);
    expect((within(card("gull")).getByRole("button", { name: "Testing the merge…" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(anyway);
    expect(api.commanderIntegrate).toHaveBeenCalledTimes(2);

    await act(async () => {
      api.emitMergeStatus({ projectId: "p1", status: { running: false } });
      finish({ slug: "gull", review: "Fine.", merged: true });
    });
    expect((within(card("crab-enemy")).getByRole("button", { name: "Merge" }) as HTMLButtonElement).disabled).toBe(false);
    const again = within(card("crab-enemy")).getByRole("button", { name: "Merge anyway" }) as HTMLButtonElement;
    expect(again.disabled).toBe(false);
    expect(again.title).toBe("");
  });

  it("merge-status: a merge started elsewhere shows Merge underway everywhere, then flips back live", async () => {
    api.workersList.mockResolvedValue([
      worker({ state: "done" }),
      worker({ id: 2, slug: "gull", branch: "task/gull", state: "done" }),
      worker({ id: 3, slug: "heron", branch: "task/heron", state: "done" }),
    ]);
    // Already running when the window opened (another view, or before a reload).
    api.mergeStatus.mockResolvedValue({ running: true, workerId: 2, waveId: 1, label: "gull", startedAt: new Date().toISOString() });
    render(<Shell initialView="workers" />);
    await screen.findByTestId("worker-gull");
    const running = /^A merge is already running for this project \(started \d{1,2}:\d\d [AP]M\)\.$/;
    await waitFor(() => expect(within(card("crab-enemy")).getByText("Merge underway")).toBeTruthy());
    expect(within(card("heron")).getByText("Merge underway")).toBeTruthy();
    expect(screen.getByText("Merge underway · 2 waiting")).toBeTruthy();
    expect(screen.getByText("Waiting to merge")).toBeTruthy();
    expect(screen.queryByText("Ready to merge")).toBeNull();
    for (const slug of ["crab-enemy", "heron", "gull"]) {
      const b = within(card(slug)).getByRole("button", { name: "Merge" }) as HTMLButtonElement;
      expect(b.disabled).toBe(true);
      expect(b.title).toMatch(running);
    }
    // The worker being merged shows its own progress, not "Merge underway".
    expect(within(card("gull")).queryByText("Merge underway")).toBeNull();
    expect(within(card("gull")).getByText("Merging")).toBeTruthy();
    expect(within(card("gull")).getByTestId("merge-stage").textContent).toBe("Starting");
    act(() => api.emitStage({ workerId: 2, stage: "merging" }));
    expect(within(card("gull")).getByTestId("merge-stage").textContent).toBe("Merging into dev");

    // The push says it ended: back to "Ready to merge", no reload.
    act(() => {
      api.emitMergeStatus({ projectId: "p1", status: { running: false } });
      api.emitWorker(worker({ id: 2, slug: "gull", branch: "task/gull", state: "merged" }));
    });
    expect(within(card("crab-enemy")).getByText("Ready to merge")).toBeTruthy();
    expect(within(card("heron")).getByText("Ready to merge")).toBeTruthy();
    expect(screen.getByText("2 ready to merge")).toBeTruthy();
    expect(screen.queryByText(/Merge underway/)).toBeNull();
    const b = within(card("crab-enemy")).getByRole("button", { name: "Merge" }) as HTMLButtonElement;
    expect(b.disabled).toBe(false);
    expect(b.title).toBe("");
    expect(api.workersList).toHaveBeenCalledTimes(1);
  });

  it("shows flaky tests on a merged result, collapsing long lists", async () => {
    const many = Array.from({ length: 8 }, (_, i) => `Game.Tests.Score.Case${i}`);
    api.workersList.mockResolvedValue([worker({ state: "done" })]);
    api.commanderIntegrate.mockResolvedValue({
      slug: "crab-enemy",
      review: "Fine.\n\nFlaky (failed, then passed on a rerun): ...",
      merged: true,
      tests: [
        { mode: "edit", summary: { ok: false, headline: "8 EditMode tests failed", errors: [], tests: { passed: 100, failed: 8, skipped: 0 } }, flaky: many, failing: [] },
        { mode: "play", summary: { ok: false, headline: "1 PlayMode test failed", errors: [], tests: { passed: 883, failed: 1, skipped: 0 } }, flaky: ["Game.Tests.Gull.Flies"], failing: [] },
      ],
    });
    render(<Shell initialView="workers" />);
    const merge = await screen.findByRole("button", { name: "Merge" });
    await act(async () => fireEvent.click(merge));
    const result = screen.getByRole("region", { name: "Merge result for crab-enemy" });
    expect(within(result).getByText("Merged into dev")).toBeTruthy();
    expect(within(result).getByText("PlayMode 883 passed, 1 flaky")).toBeTruthy();
    expect(within(result).getByText("EditMode 100 passed, 8 flaky")).toBeTruthy();
    const list = within(result).getByText("Flaky (failed, then passed on a rerun) (9)").closest("details")!;
    expect(list.open).toBe(false);
    expect(within(list).getByText("Game.Tests.Gull.Flies")).toBeTruthy();
    expect(within(result).queryByText(/^Failing/)).toBeNull();
    expect(within(result).queryByRole("button", { name: "Merge anyway" })).toBeNull();
  });

  it("explains a failed merge call", async () => {
    api.workersList.mockResolvedValue([worker({ state: "done" })]);
    api.commanderIntegrate.mockRejectedValue(new Error("No handler registered for 'commander:integrate'"));
    render(<Shell initialView="workers" />);
    const merge = await screen.findByRole("button", { name: "Merge" });
    await act(async () => fireEvent.click(merge));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/isn't available in this build yet/));
  });
});

describe("History view", () => {
  it("shows shipped waves newest first with date, commit and tasks", async () => {
    api.wavesList.mockResolvedValue([
      wave({ n: 1, status: "shipped", shippedAt: "2026-11-12T10:00:00.000Z", commit: "4c19e02abc", designText: "Crabs\nmore" }),
      wave({ n: 2, status: "shipped", shippedAt: "2026-11-18T10:00:00.000Z", commit: "8655518def", designText: "Gulls" }),
      wave({ n: 3, status: "draft", designText: "Draft" }),
    ]);
    api.workersList.mockResolvedValue([worker({ state: "merged", waveN: 1 })]);
    render(<Shell initialView="history" />);
    const w1 = await screen.findByTestId("history-wave-1");
    const items = screen.getAllByTestId(/^history-wave-/).map((e) => e.dataset["testid"]);
    expect(items).toEqual(["history-wave-2", "history-wave-1"]);
    expect(within(w1).getByText("Nov 12, 2026")).toBeTruthy();
    expect(within(w1).getByText("4c19e02")).toBeTruthy();
    expect(within(w1).getByText("Crabs")).toBeTruthy();
    await waitFor(() => expect(within(w1).getByText("crab-enemy")).toBeTruthy());
    expect(within(w1).getByText("Minor · Merged")).toBeTruthy();
    expect(screen.queryByText("Draft")).toBeNull();
  });

  it("has an empty state", async () => {
    render(<Shell initialView="history" />);
    expect(await screen.findByText(/Nothing shipped yet/)).toBeTruthy();
  });
});

describe("worker-lifecycle", () => {
  it("throws away a finished worker after asking, via workersDiscard, and hides it", async () => {
    api.workersList.mockResolvedValue([worker({ state: "done", report: "## Summary\nAdded the crab." }), worker({ id: 2, slug: "seagull", state: "running" })]);
    api.workersDiscard.mockResolvedValue(worker({ state: "discarded" }));
    render(<Shell initialView="workers" />);
    await screen.findByTestId("worker-crab-enemy");
    expect(within(card("seagull")).queryByRole("button", { name: "Throw away" })).toBeNull();
    fireEvent.click(within(card("crab-enemy")).getByRole("button", { name: "Throw away" }));
    expect(api.workersDiscard).not.toHaveBeenCalled();
    expect(within(card("crab-enemy")).getByText(/Throw crab-enemy away\?/)).toBeTruthy();
    await act(async () => fireEvent.click(within(card("crab-enemy")).getByRole("button", { name: "Throw it away" })));
    expect(api.workersDiscard).toHaveBeenCalledWith(1);
    expect(screen.queryByTestId("worker-crab-enemy")).toBeNull();
  });

  it("offers it for failed and blocked workers too, not merged ones, and shows a refusal", async () => {
    api.workersList.mockResolvedValue([
      worker({ id: 1, slug: "broken", state: "failed" }),
      worker({ id: 2, slug: "asking", state: "blocked", blockedQuestion: "Q?" }),
      worker({ id: 3, slug: "shipped", state: "merged" }),
    ]);
    api.workersDiscard.mockRejectedValue(new Error("Error invoking remote method 'workers:discard': Error: broken is being merged right now."));
    render(<Shell initialView="workers" />);
    await screen.findByTestId("worker-broken");
    expect(within(card("asking")).getByRole("button", { name: "Throw away" })).toBeTruthy();
    expect(within(card("shipped")).queryByRole("button", { name: "Throw away" })).toBeNull();
    fireEvent.click(within(card("broken")).getByRole("button", { name: "Throw away" }));
    await act(async () => fireEvent.click(within(card("broken")).getByRole("button", { name: "Throw it away" })));
    expect(within(card("broken")).getByRole("alert").textContent).toBe("broken is being merged right now.");
  });

  it("names the merging worker after a reload, and won't throw it away mid-merge", async () => {
    api.workersList.mockResolvedValue([worker({ id: 4, slug: "frog-boss", state: "done" }), worker({ id: 5, slug: "seagull", state: "done" })]);
    // Simulated reload: a fresh mount where only main knows a merge is running (started in another view).
    api.mergeStatus.mockResolvedValue({ running: true, workerId: 4, waveId: 1, label: "frog-boss", startedAt: new Date().toISOString() });
    render(<Shell initialView="workers" />);
    await screen.findByTestId("worker-frog-boss");
    await waitFor(() => expect(screen.getByTestId("merging-now").textContent).toMatch(/^Merging frog-boss into dev \(started \d{1,2}:\d\d [AP]M\)\. Other merges wait for it\.$/));
    const own = within(card("frog-boss")).getByRole("button", { name: "Throw away" }) as HTMLButtonElement;
    expect(own.disabled).toBe(true);
    expect((within(card("seagull")).getByRole("button", { name: "Throw away" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("falls back to the worker's slug when the merge status has no label", async () => {
    api.workersList.mockResolvedValue([worker({ id: 4, slug: "frog-boss", state: "done" })]);
    api.mergeStatus.mockResolvedValue({ running: true, workerId: 4 });
    render(<Shell initialView="workers" />);
    await waitFor(() => expect(screen.getByTestId("merging-now").textContent).toBe("Merging frog-boss into dev. Other merges wait for it."));
  });
});
