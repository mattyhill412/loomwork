// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentEventMessage } from "@shared/ipc";
import { COMMANDER_AGENT_PREFIX } from "@shared/wave";
import { installBridge, project, worker, type MockBridge } from "../test/mockBridge";
import { busyOf, reduceCommanderRuns, type CommanderRuns } from "../state/commanderBusy";
import { Shell } from "./Shell";

let api: MockBridge;
let emit: (msg: AgentEventMessage) => void;
const tide = project();

beforeEach(() => {
  window.localStorage.clear();
  api = installBridge({});
  api.projectsList.mockResolvedValue([tide]);
  const listeners = new Set<(m: AgentEventMessage) => void>();
  api.onAgentEvent.mockImplementation((fn: (m: AgentEventMessage) => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  });
  emit = (m) => act(() => listeners.forEach((fn) => fn(m)));
});
afterEach(() => cleanup());

const init = (agentId: string): AgentEventMessage => ({ agentId, event: { kind: "init", sessionId: "s", tools: [] } });
const result = (agentId: string): AgentEventMessage => ({ agentId, event: { kind: "result", subtype: "success", isError: false } });
const ready = async (): Promise<void> => {
  await screen.findByRole("button", { name: /Tide Pool/ });
};

describe("commander busy", () => {
  it("tracks plan and review runs from init to result", () => {
    const plan = `${COMMANDER_AGENT_PREFIX.plan}1`;
    const review = `${COMMANDER_AGENT_PREFIX.review}2`;
    let runs: CommanderRuns = new Map();
    runs = reduceCommanderRuns(runs, init(review));
    expect(busyOf(runs)).toBe("reviewing");
    runs = reduceCommanderRuns(runs, init(plan));
    expect(busyOf(runs)).toBe("planning");
    runs = reduceCommanderRuns(runs, result(plan));
    expect(busyOf(runs)).toBe("reviewing");
    runs = reduceCommanderRuns(runs, result(review));
    expect(busyOf(runs)).toBeNull();
    const same = reduceCommanderRuns(runs, init("worker-crab"));
    expect(same).toBe(runs);
  });

  it("clears on the final event the agent registry sends when a run is cancelled or crashes", async () => {
    render(<Shell />);
    await ready();
    // What AgentRegistry emits when a run ends without its own result line (see registry.test.ts).
    const ended = (agentId: string, subtype: "cancelled" | "exited_without_result"): AgentEventMessage => ({
      agentId,
      event: { kind: "result", subtype, isError: true },
    });
    emit(init(`${COMMANDER_AGENT_PREFIX.plan}cancel`));
    expect(screen.getByText("Planning…")).toBeTruthy();
    emit(ended(`${COMMANDER_AGENT_PREFIX.plan}cancel`, "cancelled"));
    expect(screen.getByText("Idle")).toBeTruthy();
    emit(init(`${COMMANDER_AGENT_PREFIX.plan}crash`));
    expect(screen.getByText("Planning…")).toBeTruthy();
    emit(ended(`${COMMANDER_AGENT_PREFIX.plan}crash`, "exited_without_result"));
    expect(screen.getByText("Idle")).toBeTruthy();
  });

  it("shows Planning… then Reviewing a merge… in the title bar instead of Idle", async () => {
    render(<Shell />);
    await ready();
    expect(screen.getByText("Idle")).toBeTruthy();
    emit(init(`${COMMANDER_AGENT_PREFIX.plan}a`));
    expect(screen.getByText("Planning…")).toBeTruthy();
    emit(result(`${COMMANDER_AGENT_PREFIX.plan}a`));
    expect(screen.getByText("Idle")).toBeTruthy();
    emit(init(`${COMMANDER_AGENT_PREFIX.review}b`));
    expect(screen.getByText("Reviewing a merge…")).toBeTruthy();
  });

  it("still says who needs you while the commander works", async () => {
    api.workersList.mockResolvedValue([worker({ state: "blocked" })]);
    render(<Shell />);
    await ready();
    await screen.findByText("1 needs you");
    emit(init(`${COMMANDER_AGENT_PREFIX.plan}a`));
    expect(screen.getByText("1 needs you")).toBeTruthy();
  });
});

describe("project rename", () => {
  const openMenu = (): void => void fireEvent.click(screen.getByRole("button", { name: /Tide Pool/ }));

  it("renames the current project inline", async () => {
    render(<Shell />);
    await ready();
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename this project…" }));
    const input = screen.getByRole("textbox", { name: "Project name" }) as HTMLInputElement;
    expect(input.value).toBe("Tide Pool");
    fireEvent.change(input, { target: { value: "  Crab Quest " } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    expect(api.projectsRename).toHaveBeenCalledWith("p1", "Crab Quest");
    await waitFor(() => expect(screen.getByRole("button", { name: /Crab Quest/ })).toBeTruthy());
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("keeps the form open with the error, and Escape cancels", async () => {
    api.projectsRename.mockRejectedValue(new Error("Project p1 not found"));
    render(<Shell />);
    await ready();
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename this project…" }));
    const input = screen.getByRole("textbox", { name: "Project name" });
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.submit(input.closest("form")!);
    expect(screen.getByRole("alert").textContent).toContain("Give the project a name.");
    expect(api.projectsRename).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "New" } });
    await act(async () => {
      fireEvent.submit(input.closest("form")!);
    });
    expect(screen.getByRole("alert").textContent).toContain("not found");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Project name" })).toBeNull();
    expect(screen.getByRole("menu")).toBeTruthy();
  });
});
