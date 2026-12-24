// @vitest-environment jsdom
// planning-restart: the Design view after Greenlight restarts mid-plan, and "reviewed" kept by main.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PLAN_INTERRUPTED_TEXT } from "@shared/wave9";
import { installBridge, plan, project, wave, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";
import { resetReviewedPlans } from "./index";

let api: MockBridge;

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
  api.wavesList.mockResolvedValue([wave({ designText: "Add a crab" })]);
  resetReviewedPlans();
});
afterEach(cleanup);

const primary = (): HTMLButtonElement => screen.getByTestId("flow-primary") as HTMLButtonElement;

async function mount(): Promise<() => void> {
  const r = render(<Shell />);
  await screen.findByRole("heading", { name: "Wave 1" });
  await act(async () => {});
  return r.unmount;
}

describe("Design view after a restart (planning-restart)", () => {
  it("offers Plan again for a run that stopped when Greenlight closed; the wave stays draft", async () => {
    api.designPlanInterrupted.mockResolvedValue([{ projectId: "p1", waveN: 1, startedAt: new Date().toISOString() }]);
    const p = plan();
    api.commanderPlan.mockResolvedValue(p);
    await mount();

    const card = screen.getByTestId("plan-interrupted");
    expect(card.textContent).toContain(PLAN_INTERRUPTED_TEXT);
    expect(primary().textContent).toBe("Plan wave 1");
    expect(api.commanderPlan).not.toHaveBeenCalled(); // never restarted on its own

    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Plan again" })));
    expect(api.commanderPlan).toHaveBeenCalledWith("p1", 1);
    expect(screen.queryByTestId("plan-interrupted")).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(api.designPlanReviewed).toHaveBeenCalledWith("p1", 1);
  });

  it("shows the note when a plan finished while Greenlight was closed", async () => {
    api.wavesList.mockResolvedValue([wave({ designText: "Add a crab", status: "planned", note: "Finished while Greenlight was closed" })]);
    api.designPlanGet.mockResolvedValue({ plan: plan(), launched: [] });
    await mount();
    await waitFor(() => expect(primary().textContent).toBe("Review plan"));
    expect(screen.getByTestId("wave-note").textContent).toBe("Finished while Greenlight was closed");
  });

  it("opening the plan is saved in main, and a reviewed plan offers Start wave after a restart", async () => {
    api.wavesList.mockResolvedValue([wave({ designText: "Add a crab", status: "planned" })]);
    api.designPlanGet.mockResolvedValue({ plan: plan(), launched: [] });
    const unmount = await mount();
    await waitFor(() => expect(primary().textContent).toBe("Review plan"));
    await act(async () => fireEvent.click(primary()));
    expect(api.designPlanReviewed).toHaveBeenCalledWith("p1", 1);
    unmount();

    // A restart: the renderer forgets everything; main returns reviewedAt with the plan.
    resetReviewedPlans();
    api.designPlanGet.mockResolvedValue({ plan: plan(), launched: [], reviewedAt: new Date().toISOString() });
    await mount();
    await waitFor(() => expect(primary().textContent).toBe("Start wave"));
  });
});
