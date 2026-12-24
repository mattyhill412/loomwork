import { describe, expect, it, vi } from "vitest";
import { IntegrateStageChannels, WaveChannels } from "@shared/wave";
import type { Commander } from "./commander";
import { DesignFlowChannels } from "@shared/wave8";
import { PlanningRestartChannels } from "@shared/wave9";
import { registerCommanderIpc, windowsStageSender } from "./ipc";

function setup() {
  const handlers = new Map<string, (e: unknown, ...a: any[]) => unknown>();
  const commander = {
    wavesList: vi.fn(() => []),
    wavesSaveDoc: vi.fn(() => ({ n: 1 })),
    commanderPlan: vi.fn(async () => ({ tasks: [] })),
    commanderLaunch: vi.fn(async () => []),
    commanderIntegrate: vi.fn(async () => ({ merged: true })),
  } as unknown as Commander;
  registerCommanderIpc({ handle: (c, l) => void handlers.set(c, l) }, commander);
  return { handlers, commander };
}

describe("registerCommanderIpc", () => {
  it("registers waves:*, commander:* and design:* (not workers:*)", () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual(
      [WaveChannels.wavesList, WaveChannels.wavesSaveDoc, WaveChannels.commanderPlan, WaveChannels.commanderLaunch, WaveChannels.commanderIntegrate, ...Object.values(DesignFlowChannels), ...Object.values(PlanningRestartChannels)].sort(),
    );
  });

  it("forwards arguments and validates them", async () => {
    const { handlers, commander } = setup();
    handlers.get(WaveChannels.wavesSaveDoc)!(null, "p1", 2, "doc");
    expect(commander.wavesSaveDoc).toHaveBeenCalledWith("p1", 2, "doc");
    await handlers.get(WaveChannels.commanderPlan)!(null, "p1", 2);
    expect(commander.commanderPlan).toHaveBeenCalledWith("p1", 2);
    await handlers.get(WaveChannels.commanderIntegrate)!(null, 7);
    expect(commander.commanderIntegrate).toHaveBeenCalledWith(7, {});
    await handlers.get(WaveChannels.commanderIntegrate)!(null, 7, { force: true });
    expect(commander.commanderIntegrate).toHaveBeenLastCalledWith(7, { force: true });
    expect(() => handlers.get(WaveChannels.commanderIntegrate)!(null, 7, { force: "yes" })).toThrow(/force must be a boolean/);
    expect(() => handlers.get(WaveChannels.commanderIntegrate)!(null, 7, "force")).toThrow(/opts/);
    // test-speed: an optional testing level
    await handlers.get(WaveChannels.commanderIntegrate)!(null, 7, { testLevel: "quick", force: false });
    expect(commander.commanderIntegrate).toHaveBeenLastCalledWith(7, { force: false, testLevel: "quick" });
    expect(() => handlers.get(WaveChannels.commanderIntegrate)!(null, 7, { testLevel: "turbo" })).toThrow(/testLevel/);
    expect(() => handlers.get(WaveChannels.wavesList)!(null, "")).toThrow(/projectId/);
    expect(() => handlers.get(WaveChannels.commanderPlan)!(null, "p1", -1)).toThrow(/waveN/);
    expect(() => handlers.get(WaveChannels.commanderLaunch)!(null, null)).toThrow(/plan/);
    expect(() => handlers.get(WaveChannels.wavesSaveDoc)!(null, "p1", 1, 5)).toThrow(/designText/);
  });
});

describe("windowsStageSender", () => {
  it("pushes stages on commander:integrateStage to open windows only", () => {
    const open = { isDestroyed: () => false, webContents: { send: vi.fn() } };
    const closed = { isDestroyed: () => true, webContents: { send: vi.fn() } };
    windowsStageSender({ getAllWindows: () => [open, closed] })({ workerId: 3, stage: "checking" });
    expect(IntegrateStageChannels.stage).toBe("commander:integrateStage");
    expect(open.webContents.send).toHaveBeenCalledWith("commander:integrateStage", { workerId: 3, stage: "checking" });
    expect(closed.webContents.send).not.toHaveBeenCalled();
  });
});
