// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installBridge, plan, project, wave, worker, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { resetReviewedPlans, SAVE_DELAY_MS } from "./index";
import { withDefaultPicks } from "./PlanModal";

let api: MockBridge;

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
  resetReviewedPlans();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

const editor = (n = 1): Promise<HTMLElement> => screen.findByRole("textbox", { name: `Design doc for wave ${n}` });
const saveState = (): string => screen.getByTestId("save-state").textContent ?? "";

describe("Design doc view", () => {
  it("lists waves, opens the newest unshipped one and shows shipped ones read-only", async () => {
    api.wavesList.mockResolvedValue([
      wave({ n: 1, status: "shipped", designText: "Crabs" }),
      wave({ n: 2, status: "draft", designText: "Seagulls" }),
    ]);
    render(<Shell />);
    expect(((await editor(2)) as HTMLTextAreaElement).value).toBe("Seagulls");
    const list = screen.getByRole("complementary", { name: "Waves" });
    expect(within(list).getByText("Shipped")).toBeTruthy();
    fireEvent.click(within(list).getByRole("button", { name: /Wave 1/ }));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByLabelText("Design doc for wave 1").textContent).toBe("Crabs");
    expect(screen.queryByRole("button", { name: /^Plan wave/ })).toBeNull();
  });

  it("merge-status: a wave reads Merging while its merge runs anywhere, and reloads its status when it ends", async () => {
    api.wavesList.mockResolvedValue([wave({ n: 1, status: "running", designText: "Crabs" })]);
    render(<Shell />);
    await screen.findByLabelText("Design doc for wave 1");
    const list = screen.getByRole("complementary", { name: "Waves" });
    expect(within(list).getByText("Running")).toBeTruthy();

    act(() => api.emitMergeStatus({ projectId: "p1", status: { running: true, workerId: 3, waveId: 1, startedAt: new Date().toISOString() } }));
    await waitFor(() => expect(within(list).getByText("Merging")).toBeTruthy());

    api.wavesList.mockResolvedValue([wave({ n: 1, status: "shipped", designText: "Crabs" })]);
    act(() => api.emitMergeStatus({ projectId: "p1", status: { running: false } }));
    await waitFor(() => expect(within(list).getByText("Shipped")).toBeTruthy());
    expect(screen.getByLabelText("Design doc for wave 1").textContent).toBe("Crabs");
  });

  it("worker-lifecycle: names the merging worker after a reload, from the merge status alone", async () => {
    api.wavesList.mockResolvedValue([wave({ n: 1, status: "running", designText: "Crabs" })]);
    // A fresh mount (as after a reload): the merge started elsewhere and only main knows about it.
    api.mergeStatus.mockResolvedValue({ running: true, workerId: 3, waveId: 1, label: "crab-enemy", startedAt: new Date().toISOString() });
    render(<Shell />);
    expect((await screen.findByTestId("design-merging")).textContent).toBe("Merging crab-enemy into dev now.");
  });

  it("brings the open wave into view in the list, and survives leaving the view (scrollIntoView returns a promise)", async () => {
    const scroll = vi.fn(async () => {});
    HTMLElement.prototype.scrollIntoView = scroll as unknown as typeof HTMLElement.prototype.scrollIntoView;
    try {
      api.wavesList.mockResolvedValue([wave({ n: 1, status: "shipped" }), wave({ n: 2, designText: "Crabs" })]);
      render(<Shell />);
      await screen.findByLabelText("Design doc for wave 2");
      await waitFor(() => expect((scroll.mock.contexts.at(-1) as HTMLElement).textContent).toContain("Wave 2"));
      fireEvent.click(screen.getByRole("tab", { name: /^Workers/ }));
      expect(screen.getByRole("heading", { level: 2, name: "Workers" })).toBeTruthy();
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    }
  });

  it("autosaves the doc after typing pauses (debounced) and shows the saved state", async () => {
    render(<Shell />);
    const box = await editor();
    vi.useFakeTimers();
    fireEvent.change(box, { target: { value: "A" } });
    fireEvent.change(box, { target: { value: "A crab enemy" } });
    expect(saveState()).toBe("Unsaved changes");
    await act(async () => {
      vi.advanceTimersByTime(SAVE_DELAY_MS - 100);
    });
    expect(api.wavesSaveDoc).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(api.wavesSaveDoc).toHaveBeenCalledTimes(1);
    expect(api.wavesSaveDoc).toHaveBeenCalledWith("p1", 1, "A crab enemy");
    await act(async () => {
      await Promise.resolve();
    });
    expect(saveState()).toBe("Saved");
  });

  it("shows a plain-English error when saving fails", async () => {
    api.wavesSaveDoc.mockRejectedValue(new Error("Error invoking remote method 'waves:saveDoc': Error: disk full"));
    render(<Shell />);
    const box = await editor();
    fireEvent.change(box, { target: { value: "x" } });
    fireEvent.blur(box);
    await waitFor(() => expect(saveState()).toBe("Couldn't save. disk full."));
  });

  it("shows a wave's note, e.g. that Greenlight closed during its merge", async () => {
    const note = "Greenlight closed while a merge was running, so it didn't finish. Press Merge to try again.";
    api.wavesList.mockResolvedValue([wave({ n: 1, status: "running", designText: "Crabs", note })]);
    render(<Shell />);
    await screen.findByRole("heading", { name: "Wave 1" });
    expect(screen.getByTestId("wave-note").textContent).toBe(note);
  });

  it("new wave adds the next number", async () => {
    api.wavesList.mockResolvedValue([wave({ n: 1, status: "shipped", designText: "Crabs" })]);
    render(<Shell />);
    await screen.findByRole("heading", { name: "Wave 1" });
    fireEvent.click(screen.getByRole("button", { name: "+ New wave" }));
    expect(((await editor(2)) as HTMLTextAreaElement).value).toBe("");
  });

  it("plan → modal → answer → launch, then switches to Workers", async () => {
    let resolvePlan: (p: ReturnType<typeof plan>) => void = () => {};
    api.commanderPlan.mockImplementation(() => new Promise((r) => (resolvePlan = r)));
    api.commanderLaunch.mockResolvedValue([worker({ state: "queued" }), worker({ id: 2, slug: "crab-sfx", state: "queued" })]);
    render(<Shell />);
    const box = await editor();
    fireEvent.change(box, { target: { value: "Add a crab" } });
    const planBtn = screen.getByRole("button", { name: "Plan wave 1" });
    planBtn.focus();
    await act(async () => fireEvent.click(planBtn));

    // Saved before planning, and a progress state while the commander runs.
    expect(api.wavesSaveDoc).toHaveBeenCalledWith("p1", 1, "Add a crab");
    expect(api.commanderPlan).toHaveBeenCalledWith("p1", 1);
    expect(screen.getByRole("heading", { name: "Planning wave 1" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Planning" }) as HTMLButtonElement).disabled).toBe(true);

    await act(async () => resolvePlan(plan()));
    const dialog = screen.getByRole("dialog", { name: "2 tasks, 1 starts now" });
    const crab = within(dialog).getByTestId("plan-task-crab-enemy");
    expect(within(crab).getByText("Starts now")).toBeTruthy();
    expect(within(crab).getByText("Needs editor steps")).toBeTruthy();
    expect(within(crab).getByText("Minor")).toBeTruthy();
    expect(within(crab).getByText("Assets/Enemies/Crab/**")).toBeTruthy();
    expect(within(crab).getByText("uses EnemyBase")).toBeTruthy();
    expect(within(dialog).getByTestId("plan-task-crab-sfx").textContent).toContain("After crab-enemy");
    expect(within(dialog).getByText("No two tasks edit the same scene or prefab.")).toBeTruthy();
    expect(within(dialog).getByText("v0.3.0")).toBeTruthy();
    const yes = within(dialog).getByRole("button", { name: /^Yes\s*\(Recommended\)$/ });
    const no = within(dialog).getByRole("button", { name: "No" });
    expect(yes.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(no);
    expect(no.getAttribute("aria-pressed")).toBe("true");

    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Start wave" })));
    const sent = api.commanderLaunch.mock.calls[0]![0];
    expect(sent.questions[0]!.pick).toBe("No");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Workers");
    expect(screen.getByTestId("worker-crab-sfx")).toBeTruthy();
  });

  it("shows launch errors in plain English inside the modal", async () => {
    api.wavesList.mockResolvedValue([wave({ designText: "Crabs" })]);
    api.commanderLaunch.mockRejectedValue(new Error("Error invoking remote method 'commander:launch': Error: The worktree folder is not writable"));
    render(<Shell />);
    await editor();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Plan wave 1" })));
    await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Start wave" })));
    expect(within(screen.getByRole("dialog")).getByRole("alert").textContent).toBe("The worktree folder is not writable.");
  });

  it("explains plan failures and refuses to plan an empty doc", async () => {
    api.commanderPlan.mockRejectedValue(new Error("Error invoking remote method 'commander:plan': Error: Claude Code is signed out"));
    render(<Shell />);
    const box = await editor();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Plan wave 1" })));
    expect(screen.getByRole("alert").textContent).toBe("Write at least one idea first.");
    expect(api.commanderPlan).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: "x" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Plan wave 1" })));
    expect(screen.getByRole("alert").textContent).toBe("Claude Code is signed out.");
  });

  it("modal: Escape closes it and focus returns to the trigger; Tab stays inside", async () => {
    api.wavesList.mockResolvedValue([wave({ designText: "Crabs" })]);
    render(<Shell />);
    await editor();
    const trigger = screen.getByRole("button", { name: "Plan wave 1" });
    trigger.focus();
    await act(async () => fireEvent.click(trigger));
    const dialog = screen.getByRole("dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);

    const buttons = within(dialog).getAllByRole("button");
    buttons[buttons.length - 1]!.focus();
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(buttons[buttons.length - 1]);

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    // Focus goes back to the main button, which now offers the next step.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("flow-primary")));
    expect(screen.getByTestId("flow-primary").textContent).toBe("Start wave");

    // It can be reopened from the commander panel.
    fireEvent.click(screen.getByRole("button", { name: "Review the plan" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to notes" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("withDefaultPicks fills unanswered questions with the recommended option", () => {
    const p = plan({
      questions: [
        { id: 1, text: "a", options: [{ label: "x" }, { label: "y", recommended: true }], pick: null },
        { id: 2, text: "b", options: [{ label: "x" }], pick: null },
        { id: 3, text: "c", options: [{ label: "x", recommended: true }], pick: "own words" },
      ],
    });
    expect(withDefaultPicks(p).questions.map((q) => q.pick)).toEqual(["y", "x", "own words"]);
  });
});
