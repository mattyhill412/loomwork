// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, AgentEventMessage } from "@shared/ipc";
import type { WaveSummary } from "@shared/wave";
import type { PlanningRun } from "@shared/wave8";
import { installBridge, plan, project, wave, worker, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { flowState, FLOW_STEPS, START_HINT } from "./flow";
import { resetReviewedPlans } from "./index";
import { resumeState } from "./planProgress";

let api: MockBridge;
let emit: (agentId: string, event: AgentEvent) => void;

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
  api.wavesList.mockResolvedValue([wave({ designText: "Add a crab" })]);
  const listeners = new Set<(m: AgentEventMessage) => void>();
  api.onAgentEvent.mockImplementation((fn: (m: AgentEventMessage) => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  });
  emit = (agentId, event) => act(() => listeners.forEach((fn) => fn({ agentId, event })));
  resetReviewedPlans();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

type Plan = ReturnType<typeof plan>;
const PLAN = "commander-plan-abc";
const read = (file_path: string): AgentEvent => ({ kind: "tool_use", id: "t", name: "Read", input: { file_path } });
const primary = (): HTMLButtonElement => screen.getByTestId("flow-primary") as HTMLButtonElement;
const currentStep = (): string | null => screen.getByTestId("flow-steps").querySelector('[aria-current="step"]')?.textContent?.replace(/^\d/, "") ?? null;
const waveChip = (n = 1): string =>
  within(screen.getByRole("complementary", { name: "Waves" })).getByRole("button", { name: new RegExp(`Wave ${n}`) }).querySelector(".chip")!.textContent ?? "";

/** What main remembers: the stored plan and the wave's status, as wavesList / designPlanGet report them. */
function mainHasPlan(p: Plan, status: WaveSummary["status"] = "planned"): void {
  api.wavesList.mockResolvedValue([wave({ designText: "Add a crab", status })]);
  api.designPlanGet.mockResolvedValue({ plan: p, launched: [] });
}

async function mount(): Promise<() => void> {
  const r = render(<Shell />);
  await screen.findByRole("heading", { name: "Wave 1" });
  await act(async () => {});
  return r.unmount;
}

describe("flowState", () => {
  it("gives each wave state its step and next action", () => {
    const o = { planning: false, hasPlan: false, reviewed: false };
    expect(flowState("draft", o)).toEqual({ step: 0, action: "plan" });
    expect(flowState("draft", { ...o, planning: true })).toEqual({ step: 1, action: "planning" });
    expect(flowState("planned", { ...o, hasPlan: true })).toEqual({ step: 2, action: "review" });
    expect(flowState("planned", { ...o, hasPlan: true, reviewed: true })).toEqual({ step: 3, action: "start" });
    expect(flowState("running", o)).toEqual({ step: 4, action: "workers" });
    expect(flowState("merging", o)).toEqual({ step: 5, action: "workers" });
    expect(flowState("shipped", o)).toEqual({ step: FLOW_STEPS.length, action: null });
    expect(flowState("abandoned", o)).toEqual({ step: null, action: null });
  });

  it("rebuilds progress from the events main kept", () => {
    const run: PlanningRun = { projectId: "p1", waveN: 1, startedAt: new Date(1_000).toISOString(), agentId: PLAN, events: [{ kind: "init", sessionId: "s", tools: [] }, read("A.cs"), read("B.cs")] };
    const s = resumeState(run, 61_000);
    expect(s.log.map((a) => a.text)).toEqual(["Reading A.cs", "Reading B.cs"]);
    expect(s.startedAt).toBe(1_000);
    expect(s.endedAt).toBeNull();
    expect(resumeState({ ...run, agentId: null, events: [] }, 5).armed).toBe(true);
  });
});

describe("Design view: from doc to running wave", () => {
  it.each<[WaveSummary["status"], string | null, string | null]>([
    ["draft", "Write the wave", "Plan wave 1"],
    ["planned", "Review the plan", "Review plan"],
    ["running", "Workers running", "Watch workers"],
    ["merging", "Merged", "Watch workers"],
    ["shipped", null, null],
  ])("a %s wave is on step %s with %s as the main button", async (status, step, button) => {
    mainHasPlan(plan(), status);
    await mount();
    if (status === "planned") await waitFor(() => expect(primary().textContent).toBe("Review plan"));
    expect(currentStep()).toBe(step);
    if (button) expect(primary().textContent).toBe(button);
    else expect(screen.queryByTestId("flow-primary")).toBeNull();
    if (status === "shipped") expect(screen.getByTestId("flow-steps").querySelectorAll("li.done")).toHaveLength(FLOW_STEPS.length);
  });

  it("a planning wave shows step 2 and a disabled Planning button", async () => {
    api.commanderPlan.mockImplementation(() => new Promise(() => {}));
    await mount();
    await act(async () => fireEvent.click(primary()));
    expect(currentStep()).toBe("Plan it");
    expect(primary().textContent).toBe("Planning");
    expect(primary().disabled).toBe(true);
    expect(waveChip()).toBe("Planning");
  });

  it("keeps the plan after leaving and coming back, and offers Start wave", async () => {
    const p = plan();
    api.commanderPlan.mockImplementation(async () => {
      mainHasPlan(p);
      return p;
    });
    const unmount = await mount();
    await act(async () => fireEvent.click(primary()));
    expect(screen.getByRole("dialog")).toBeTruthy();
    // Closing the modal doesn't lose the plan.
    fireEvent.click(screen.getByRole("button", { name: "Back to notes" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(primary().textContent).toBe("Start wave");
    expect(screen.getByTestId("start-hint").textContent).toBe(START_HINT);

    unmount();
    await mount();
    await waitFor(() => expect(primary().textContent).toBe("Start wave"));
    expect(api.designPlanGet).toHaveBeenCalledWith("p1", 1);
    expect(currentStep()).toBe("Start the wave");
    expect(waveChip()).toBe("Plan ready");
    expect(screen.getByRole("heading", { name: "Wave 1 is planned" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Review plan" }));
    expect(within(screen.getByRole("dialog")).getByTestId("plan-task-crab-enemy")).toBeTruthy();
  });

  it("shows live progress again after coming back mid-planning, then finishes into the plan", async () => {
    let resolve: (p: Plan) => void = () => {};
    const run: PlanningRun = {
      projectId: "p1",
      waveN: 1,
      startedAt: new Date(Date.now() - 65_000).toISOString(),
      agentId: PLAN,
      events: [{ kind: "init", sessionId: "s", tools: [] }, read("C:\\game\\SeedCatalog.cs")],
    };
    api.designPlanning.mockResolvedValue([run]);
    api.designPlanWait.mockImplementation(() => new Promise<Plan>((r) => (resolve = r)));
    await mount();

    expect(screen.getByRole("heading", { name: "Planning wave 1" })).toBeTruthy();
    expect(screen.getByTestId("plan-activity").textContent).toBe("Reading SeedCatalog.cs");
    expect(screen.getByTestId("plan-elapsed").textContent).toMatch(/^1:0\d$/);
    expect(api.designPlanWait).toHaveBeenCalledWith("p1", 1);
    expect(primary().textContent).toBe("Planning");
    emit(PLAN, read("Crab.cs"));
    expect(screen.getByTestId("plan-activity").textContent).toBe("Reading Crab.cs");

    await act(async () => resolve(plan()));
    expect(screen.queryByRole("heading", { name: "Planning wave 1" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Wave 1 is planned" })).toBeTruthy();
    expect(waveChip()).toBe("Plan ready");
    expect(primary().textContent).toBe("Review plan");

    // The commander's questions are still answerable, and the answer is saved with the plan.
    await act(async () => fireEvent.click(primary()));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "No" }));
    expect(api.designPlanSave).toHaveBeenCalledTimes(1);
    expect(api.designPlanSave.mock.calls[0]![0].questions[0]!.pick).toBe("No");
  });

  it("shows a planning failure that happened while away", async () => {
    api.designPlanning.mockResolvedValue([{ projectId: "p1", waveN: 1, startedAt: new Date().toISOString(), agentId: null, events: [] }]);
    api.designPlanWait.mockRejectedValue(new Error("Error invoking remote method 'design:planWait': Error: The commander gave up"));
    await mount();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("The commander gave up."));
    expect(primary().textContent).toBe("Plan wave 1");
  });

  it("loads a stored plan after a restart and starts the wave with it", async () => {
    const stored = plan();
    mainHasPlan(stored);
    api.commanderLaunch.mockResolvedValue([worker({ state: "queued" })]);
    await mount();
    await waitFor(() => expect(primary().textContent).toBe("Review plan"));
    expect(waveChip()).toBe("Plan ready");
    await act(async () => fireEvent.click(primary()));
    fireEvent.click(screen.getByRole("button", { name: "Back to notes" }));
    expect(primary().textContent).toBe("Start wave");
    await act(async () => fireEvent.click(primary()));
    expect(api.commanderLaunch).toHaveBeenCalledTimes(1);
    const sent = api.commanderLaunch.mock.calls[0]![0];
    expect(sent.tasks).toEqual(stored.tasks);
    expect(sent.questions[0]!.pick).toBe("Yes"); // unanswered → the recommended option
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Workers");
  });

  it("a running wave links to Workers", async () => {
    mainHasPlan(plan(), "running");
    await mount();
    expect(screen.getByRole("heading", { name: "Wave 1 is running" })).toBeTruthy();
    fireEvent.click(primary());
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Workers");
  });
});
