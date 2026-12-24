// resume-workers: the gate's limits change live (the Workers card in Settings).
import { describe, expect, it } from "vitest";
import { UnityGate } from "./gate";

const tick = (ms = 10): Promise<void> => new Promise((r) => setTimeout(r, ms));
const GB = 1024 ** 3;

function holders(gate: UnityGate, n: number): { started: number[]; finish: () => void } {
  const started: number[] = [];
  const finishers: (() => void)[] = [];
  for (let i = 0; i < n; i++) {
    void gate.run(() => new Promise<void>((resolve) => {
      started.push(i);
      finishers.push(resolve);
    }));
  }
  return { started, finish: () => finishers.shift()?.() };
}

describe("UnityGate.setLimits", () => {
  it("raising the run limit starts waiting runs straight away", async () => {
    const gate = new UnityGate({ maxConcurrent: 1, freeMemory: () => 64 * GB, pollMs: 60_000 });
    const h = holders(gate, 3);
    await tick();
    expect(h.started).toHaveLength(1);
    gate.setLimits({ maxConcurrent: 3 });
    await tick();
    expect(h.started).toHaveLength(3);
    expect(gate.maxConcurrent).toBe(3);
  });

  it("lowering the run limit never stops a run; new ones wait until there's room", async () => {
    const gate = new UnityGate({ maxConcurrent: 2, freeMemory: () => 64 * GB, pollMs: 60_000 });
    const h = holders(gate, 3);
    await tick();
    expect(h.started).toHaveLength(2);
    gate.setLimits({ maxConcurrent: 1 });
    await tick();
    expect(gate.running).toBe(2);
    h.finish();
    await tick();
    expect(h.started).toHaveLength(2); // still one running, the limit is 1
    h.finish();
    await tick();
    expect(h.started).toHaveLength(3);
  });

  it("uses the new free-memory threshold", async () => {
    const gate = new UnityGate({ maxConcurrent: 2, minFreeBytes: 8 * GB, freeMemory: () => 7 * GB, pollMs: 60_000 });
    const h = holders(gate, 1);
    await tick();
    expect(h.started).toHaveLength(0);
    gate.setLimits({ minFreeBytes: 6 * GB });
    await tick();
    expect(h.started).toHaveLength(1);
    expect(gate.minFreeBytes).toBe(6 * GB);
    expect(gate.freeSlots()).toBe(1);
  });
});
