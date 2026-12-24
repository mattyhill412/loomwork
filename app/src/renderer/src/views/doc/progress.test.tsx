// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, AgentEventMessage } from "@shared/ipc";
import { installBridge, plan, project, wave, type MockBridge } from "../../test/mockBridge";
import { Shell } from "../../shell/Shell";

let api: MockBridge;
let emit: (agentId: string, event: AgentEvent) => void;

beforeEach(() => {
  api = installBridge();
  api.projectsList.mockResolvedValue([project()]);
  api.wavesList.mockResolvedValue([wave({ designText: "Seeds" })]);
  const listeners = new Set<(m: AgentEventMessage) => void>();
  api.onAgentEvent.mockImplementation((fn: (m: AgentEventMessage) => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  });
  emit = (agentId, event) => act(() => listeners.forEach((fn) => fn({ agentId, event })));
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

type Plan = ReturnType<typeof plan>;
const PLAN = "commander-plan-abc";
const init: AgentEvent = { kind: "init", sessionId: "s", tools: [] };
const read = (file_path: string): AgentEvent => ({ kind: "tool_use", id: "t", name: "Read", input: { file_path } });
const activity = (): string => screen.getByTestId("plan-activity").textContent ?? "";

/** Renders the view and clicks Plan wave 1 with commanderPlan left pending. */
async function startPlanning(): Promise<{ resolve: (p: Plan) => void; reject: (e: Error) => void }> {
  const ctl: { resolve: (p: Plan) => void; reject: (e: Error) => void } = { resolve: () => {}, reject: () => {} };
  api.commanderPlan.mockImplementation(
    () =>
      new Promise<Plan>((res, rej) => {
        ctl.resolve = res;
        ctl.reject = rej;
      }),
  );
  render(<Shell />);
  await screen.findByRole("textbox", { name: "Design doc for wave 1" });
  vi.useFakeTimers();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Plan wave 1" })));
  return ctl;
}

describe("planning progress", () => {
  it("shows an elapsed timer", async () => {
    await startPlanning();
    expect(screen.getByText(/Planning…/).textContent).toBe("Planning… 0:00");
    await act(async () => {
      vi.advanceTimersByTime(84_000);
    });
    expect(screen.getByTestId("plan-elapsed").textContent).toBe("1:24");
  });

  it("updates the activity line and keeps a collapsed log", async () => {
    await startPlanning();
    expect(activity()).toBe("Starting up");
    emit(PLAN, init);
    emit(PLAN, read("C:\\games\\orchard\\Assets\\SeedCatalog.cs"));
    expect(activity()).toBe("Reading SeedCatalog.cs");
    emit(PLAN, { kind: "tool_use", id: "t2", name: "Grep", input: { pattern: "Seed" } });
    expect(activity()).toBe("Searching the code for “Seed”");
    emit(PLAN, { kind: "text", text: "I have what I need.\nPlan follows." });
    expect(activity()).toBe("I have what I need.");
    const details = screen.getByText("Show details").closest("details")!;
    expect(details.open).toBe(false);
    expect(within(details).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Reading SeedCatalog.cs",
      "Searching the code for “Seed”",
      "I have what I need.",
    ]);
  });

  it("ignores events from other agents", async () => {
    await startPlanning();
    emit("commander-review-1", init);
    emit("commander-review-1", read("review.cs"));
    emit("worker-2", read("worker.cs"));
    expect(activity()).toBe("Starting up");
    emit(PLAN, init);
    emit("commander-plan-other", init);
    emit("commander-plan-other", read("other.cs"));
    emit(PLAN, read("mine.cs"));
    emit("worker-2", read("worker.cs"));
    expect(activity()).toBe("Reading mine.cs");
  });

  it("shows the time and cost when planning finishes", async () => {
    const ctl = await startPlanning();
    emit(PLAN, init);
    await act(async () => {
      vi.advanceTimersByTime(112_000);
    });
    emit(PLAN, { kind: "result", subtype: "success", isError: false, costUsd: 0.6712 });
    await act(async () => {
      vi.advanceTimersByTime(5_000); // the timer stops at the result
      ctl.resolve(plan());
    });
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByTestId("plan-modal-note").textContent).toBe("Planned in 1:52 · $0.67 of your Claude usage");
    expect(screen.getByTestId("plan-note").textContent).toBe("Planned in 1:52 · $0.67 of your Claude usage");
  });

  it("keeps the log visible with the error when planning fails", async () => {
    const ctl = await startPlanning();
    emit(PLAN, init);
    emit(PLAN, read("SeedCatalog.cs"));
    emit(PLAN, { kind: "result", subtype: "error_during_execution", isError: true, result: "boom" });
    await act(async () => ctl.reject(new Error("Error invoking remote method 'commander:plan': Error: The commander gave up")));
    expect(screen.getByRole("alert").textContent).toBe("The commander gave up.");
    const log = screen.getByRole("list", { name: "Recent activity" });
    expect(log.closest("details")!.open).toBe(true);
    expect(within(log).getByText("Reading SeedCatalog.cs")).toBeTruthy();
    expect(screen.queryByText(/Planning…/)).toBeNull();
  });
});
